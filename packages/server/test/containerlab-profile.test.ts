import { describe, expect, it } from "vitest";
import { elegirDistroWsl } from "@/labs/containerlab/runner";
import {
  interpretarHostContainerlab,
  parseContainerlabProfile,
} from "@/labs/containerlab/profile";

describe("elegirDistroWsl", () => {
  it("nunca devuelve docker-desktop y prefiere una distro de usuario", () => {
    expect(elegirDistroWsl(["docker-desktop", "Ubuntu", "Containerlab"])).toBe("Ubuntu");
    expect(elegirDistroWsl(["docker-desktop-data", "docker-desktop"])).toBe("");
  });

  it("respeta la distro preferida cuando es real", () => {
    expect(
      elegirDistroWsl(["Ubuntu", "Containerlab"], "Containerlab"),
    ).toBe("Containerlab");
    expect(elegirDistroWsl(["Ubuntu", "Containerlab"], "containerlab")).toBe(
      "Containerlab",
    );
  });

  it("descarta una preferida de sistema y cae a la primera distro real", () => {
    expect(elegirDistroWsl(["docker-desktop", "Containerlab"], "docker-desktop")).toBe(
      "Containerlab",
    );
  });

  it("usa la preferida cuando no hay ninguna distro real en la lista", () => {
    expect(elegirDistroWsl(["docker-desktop"], "Containerlab")).toBe("Containerlab");
    expect(elegirDistroWsl([], "Containerlab")).toBe("Containerlab");
    expect(elegirDistroWsl([], undefined)).toBe("");
  });
});

describe("parseContainerlabProfile", () => {
  const base = { id: "p1", name: "Containerlab" };
  const distros = ["docker-desktop", "Ubuntu", "Containerlab"];

  it("sin host ni distro queda en modo auto", () => {
    const perfil = parseContainerlabProfile({ ...base, host: null });
    expect(perfil).toMatchObject({
      mode: "auto",
      wslDistro: null,
      sshHost: null,
      containerlabBin: null,
      dockerBin: null,
      labsRoot: null,
      isDefault: false,
    });
    expect(parseContainerlabProfile(null)).toBeNull();
  });

  it("acepta un modo explícito válido y descarta uno inválido", () => {
    expect(parseContainerlabProfile({ ...base, containerlabMode: "local" })?.mode).toBe("local");
    expect(parseContainerlabProfile({ ...base, containerlabMode: "LOCAL" })?.mode).toBe("local");
    expect(
      parseContainerlabProfile({ ...base, host: "192.168.1.50", containerlabMode: "no-existe" })
        ?.mode,
    ).toBe("ssh");
  });

  it("wsl: distro por campo, por prefijo y por host detectado (compatibilidad)", () => {
    expect(
      parseContainerlabProfile({ ...base, containerlabMode: "wsl", wslDistro: "Ubuntu" }),
    ).toMatchObject({ mode: "wsl", wslDistro: "Ubuntu" });
    expect(
      parseContainerlabProfile({ ...base, host: "wsl:Containerlab" })?.wslDistro,
    ).toBe("Containerlab");
    const legacy = parseContainerlabProfile({ ...base, host: "Containerlab" }, distros);
    expect(legacy).toMatchObject({ mode: "wsl", wslDistro: "Containerlab" });
    // Un `host` suelto que no está en la lista detectada sigue siendo la distro guardada.
    expect(parseContainerlabProfile({ ...base, host: "MiDistro" })).toMatchObject({
      mode: "wsl",
      wslDistro: "MiDistro",
    });
  });

  it("un host remoto queda como SSH con sus credenciales", () => {
    const perfil = parseContainerlabProfile({
      ...base,
      host: "192.168.1.50",
      port: 2222,
      username: "lab",
      password: "secreta",
    });
    expect(perfil).toMatchObject({
      mode: "ssh",
      wslDistro: null,
      sshHost: "192.168.1.50",
      sshPort: 2222,
      sshUser: "lab",
      sshPassword: "secreta",
    });

    expect(parseContainerlabProfile({ ...base, host: "ssh://lab.example.com" })).toMatchObject({
      mode: "ssh",
      sshHost: "lab.example.com",
    });
    expect(parseContainerlabProfile({ ...base, host: "https://192.168.1.50" })?.mode).toBe("ssh");

    expect(interpretarHostContainerlab("https://192.168.1.50")).toBeNull();
    expect(interpretarHostContainerlab("wsl:Containerlab")).toEqual({
      mode: "wsl",
      wslDistro: "Containerlab",
    });
  });

  it("conserva binarios, raíz de laboratorios y perfil predeterminado", () => {
    const perfil = parseContainerlabProfile({
      ...base,
      containerlabMode: "local",
      containerlabBin: "/usr/local/bin/containerlab",
      dockerBin: "/usr/bin/docker",
      labsRoot: "/srv/labs",
      isDefault: true,
    });
    expect(perfil).toMatchObject({
      mode: "local",
      containerlabBin: "/usr/local/bin/containerlab",
      dockerBin: "/usr/bin/docker",
      labsRoot: "/srv/labs",
      isDefault: true,
      sshHost: null,
    });
  });
});
