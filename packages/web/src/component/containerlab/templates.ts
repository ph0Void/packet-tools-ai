export interface Plantilla {
  id: "blank" | "frr-pair" | "linux-pair" | "spine-leaf" | "cisco-iol-pc" | "mikrotik-pc";
  yaml: string;
}

export const PLANTILLAS: Plantilla[] = [
  {
    id: "blank",
    yaml: `name: nuevo-lab
topology:
  nodes: {}
  links: []
`,
  },
  {
    id: "frr-pair",
    yaml: `name: frr-pair
topology:
  defaults:
    kind: frr
    image: quay.io/frrouting/frr:10.2.2
  nodes:
    r1:
      labels:
        graph-posX: "120"
        graph-posY: "160"
    r2:
      labels:
        graph-posX: "520"
        graph-posY: "160"
  links:
    - endpoints: ["r1:eth1", "r2:eth1"]
`,
  },
  {
    id: "linux-pair",
    yaml: `name: linux-pair
topology:
  defaults:
    kind: linux
    image: alpine:3.20
  nodes:
    host1:
      labels:
        graph-posX: "120"
        graph-posY: "160"
    host2:
      labels:
        graph-posX: "520"
        graph-posY: "160"
  links:
    - endpoints: ["host1:eth1", "host2:eth1"]
`,
  },
  {
    id: "spine-leaf",
    yaml: `name: spine-leaf
topology:
  defaults:
    kind: frr
    image: quay.io/frrouting/frr:10.2.2
  groups:
    spine:
      kind: frr
    leaf:
      kind: frr
  nodes:
    spine1:
      group: spine
      labels:
        graph-posX: "340"
        graph-posY: "60"
    spine2:
      group: spine
      labels:
        graph-posX: "340"
        graph-posY: "260"
    leaf1:
      group: leaf
      labels:
        graph-posX: "60"
        graph-posY: "400"
    leaf2:
      group: leaf
      labels:
        graph-posX: "340"
        graph-posY: "400"
    leaf3:
      group: leaf
      labels:
        graph-posX: "620"
        graph-posY: "400"
  links:
    - endpoints: ["spine1:eth1", "leaf1:eth1"]
    - endpoints: ["spine1:eth2", "leaf2:eth1"]
    - endpoints: ["spine1:eth3", "leaf3:eth1"]
    - endpoints: ["spine2:eth1", "leaf1:eth2"]
    - endpoints: ["spine2:eth2", "leaf2:eth2"]
    - endpoints: ["spine2:eth3", "leaf3:eth2"]
`,
  },
  {
    id: "cisco-iol-pc",
    yaml: `# Requiere una imagen Cisco IOL construida con vrnetlab (no es pública).
name: cisco-iol-pc
topology:
  nodes:
    r1:
      kind: cisco_iol
      image: vrnetlab/cisco_iol:17.12.01
      labels:
        graph-posX: "160"
        graph-posY: "160"
    pc1:
      kind: linux
      image: alpine:3.20
      cmd: 'sh -c "until ip link show eth1 >/dev/null 2>&1; do sleep 1; done; ip addr add 192.168.1.10/24 dev eth1; ip link set eth1 up; while true; do sleep 3600; done"'
      labels:
        graph-posX: "560"
        graph-posY: "160"
  links:
    - endpoints: ["r1:Ethernet0/1", "pc1:eth1"]
      ipv4: ["192.168.1.1/24"]
`,
  },
  {
    id: "mikrotik-pc",
    yaml: `name: mikrotik-pc
topology:
  nodes:
    # RouterOS: /ip address add address=192.168.88.1/24 interface=ether2
    r1:
      kind: mikrotik_chr
      image: mikrotik/chr:7.24.5
      labels:
        graph-posX: "160"
        graph-posY: "160"
    pc1:
      kind: linux
      image: alpine:3.20
      cmd: 'sh -c "until ip link show eth1 >/dev/null 2>&1; do sleep 1; done; ip addr add 192.168.88.10/24 dev eth1; ip link set eth1 up; while true; do sleep 3600; done"'
      labels:
        graph-posX: "560"
        graph-posY: "160"
  links:
    - endpoints: ["r1:ether2", "pc1:eth1"]
`,
  },
];

export function plantillaPorId(id: Plantilla["id"] | string | null): Plantilla {
  return PLANTILLAS.find((p) => p.id === id) ?? PLANTILLAS[0];
}
