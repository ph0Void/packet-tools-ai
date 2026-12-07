import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptHeaderValues,
  encryptProviderApiKey,
  encryptSecret,
  isEncryptedSecret,
  resolveProviderApiKey,
  resolveProviderHeaders,
} from "@/llm/secrets";

describe("llm secrets", () => {
  it("cifra y descifra en formato v1", () => {
    const payload = encryptSecret("sk-secreto-123");
    expect(payload.startsWith("v1:")).toBe(true);
    expect(payload).not.toContain("sk-secreto-123");
    expect(decryptSecret(payload)).toBe("sk-secreto-123");
  });

  it("detecta ciphertext alterado sin filtrar la clave", () => {
    const payload = encryptSecret("sk-secreto-123");
    const parts = payload.split(":");
    const tampered = [parts[0], parts[1], parts[2], Buffer.from("otro").toString("base64")].join(":");
    expect(() => decryptSecret(tampered)).toThrow(/descifrar/i);
  });

  it("isEncryptedSecret distingue ciphertext de texto plano", () => {
    expect(isEncryptedSecret(encryptSecret("x"))).toBe(true);
    expect(isEncryptedSecret("sk-plano")).toBe(false);
    expect(isEncryptedSecret(null)).toBe(false);
    expect(isEncryptedSecret(undefined)).toBe(false);
  });

  it("resolveProviderApiKey prefiere el cifrado y acepta legacy en claro", () => {
    const encrypted = encryptSecret("nueva");
    expect(resolveProviderApiKey({ apiKey: "legacy", apiKeyEncrypted: encrypted })).toBe("nueva");
    expect(resolveProviderApiKey({ apiKey: "legacy", apiKeyEncrypted: null })).toBe("legacy");
    expect(resolveProviderApiKey({ apiKey: "  ", apiKeyEncrypted: null })).toBeNull();
    expect(resolveProviderApiKey({})).toBeNull();
  });

  it("encryptProviderApiKey no cifra vacíos ni la máscara", () => {
    expect(encryptProviderApiKey("")).toEqual({ apiKeyEncrypted: null, apiKey: null });
    expect(encryptProviderApiKey(null)).toEqual({ apiKeyEncrypted: null, apiKey: null });
    expect(encryptProviderApiKey("[configured]")).toEqual({
      apiKeyEncrypted: null,
      apiKey: null,
    });

    const result = encryptProviderApiKey("sk-x");
    expect(result.apiKey).toBeNull();
    expect(result.apiKeyEncrypted?.startsWith("v1:")).toBe(true);
    expect(result.apiKeyEncrypted).not.toContain("sk-x");
  });

  it("cifra los valores de cabecera y los resuelve en claro", () => {
    const encrypted = encryptHeaderValues({
      Authorization: "Bearer sk-test-123",
      "X-Custom": "ok",
      "X-Vacio": "   ",
      "X-Numero": 42,
      "X-Mascara": "[configured]",
    });
    expect(Object.keys(encrypted).sort()).toEqual(["Authorization", "X-Custom"]);
    expect(encrypted.Authorization.startsWith("v1:")).toBe(true);
    expect(encrypted["X-Custom"].startsWith("v1:")).toBe(true);
    expect(JSON.stringify(encrypted)).not.toContain("sk-test-123");

    expect(resolveProviderHeaders(encrypted)).toEqual({
      Authorization: "Bearer sk-test-123",
      "X-Custom": "ok",
    });
  });

  it("resolveProviderHeaders acepta texto plano heredado y descarta lo inválido", () => {
    expect(resolveProviderHeaders({ "X-Legacy": "plano" })).toEqual({ "X-Legacy": "plano" });
    expect(resolveProviderHeaders({})).toBeNull();
    expect(resolveProviderHeaders(null)).toBeNull();
    expect(resolveProviderHeaders("nope")).toBeNull();
    expect(resolveProviderHeaders(["a"])).toBeNull();
    expect(resolveProviderHeaders({ "X-Numero": 7 })).toBeNull();
  });
});
