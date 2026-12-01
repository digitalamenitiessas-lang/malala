/**
 * Lee la primera hoja de un .xlsx, sin dependencias.
 *
 * Es la contracara de xlsx.ts: el salón arma sus pedidos en Excel (las joyas
 * de Centro llegaron así el 1/12/2026) y en vez de pasarlos a mano producto por
 * producto los sube tal cual. Un .xlsx es un zip con XML adentro; para leer
 * una tabla alcanza con descomprimir la hoja y los textos compartidos.
 *
 * Devuelve las celdas como texto o número, con las filas y columnas vacías en
 * su lugar (null) para que el índice de columna coincida con el encabezado.
 */
import { inflateRawSync } from "node:zlib";

export type CeldaLeida = string | number | null;

/** Entradas del zip por nombre, ya descomprimidas a texto. */
function leerZip(buf: Buffer): Map<string, () => string> {
  // El directorio central está al final; se busca su firma de cierre.
  let fin = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw new Error("El archivo no es un Excel (.xlsx) válido.");
  const total = buf.readUInt16LE(fin + 10);
  let p = buf.readUInt32LE(fin + 16);
  const entradas = new Map<string, () => string>();
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("El Excel está dañado.");
    const metodo = buf.readUInt16LE(p + 10);
    const comprimido = buf.readUInt32LE(p + 20);
    const largoNombre = buf.readUInt16LE(p + 28);
    const largoExtra = buf.readUInt16LE(p + 30);
    const largoComentario = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nombre = buf.toString("utf8", p + 46, p + 46 + largoNombre);
    entradas.set(nombre, () => {
      const inicio = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const datos = buf.subarray(inicio, inicio + comprimido);
      if (metodo === 0) return datos.toString("utf8");
      if (metodo === 8) return inflateRawSync(datos).toString("utf8");
      throw new Error("El Excel usa una compresión que no se puede leer.");
    });
    p += 46 + largoNombre + largoExtra + largoComentario;
  }
  return entradas;
}

function desescapar(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** El texto de un <si> o <is>: uno o varios <t>, con o sin formato (<r>). */
function textoDe(xml: string): string {
  // Los <rPh> son la lectura fonética (japonés): no son parte del texto.
  const sinFonetica = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let texto = "";
  for (const m of sinFonetica.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) texto += desescapar(m[1]);
  return texto;
}

/** "B12" → 1 (columna, desde 0). */
function columnaDe(ref: string): number {
  const letras = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "";
  let n = 0;
  for (const c of letras) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

/** Ruta de la primera hoja según el libro (no siempre es sheet1.xml). */
function rutaPrimeraHoja(entradas: Map<string, () => string>): string {
  const libro = entradas.get("xl/workbook.xml")?.();
  const rels = entradas.get("xl/_rels/workbook.xml.rels")?.();
  const rid = libro && /<sheet\b[^>]*\br:id="([^"]+)"/.exec(libro)?.[1];
  if (rid && rels) {
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (!m[0].includes(`Id="${rid}"`)) continue;
      const destino = /Target="([^"]+)"/.exec(m[0])?.[1];
      if (destino) return destino.startsWith("/") ? destino.slice(1) : `xl/${destino}`;
    }
  }
  return "xl/worksheets/sheet1.xml";
}

export function leerXlsx(buf: Buffer): CeldaLeida[][] {
  const entradas = leerZip(buf);
  const hoja = entradas.get(rutaPrimeraHoja(entradas))?.();
  if (!hoja) throw new Error("El Excel no tiene ninguna hoja.");
  const compartidos = [...(entradas.get("xl/sharedStrings.xml")?.() ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
    (m) => textoDe(m[1]),
  );

  const filas: CeldaLeida[][] = [];
  for (const f of hoja.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(/\br="(\d+)"/.exec(f[1])?.[1] ?? filas.length + 1) - 1;
    const fila: CeldaLeida[] = [];
    let siguiente = 0;
    for (const c of (f[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const ref = /\br="([A-Z]+\d*)"/i.exec(attrs)?.[1];
      const col = ref ? columnaDe(ref) : siguiente;
      siguiente = col + 1;
      const tipo = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n";
      const cuerpo = c[2] ?? "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(cuerpo)?.[1];
      let valor: CeldaLeida = null;
      if (tipo === "s") valor = v == null ? null : (compartidos[Number(v)] ?? null);
      else if (tipo === "inlineStr") valor = textoDe(/<is>([\s\S]*?)<\/is>/.exec(cuerpo)?.[1] ?? "");
      else if (tipo === "str" || tipo === "e") valor = v == null ? null : desescapar(v);
      else if (tipo === "b") valor = v === "1" ? "VERDADERO" : "FALSO";
      else if (v != null && v !== "") valor = Number(v);
      while (fila.length < col) fila.push(null);
      fila[col] = valor;
    }
    while (filas.length < r) filas.push([]);
    filas[r] = fila;
  }
  return filas;
}
