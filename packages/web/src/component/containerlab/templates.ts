export interface Plantilla {
  id: "blank" | "frr-pair" | "linux-pair" | "spine-leaf";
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
    - endpoints:
        - node: r1
          iface: eth1
          ipv4: 10.0.0.1/30
        - node: r2
          iface: eth1
          ipv4: 10.0.0.2/30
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
];

export function plantillaPorId(id: Plantilla["id"] | string | null): Plantilla {
  return PLANTILLAS.find((p) => p.id === id) ?? PLANTILLAS[0];
}
