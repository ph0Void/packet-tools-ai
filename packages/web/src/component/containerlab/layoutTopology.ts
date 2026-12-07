import type { ParsedTopology } from "../../service/client/ContainerlabService";

export function layoutTopology(topology: ParsedTopology): ParsedTopology {
  return {
    ...topology,
    nodes: topology.nodes.map((nodo, indice) =>
      nodo.position
        ? nodo
        : {
            ...nodo,
            position: {
              x: (indice % 3) * 320 + 40,
              y: Math.floor(indice / 3) * 200 + 40,
            },
          },
    ),
  };
}
