import { afterEach, describe, expect, it } from "vitest";
import { publicApi } from "./helpers";

const originalCorsOrigins = process.env.CORS_ORIGINS;

afterEach(() => {
  if (originalCorsOrigins === undefined) delete process.env.CORS_ORIGINS;
  else process.env.CORS_ORIGINS = originalCorsOrigins;
});

describe("CORS y validación de origen", () => {
  it("GET /api/health permite localhost en cualquier puerto y envía credenciales", async () => {
    const response = await publicApi().get("/api/health").set("Origin", "http://localhost:4321");
    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:4321");
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("permite 127.0.0.1 y [::1] locales en cualquier puerto", async () => {
    for (const origin of ["http://127.0.0.1:4321", "http://[::1]:4321"]) {
      const response = await publicApi().get("/api/health").set("Origin", origin);
      expect(response.status).toBe(200);
      expect(response.headers["access-control-allow-origin"]).toBe(origin);
      expect(response.headers["access-control-allow-credentials"]).toBe("true");
    }
  });

  it("POST /api/auth/login desde localhost no es bloqueado por origen", async () => {
    const response = await publicApi()
      .post("/api/auth/login")
      .set("Origin", "http://localhost:4321")
      .send({ username: "no_existe_cors_xyz", password: "incorrecta123" });
    expect(response.status).not.toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:4321");
    expect(response.body?.message).not.toBe("Origen no permitido");
  });

  it("POST desde un origen externo devuelve 403 Origen no permitido", async () => {
    const response = await publicApi()
      .post("/api/auth/login")
      .set("Origin", "http://evil.example")
      .send({ username: "no_existe_cors_xyz", password: "incorrecta123" });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ success: false, message: "Origen no permitido" });
  });

  it("GET desde un origen externo no emite cabecera Access-Control-Allow-Origin", async () => {
    const response = await publicApi().get("/api/health").set("Origin", "http://evil.example");
    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("permite un origen externo listado en CORS_ORIGINS", async () => {
    process.env.CORS_ORIGINS = "https://allowed.example";
    const get = await publicApi().get("/api/health").set("Origin", "https://allowed.example");
    expect(get.status).toBe(200);
    expect(get.headers["access-control-allow-origin"]).toBe("https://allowed.example");
    const post = await publicApi()
      .post("/api/auth/login")
      .set("Origin", "https://allowed.example")
      .send({ username: "no_existe_cors_xyz", password: "incorrecta123" });
    expect(post.status).not.toBe(403);
    expect(post.headers["access-control-allow-origin"]).toBe("https://allowed.example");
  });

  it("CORS_ORIGINS=* permite cualquier origen externo", async () => {
    process.env.CORS_ORIGINS = "*";
    const response = await publicApi().get("/api/health").set("Origin", "https://evil.example");
    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe("https://evil.example");
  });
});
