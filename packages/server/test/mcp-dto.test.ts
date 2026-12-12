import { describe, expect, it } from "vitest";
import { redactarUrlEnTexto, urlPublica } from "@/mcp/dto";

describe("urlPublica", () => {
  it("enmascara el userinfo", () => {
    expect(urlPublica("https://usuario:secreto@mcp.ejemplo.com/mcp")).toBe(
      "https://[configured]@mcp.ejemplo.com/mcp",
    );
    expect(urlPublica("http://solo-usuario@127.0.0.1:9000/sse")).toBe(
      "http://[configured]@127.0.0.1:9000/sse",
    );
  });

  it("enmascara los parámetros de query que parecen secretos y conserva el resto", () => {
    expect(
      urlPublica(
        "https://mcp.ejemplo.com/mcp?token=abc123&region=eu&apiKey=zzz&access_token=xyz&password=p&key=k&page=2",
      ),
    ).toBe(
      "https://mcp.ejemplo.com/mcp?token=[configured]&region=eu&apiKey=[configured]&access_token=[configured]&password=[configured]&key=[configured]&page=2",
    );
  });

  it("deja intacta una URL sin credenciales ni secretos", () => {
    expect(urlPublica("https://mcp.ejemplo.com/sse?page=2")).toBe(
      "https://mcp.ejemplo.com/sse?page=2",
    );
  });

  it("devuelve null con una URL inválida o vacía", () => {
    expect(urlPublica("mcp.ejemplo.com/mcp")).toBeNull();
    expect(urlPublica("   ")).toBeNull();
    expect(urlPublica(null)).toBeNull();
  });
});

describe("redactarUrlEnTexto", () => {
  const url = "https://usuario:claveSecreta@host/mcp?token=abcdef123&page=2";

  it("quita la url completa y sus partes sensibles de un mensaje de error", () => {
    const conUrl = redactarUrlEnTexto(`request failed for ${url}`, url);
    expect(conUrl).not.toContain("claveSecreta");
    expect(conUrl).not.toContain("abcdef123");
    expect(conUrl).not.toContain(url);
    expect(conUrl).toContain("[configured]");
  });

  it("redacta un secreto que aparece suelto (sin la url completa)", () => {
    expect(redactarUrlEnTexto("token abcdef123 rechazado", url)).not.toContain("abcdef123");
    expect(redactarUrlEnTexto("password claveSecreta inválida", url)).not.toContain(
      "claveSecreta",
    );
  });

  it("no toca nada sin url o con texto limpio", () => {
    expect(redactarUrlEnTexto("sin url", null)).toBe("sin url");
    expect(redactarUrlEnTexto("timeout en 300 ms", url)).toBe("timeout en 300 ms");
  });
});
