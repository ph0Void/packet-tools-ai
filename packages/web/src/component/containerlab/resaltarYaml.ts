export function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type Clase = "" | "cyaml-comment" | "cyaml-string" | "cyaml-key" | "cyaml-value";

function trozo(texto: string, clase: Clase): string {
  const seguro = escaparHtml(texto);
  return clase ? `<span class="${clase}">${seguro}</span>` : seguro;
}

function esPalabraValor(palabra: string): boolean {
  return /^(?:true|false|null|yes|no|on|off|~|-?\d+(?:\.\d+)?)$/i.test(palabra);
}

function resaltarLinea(linea: string): string {
  let salida = "";
  let i = 0;

  while (i < linea.length) {
    const actual = linea[i];

    if (actual === "#" && (i === 0 || /\s/.test(linea[i - 1]))) {
      salida += trozo(linea.slice(i), "cyaml-comment");
      break;
    }

    if (actual === '"' || actual === "'") {
      const comilla = actual;
      let fin = i + 1;
      while (fin < linea.length) {
        if (linea[fin] === "\\" && comilla === '"') {
          fin += 2;
          continue;
        }
        if (linea[fin] === comilla) {
          if (comilla === "'" && linea[fin + 1] === "'") {
            fin += 2;
            continue;
          }
          fin += 1;
          break;
        }
        fin += 1;
      }
      salida += trozo(linea.slice(i, fin), "cyaml-string");
      i = fin;
      continue;
    }

    if (/[A-Za-z0-9_.\-]/.test(actual)) {
      let fin = i;
      while (fin < linea.length && /[A-Za-z0-9_.\-]/.test(linea[fin])) fin += 1;
      const palabra = linea.slice(i, fin);
      let siguiente = fin;
      while (siguiente < linea.length && linea[siguiente] === " ") siguiente += 1;
      const esClave = linea[siguiente] === ":";
      salida += trozo(palabra, esClave ? "cyaml-key" : esPalabraValor(palabra) ? "cyaml-value" : "");
      i = fin;
      continue;
    }

    salida += trozo(actual, "");
    i += 1;
  }

  return salida;
}

export function resaltarYaml(texto: string): string {
  return texto.split("\n").map(resaltarLinea).join("\n");
}
