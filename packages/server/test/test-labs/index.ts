import { envConfig } from "@/config/EnvConfig";
import { EveNgClient } from "@/labs/virtual/EveNgClient";
import { PnetLabClient } from "@/labs/virtual/PnetLabClient";
import { mensajeDeError } from "@/labs/virtual/errors";
import type { VirtualLabClient } from "@/labs/virtual/types";

function variable(nombre: string): string {
  return String(process.env[nombre] ?? "").trim();
}

function lineas(texto: string): void {
  console.log(texto);
}

function cabecera(): void {
  lineas("=== PRUEBA EN VIVO DE LABORATORIO EVE-NG / PNETLAB ===");
  lineas("");
}

async function main(): Promise<number> {
  cabecera();

  const provider = (variable("LAB_PROVIDER") || variable("EVE_PROVIDER") || "EVE_NG").toUpperCase();
  if (provider !== "EVE_NG" && provider !== "PNET_LAB" && provider !== "PNETLAB") {
    lineas(`Proveedor no válido: ${provider}. Usa LAB_PROVIDER=EVE_NG o LAB_PROVIDER=PNET_LAB.`);
    return 2;
  }

  const kind = provider === "PNETLAB" ? "PNET_LAB" : provider;
  const baseUrl =
    variable("LAB_BASE_URL") ||
    variable("EVE_URL") ||
    variable("PNETLAB_URL") ||
    variable("PNET_URL");
  const username =
    variable("LAB_USERNAME") || variable("EVE_USERNAME") || variable("PNETLAB_USERNAME");
  const password =
    variable("LAB_PASSWORD") || variable("EVE_PASSWORD") || variable("PNETLAB_PASSWORD");
  const tlsVerify = (variable("LAB_TLS_VERIFY") || "true").toLowerCase() !== "false";
  const labName = variable("LAB_NAME");
  const nodeName = variable("LAB_NODE");

  if (!baseUrl) {
    lineas("No hay servidor configurado. Define estas variables y repite:");
    lineas("");
    lineas("  LAB_PROVIDER=EVE_NG            (o PNET_LAB)");
    lineas("  LAB_BASE_URL=http://192.168.1.50");
    lineas("  LAB_USERNAME=admin");
    lineas("  LAB_PASSWORD=...");
    lineas("  LAB_TLS_VERIFY=false           (solo para certificados autofirmados)");
    lineas("  LAB_NAME=mi-lab                (opcional: elige el laboratorio)");
    lineas("  LAB_NODE=R1                    (opcional: elige el nodo)");
    lineas("");
    lineas("El script solo lee: no enciende, apaga ni borra nada.");
    return 0;
  }

  const cliente: VirtualLabClient =
    kind === "EVE_NG"
      ? new EveNgClient({
          baseUrl,
          username: username || null,
          password: password || null,
          tlsVerify,
          timeoutMs: envConfig.LAB_HTTP_TIMEOUT_MS,
        })
      : new PnetLabClient({
          baseUrl,
          username: username || null,
          password: password || null,
          tlsVerify,
          timeoutMs: envConfig.LAB_HTTP_TIMEOUT_MS,
        });

  lineas(`Servidor: ${kind} en ${baseUrl}`);
  lineas(`TLS: ${tlsVerify ? "verificado" : "sin verificar (autofirmado)"}`);
  lineas("");

  try {
    await cliente.login();
    lineas("[OK] Login correcto.");

    const health = await cliente.health();
    lineas(
      `[${health.ok ? "OK" : "FALLO"}] Salud: ${health.message} ` +
        `(modo: ${health.mode ?? "desconocido"}, versión: ${health.version ?? "no informada"}, ${health.latencyMs} ms)`,
    );
    if (!health.ok) return 1;

    const labs = await cliente.listLabs();
    lineas("");
    lineas(`[OK] Laboratorios encontrados: ${labs.length}`);
    for (const lab of labs.slice(0, 30)) {
      lineas(`  - ${lab.name}`);
      lineas(`    ruta: ${lab.externalId}`);
    }
    if (labs.length > 30) lineas(`  ... y ${labs.length - 30} más`);

    const lab =
      (labName
        ? labs.find((item) => item.name.toLowerCase() === labName.toLowerCase()) ??
          labs.find((item) => item.name.toLowerCase().includes(labName.toLowerCase()))
        : null) ?? labs[0];

    if (!lab) {
      lineas("");
      lineas("No hay laboratorios para inspeccionar.");
      return 1;
    }

    lineas("");
    lineas(`[..] Detalle de '${lab.name}' (${lab.externalId})`);
    const detalle = await cliente.getLab(lab.externalId);
    lineas(`[OK] Nodos: ${detalle.nodes.length} (${detalle.runningNodes} encendidos)`);
    for (const node of detalle.nodes) {
      const consola = node.console
        ? `${node.console.protocol} ${node.console.host}:${node.console.port ?? "?"}`
        : "sin consola Telnet/SSH";
      lineas(`  - ${node.name} | ${node.type} | ${node.status} | ${consola}`);
    }

    const node =
      (nodeName
        ? detalle.nodes.find((item) => item.name.toLowerCase() === nodeName.toLowerCase()) ??
          detalle.nodes.find((item) => item.name.toLowerCase().includes(nodeName.toLowerCase()))
        : null) ?? detalle.nodes[0];

    if (node) {
      lineas("");
      lineas(`[..] Consola del nodo '${node.name}'`);
      try {
        const target = await cliente.console(lab.externalId, node.externalId);
        lineas(`[OK] Consola disponible: ${target.protocol} ${target.host}:${target.port ?? "?"}`);
      } catch (error) {
        lineas(`[AVISO] ${mensajeDeError(error)}`);
      }
    }

    const capacidades = await cliente.capabilities(lab.externalId);
    lineas("");
    lineas(
      `[OK] Capacidades: snapshots=${capacidades.snapshots ? "sí" : "no"}, ` +
        `bootConfigs=${capacidades.bootConfigs ? "sí" : "no"}`,
    );
    lineas("");
    lineas("Prueba en vivo completada. No se modificó ningún laboratorio.");
    return 0;
  } catch (error) {
    lineas("");
    lineas(`[FALLO] ${mensajeDeError(error)}`);
    return 1;
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(2);
  },
);
