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

  it("host vacío es modo auto (distro autodetectada)", () => {
    const perfil = parseContainerlabProfile({ ...base, host: null });
    expect(perfil).toMatchObject({ mode: "auto", wslDistro: null, host: null });
    expect(parseContainerlabProfile(null)).toBeNull();
  });

  it("acepta wsl:<distro> y el nombre de una distro detectada", () => {
    expect(
      parseContainerlabProfile({ ...base, host: "wsl:Containerlab" })?.wslDistro,
    ).toBe("Containerlab");
    const detectada = parseContainerlabProfile(
      { ...base, host: "Containerlab" },
      ["docker-desktop", "Containerlab"],
    );
    expect(detectada).toMatchObject({ mode: "wsl", wslDistro: "Containerlab" });
  });

  it("un host remoto queda como SSH, que esta fase resuelve por .env", () => {
    const perfil = parseContainerlabProfile({
      ...base,
      host: "192.168.1.50",
      port: 2222,
      username: "lab",
    });
    expect(perfil).toMatchObject({
      mode: "ssh",
      wslDistro: null,
      sshHost: "192.168.1.50",
      sshPort: 2222,
      sshUser: "lab",
    });
    expect(interpretarHostContainerlab("https://192.168.1.50")).toBeNull();
    expect(interpretarHostContainerlab("wsl:Containerlab")).toEqual({
      mode: "wsl",
      wslDistro: "Containerlab",
    });
  });
});
