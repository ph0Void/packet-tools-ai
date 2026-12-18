export type IconName =
  | "router"
  | "server"
  | "network"
  | "monitor"
  | "boxes"
  | "cloud"
  | "firewall"
  | "terminal";

export interface KindStyle {
  label: string;
  labelKey: string;
  family: string;
  icon: IconName;
  color: string;
  consoleCommand: string;
}

type Entrada = Omit<KindStyle, "labelKey"> & { labelKey?: string };

function estilo(entrada: Entrada): KindStyle {
  return { ...entrada, labelKey: entrada.labelKey ?? entrada.label.toLowerCase() };
}

export const FAMILIA_COLOR: Record<string, string> = {
  router: "var(--primary)",
  switch: "var(--success)",
  host: "var(--info)",
  external: "var(--warning)",
  security: "var(--destructive)",
  otro: "var(--muted-foreground)",
};

export function familiaColor(family: string): string {
  return FAMILIA_COLOR[family] ?? FAMILIA_COLOR.otro;
}

const ESTILOS: Record<string, KindStyle> = {
  frr: estilo({ label: "FRR", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "vtysh" }),
  vyos: estilo({ label: "VyOS", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  vyosnetworks_vyos: estilo({ label: "VyOS Networks", labelKey: "vyosNetworks", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  cisco: estilo({ label: "Cisco", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  cisco_iol: estilo({ label: "Cisco IOL", labelKey: "ciscoIol", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  cisco_xrd: estilo({ label: "Cisco XRd", labelKey: "ciscoXrd", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  mikrotik_chr: estilo({ label: "MikroTik", labelKey: "mikrotik", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "sh" }),
  nokia_srlinux: estilo({ label: "Nokia SR Linux", labelKey: "nokiaSrlinux", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  srlinux: estilo({ label: "Nokia SR Linux", labelKey: "nokiaSrlinux", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  nokia_srsim: estilo({ label: "Nokia SR SIM", labelKey: "nokiaSrsim", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  srsim: estilo({ label: "Nokia SR SIM", labelKey: "nokiaSrsim", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  juniper_crpd: estilo({ label: "Juniper cRPD", labelKey: "juniperCrpd", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "cli" }),
  juniper_vjunosrouter: estilo({ label: "Juniper vJunos", labelKey: "juniperVjunos", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "cli" }),
  arista_ceos: estilo({ label: "Arista cEOS", labelKey: "aristaCeos", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "Cli" }),
  sonic: estilo({ label: "SONiC", labelKey: "sonic", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  "sonic-vs": estilo({ label: "SONiC", labelKey: "sonic", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  cumulus_linux: estilo({ label: "Cumulus Linux", labelKey: "cumulus", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  cumulus: estilo({ label: "Cumulus Linux", labelKey: "cumulus", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  linux: estilo({ label: "Linux", family: "host", icon: "server", color: "text-violet-400", consoleCommand: "bash" }),
  alpine: estilo({ label: "Alpine", family: "host", icon: "server", color: "text-violet-400", consoleCommand: "sh" }),
  ubuntu: estilo({ label: "Ubuntu", family: "host", icon: "server", color: "text-violet-400", consoleCommand: "bash" }),
  generic_vm: estilo({ label: "Virtual machine", labelKey: "genericVm", family: "host", icon: "monitor", color: "text-violet-400", consoleCommand: "bash" }),
  host: estilo({ label: "Host", family: "host", icon: "monitor", color: "text-teal-400", consoleCommand: "bash" }),
  client: estilo({ label: "Client", family: "host", icon: "terminal", color: "text-teal-400", consoleCommand: "sh" }),
  pc: estilo({ label: "PC", family: "host", icon: "terminal", color: "text-teal-400", consoleCommand: "sh" }),
  terminal: estilo({ label: "Terminal", family: "host", icon: "terminal", color: "text-teal-400", consoleCommand: "sh" }),
  bridge: estilo({ label: "Bridge", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  "ovs-bridge": estilo({ label: "OVS Bridge", labelKey: "ovs", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  myref: estilo({ label: "Reflector", labelKey: "reflector", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  firewall: estilo({ label: "Firewall", family: "security", icon: "firewall", color: "text-orange-400", consoleCommand: "cli" }),
  paloalto: estilo({ label: "Palo Alto", labelKey: "paloAlto", family: "security", icon: "firewall", color: "text-orange-400", consoleCommand: "cli" }),
  palo_alto: estilo({ label: "Palo Alto", labelKey: "paloAlto", family: "security", icon: "firewall", color: "text-orange-400", consoleCommand: "cli" }),
  panos: estilo({ label: "Palo Alto", labelKey: "paloAlto", family: "security", icon: "firewall", color: "text-orange-400", consoleCommand: "cli" }),
  fortinet: estilo({ label: "Fortinet", family: "security", icon: "firewall", color: "text-orange-400", consoleCommand: "cli" }),
  fortigate: estilo({ label: "Fortinet", family: "security", icon: "firewall", color: "text-orange-400", consoleCommand: "cli" }),
  "ext-container": estilo({ label: "External", labelKey: "external", family: "external", icon: "cloud", color: "text-amber-400", consoleCommand: "sh" }),
  external: estilo({ label: "External", labelKey: "external", family: "external", icon: "cloud", color: "text-amber-400", consoleCommand: "sh" }),
};

const POR_FAMILIA: Record<string, KindStyle> = {
  router: estilo({ label: "Router", family: "router", icon: "router", color: "text-sky-400", consoleCommand: "bash" }),
  host: estilo({ label: "Host", family: "host", icon: "server", color: "text-violet-400", consoleCommand: "bash" }),
  switch: estilo({ label: "Switch", family: "switch", icon: "network", color: "text-emerald-400", consoleCommand: "bash" }),
  external: estilo({ label: "External", labelKey: "external", family: "external", icon: "cloud", color: "text-amber-400", consoleCommand: "sh" }),
  security: estilo({ label: "Firewall", family: "security", icon: "firewall", color: "text-orange-400", consoleCommand: "cli" }),
};

export function kindStyle(kind?: string | null): KindStyle {
  if (!kind) return { ...POR_FAMILIA.host, labelKey: "unknown" };
  const normalizado = kind.trim().toLowerCase();
  if (ESTILOS[normalizado]) return ESTILOS[normalizado];
  if (POR_FAMILIA[normalizado]) return POR_FAMILIA[normalizado];
  return {
    label: kind,
    labelKey: "unknown",
    family: "otro",
    icon: "boxes",
    color: "text-muted-foreground",
    consoleCommand: "sh",
  };
}
