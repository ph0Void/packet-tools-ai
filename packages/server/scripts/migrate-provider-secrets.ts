import { prismaClient } from "@/prisma/lib/PrismaClient";
import { decryptSecret, encryptSecret } from "@/llm/secrets";

/**
 * Cifra las API keys de `ModelProvider` que todavía están en claro.
 *
 * Sin flags hace un dry-run: solo cuenta y lista, nunca imprime la clave.
 *   npx tsx scripts/migrate-provider-secrets.ts            # dry-run
 *   npx tsx scripts/migrate-provider-secrets.ts --apply    # cifra y nullifica apiKey
 *   npx tsx scripts/migrate-provider-secrets.ts --revert   # restaura apiKey desde apiKeyEncrypted
 *
 * Haz una copia de la base antes de aplicar: --revert descifra, y sin la clave original
 * (LLM_SECRET_KEY/APP_SECRET_KEY/JWT_SECRET) los datos cifrados son irrecuperables.
 */

interface FilaProveedor {
  id: string;
  name: string;
  apiKey: string | null;
  apiKeyEncrypted: string | null;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function leerFilas(): Promise<FilaProveedor[]> {
  return prismaClient.modelProvider.findMany({
    select: { id: true, name: true, apiKey: true, apiKeyEncrypted: true },
    orderBy: { createdAt: "asc" },
  });
}

async function aplicar(): Promise<void> {
  const filas = await leerFilas();
  const pendientes = filas.filter((fila) => fila.apiKey?.trim());

  for (const fila of pendientes) {
    await prismaClient.modelProvider.update({
      where: { id: fila.id },
      data: {
        apiKeyEncrypted: encryptSecret(fila.apiKey!.trim()),
        apiKey: null,
      },
    });
  }

  if (pendientes.length > 0) {
    for (const fila of pendientes) {
      console.log(`  cifrada ${fila.id}  «${fila.name}»`);
    }
  }

  const despues = await leerFilas();
  const cifradas = despues.filter((fila) => fila.apiKeyEncrypted?.trim()).length;
  const enClaro = despues.filter((fila) => fila.apiKey?.trim()).length;
  console.log(`[apply] Cifradas ${pendientes.length} fila(s).`);
  console.log(`[apply] Total con apiKeyEncrypted: ${cifradas}`);
  console.log(`[apply] Filas con apiKey en claro restantes: ${enClaro}`);
}

async function revertir(): Promise<void> {
  const filas = await leerFilas();
  const cifradas = filas.filter((fila) => fila.apiKeyEncrypted?.trim());

  for (const fila of cifradas) {
    const plain = decryptSecret(fila.apiKeyEncrypted!.trim());
    await prismaClient.modelProvider.update({
      where: { id: fila.id },
      data: { apiKey: plain, apiKeyEncrypted: null },
    });
  }

  console.log(`[revert] Descifradas ${cifradas.length} fila(s).`);
  for (const fila of cifradas) {
    console.log(`  revertida ${fila.id}  «${fila.name}»`);
  }
}

async function main(): Promise<void> {
  const filas = await leerFilas();
  const enClaro = filas.filter((fila) => fila.apiKey?.trim());
  const cifradas = filas.filter((fila) => fila.apiKeyEncrypted?.trim());

  if (hasFlag("--apply")) {
    await aplicar();
    return;
  }

  if (hasFlag("--revert")) {
    await revertir();
    return;
  }

  console.log("[dry-run] No se escribe nada. Usa --apply para cifrar o --revert para descifrar.");
  console.log(`Filas con apiKey en claro: ${enClaro.length}`);
  for (const fila of enClaro) {
    console.log(`  claro   ${fila.id}  «${fila.name}»`);
  }
  console.log(`Filas ya cifradas: ${cifradas.length}`);
  for (const fila of cifradas) {
    console.log(`  cifrada ${fila.id}  «${fila.name}»`);
  }
  console.log("Haz una copia de la base antes de aplicar.");
}

main()
  .catch((error: unknown) => {
    console.error(
      "[migrate-provider-secrets] Error:",
      error instanceof Error ? error.message : error,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await prismaClient.$disconnect();
  });
