import { embed, embedMany, type EmbeddingModel } from "ai";
import { getModelEmbeddingProvider } from "@/config/ModelProviderConfig";
import { resolveProviderApiKey, resolveProviderHeaders } from "@/llm/secrets";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { configService } from "@/service/ConfigService";
import { Logger } from "@/utils/Logger";

interface StoredChunk {
  docId: string;
  title: string;
  content: string;
  chunkIndex: number;
  embedding: number[];
}

const CHUNK_SIZE = 1000;

class VectorStoreService {
  private chunks: StoredChunk[] = [];

  private embeddingModel: EmbeddingModel | null = null;

  private embeddingModelKey: string | null = null;

  private embeddingDimension: number | null = null;

  private async getEmbeddingModel(): Promise<EmbeddingModel> {
    const provider = await configService.findEmbeddingModelProvider();
    if (!provider) {
      throw new Error("No existe un ModelProvider EMBEDDING activo para el índice RAG.");
    }

    const modelKey = `${provider.id}:${provider.modelName}`;
    if (this.embeddingModel && this.embeddingModelKey === modelKey) {
      return this.embeddingModel;
    }

    const modelChanged =
      this.embeddingModelKey !== null && this.embeddingModelKey !== modelKey;

    this.embeddingModel = getModelEmbeddingProvider({
      provider: provider.provider,
      model: provider.modelName,
      apiKey: resolveProviderApiKey(provider) ?? undefined,
      baseUrl: provider.baseUrl ?? undefined,
      headers: resolveProviderHeaders(provider.headers) ?? undefined,
    });
    this.embeddingModelKey = modelKey;

    if (modelChanged) {
      this.chunks = [];
      this.embeddingDimension = null;
    }

    await this.rehydrateFromDatabase();
    return this.embeddingModel;
  }

  private assertDimension(dimension: number): void {
    // Se compara también con el índice ya construido: mezclar dimensiones debe fallar
    // incluso si la primera tanda del lote nuevo coincide con la dimensión cacheada.
    const reference =
      this.embeddingDimension ?? this.chunks[0]?.embedding.length ?? null;
    if (reference !== null && dimension !== reference) {
      throw new Error(
        `El modelo de embeddings devolvió vectores de ${dimension} dimensiones y el índice usa ${reference}. Borra y vuelve a indexar los documentos para no mezclar dimensiones.`,
      );
    }
    this.embeddingDimension = dimension;
  }

  public async rehydrateFromDatabase(): Promise<void> {
    try {
      const items = await prismaClient.knowledgeBase.findMany();
      if (items.length === 0) return;
      await this.addDocumentsToStore(
        items.map((item) => ({
          id: String(item.id),
          title: item.title,
          content: item.content,
        })),
        { replace: true },
      );
    } catch (error) {
      Logger.error({
        message: "[VECTOR_STORE_SERVICE] Error al rehidratar memoria",
        data: error,
      });
      throw error;
    }
  }

  private async addDocumentsToStore(
    documents: { title: string; content: string; id: string }[],
    options: { replace?: boolean } = {},
  ): Promise<void> {
    if (documents.length === 0) return;
    if (options.replace) this.chunks = [];

    const known = new Set(this.chunks.map((chunk) => `${chunk.docId}::${chunk.chunkIndex}`));
    const pending: Array<{ docId: string; title: string; content: string; chunkIndex: number }> = [];

    for (const doc of documents) {
      for (let index = 0; index * CHUNK_SIZE < doc.content.length; index += 1) {
        const key = `${doc.id}::${index}`;
        if (known.has(key)) continue;
        pending.push({
          docId: doc.id,
          title: doc.title,
          content: doc.content.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE),
          chunkIndex: index,
        });
      }
    }

    if (pending.length === 0) return;

    const model = await this.getEmbeddingModel();
    const { embeddings } = await embedMany({
      model,
      values: pending.map((item) => item.content),
    });

    if (embeddings.length > 0) this.assertDimension(embeddings[0].length);

    embeddings.forEach((embedding, index) => {
      const chunk = pending[index];
      if (!chunk) return;
      this.chunks.push({ ...chunk, embedding });
    });
  }

  async indexDocuments(
    documents: { title: string; content: string; id: string }[],
  ): Promise<void> {
    if (documents.length === 0) return;
    await this.getEmbeddingModel();
    await this.addDocumentsToStore(documents);
  }

  async searchDocuments(
    query: string,
    k: number = 4,
  ): Promise<{ content: string; metadata: Record<string, unknown> }[]> {
    if (!query || query.trim() === "") {
      throw new Error("La consulta no puede estar vacía.");
    }

    try {
      const model = await this.getEmbeddingModel();
      const { embedding } = await embed({ model, value: query });
      this.assertDimension(embedding.length);
      const scored = this.chunks
        .map((chunk) => ({
          chunk,
          score: cosineSimilarity(embedding, chunk.embedding),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(1, k));

      return scored.map(({ chunk, score }) => ({
        content: chunk.content,
        metadata: {
          title: chunk.title,
          docId: chunk.docId,
          chunkIndex: chunk.chunkIndex,
          score,
          mode: "semantic",
        },
      }));
    } catch (error) {
      const motivo = error instanceof Error ? error.message : String(error);
      Logger.warning({
        message:
          "[VECTOR_STORE_SERVICE] Búsqueda semántica no disponible; se degrada a búsqueda textual.",
        data: { query, motivo },
      });
      return this.searchTextually(query, k);
    }
  }

  private async searchTextually(
    query: string,
    k: number,
  ): Promise<{ content: string; metadata: Record<string, unknown> }[]> {
    const terms = query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((term) => term.length >= 3)
      .slice(0, 8);

    if (terms.length === 0) return [];

    const items = await prismaClient.knowledgeBase.findMany();
    const scored = items
      .map((item) => {
        const haystack = `${item.title ?? ""}\n${item.content ?? ""}`.toLowerCase();
        const score = terms.reduce(
          (total, term) => total + this.countOccurrences(haystack, term),
          0,
        );
        return { item, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);

    return scored.map(({ item, score }) => ({
      content: this.buildTextSnippet(item.content ?? "", terms),
      metadata: {
        title: item.title,
        docId: item.id,
        mode: "textual",
        score,
      },
    }));
  }

  private countOccurrences(haystack: string, term: string): number {
    return haystack.split(term).length - 1;
  }

  private buildTextSnippet(content: string, terms: string[]): string {
    const snippetLength = 1000;
    if (content.length <= snippetLength) return content;

    const lower = content.toLowerCase();
    let matchIndex = -1;
    for (const term of terms) {
      const index = lower.indexOf(term);
      if (index !== -1 && (matchIndex === -1 || index < matchIndex)) {
        matchIndex = index;
      }
    }
    if (matchIndex === -1) return content.slice(0, snippetLength);

    const start = Math.max(0, matchIndex - Math.floor(snippetLength / 3));
    return content.slice(start, start + snippetLength);
  }

  public async deleteDocument(_docId: string): Promise<void> {
    this.resetMemoryStore();
    try {
      await this.getEmbeddingModel();
    } catch (error) {
      Logger.warning({
        message:
          "[VECTOR_STORE_SERVICE] Documento eliminado sin reconstruir el índice vectorial.",
        data: {
          motivo: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  public resetMemoryStore(): void {
    this.chunks = [];
    this.embeddingModel = null;
    this.embeddingModelKey = null;
    this.embeddingDimension = null;
  }
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    normA += a[index] * a[index];
    normB += b[index] * b[index];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export const vectorStoreService = new VectorStoreService();
