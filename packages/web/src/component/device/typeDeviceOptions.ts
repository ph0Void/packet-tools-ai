/**
 * Espejo del enum `TypeDevice` de Prisma. Al añadir marcas al enum hay que
 * añadirlas aquí o el panel de "Conexiones" no deja registrarlas.
 */
export const TYPE_DEVICE_OPTIONS = [
  { value: "PACKET_TRACER", label: "Packet Tracer" },
  { value: "GNS3", label: "GNS3 Server" },
  { value: "EVE_NG", label: "EVE-NG Server" },
  { value: "PNETLAB", label: "PNetLab Server" },
  { value: "CONTAINERLAB", label: "Containerlab (WSL/SSH)" },
  { value: "CISCO", label: "Cisco IOS" },
  { value: "HUAWEI", label: "Huawei VRP" },
  { value: "JUNIPER", label: "Juniper JunOS" },
  { value: "ARUBA", label: "Aruba OS" },
  { value: "MIKROTIK", label: "MikroTik RouterOS" },
  { value: "FORTIGATE", label: "FortiGate FortiOS" },
  { value: "H3C", label: "H3C Comware" },
  { value: "PALO_ALTO", label: "Palo Alto PAN-OS" },
  { value: "ARISTA", label: "Arista EOS" },
  { value: "VYOS", label: "VyOS / Vyatta" },
  { value: "GENERIC", label: "Genérico" },
] as const;

export type TypeDeviceValue = (typeof TYPE_DEVICE_OPTIONS)[number]["value"];

export function etiquetaTipoDevice(value: string): string {
  return (
    TYPE_DEVICE_OPTIONS.find((option) => option.value === value)?.label ?? value
  );
}
