/**
 * Alta de productos con stock desde una planilla de Excel.
 *
 * Centro mandó el 1/12/2026 un pedido de 49 joyas en una planilla con estas
 * columnas: Código, Nombre, Variante, Tipo de producto, Unidad, Contenido
 * envase, Cantidad, Costo unitario, Precio lista, Precio efectivo y Código
 * proveedor. Darlas de alta de a una son 49 formularios, así que lo pedían
 * cargado a mano. Con esto suben la planilla y el sistema hace el resto.
 *
 * Dos pasos puros, para poder probarlos con la planilla real:
 * - `leerPlanillaProductos`: encuentra el encabezado y valida cada fila.
 * - `planImportacion`: cruza las filas con el catálogo de la sucursal y decide
 *   qué producto es nuevo y a cuál sólo se le suma stock.
 *
 * Un producto que ya existe (mismo código o, sin código, mismo nombre) sólo
 * suma la cantidad: su nombre, costo y precios quedan como están, porque el
 * salón los fue ajustando en el sistema.
 */
import type { CeldaLeida } from "@/lib/xlsx-leer";

export type TipoProducto = "venta" | "bacha";
export type UnidadProducto = "ud" | "ml" | "g";

export interface FilaProducto {
  /** Renglón del Excel, para que el error diga dónde está. */
  fila: number;
  codigo: string | null;
  nombre: string;
  tipo: TipoProducto;
  unidad: UnidadProducto;
  /** Contenido del envase en la unidad (1 si es por unidad). */
  contenido: number;
  /** Envases que entran. */
  cantidad: number;
  /** Costo de un envase. */
  costo: number | null;
  precioLista: number | null;
  precioEfectivo: number | null;
}

export interface ErrorFila {
  fila: number;
  mensaje: string;
}

type Campo =
  | "codigo"
  | "nombre"
  | "variante"
  | "tipo"
  | "unidad"
  | "contenido"
  | "cantidad"
  | "costo"
  | "precioLista"
  | "precioEfectivo"
  | "codigoProveedor";

/** Encabezados que se aceptan para cada dato, ya normalizados. */
const ENCABEZADOS: Record<Campo, string[]> = {
  codigo: ["codigo", "cod"],
  nombre: ["nombre", "producto", "descripcion"],
  variante: ["variante"],
  tipo: ["tipo de producto", "tipo"],
  unidad: ["unidad", "unidad de medida"],
  contenido: ["contenido envase", "contenido", "tamano envase", "contenido del envase"],
  cantidad: ["cantidad", "cant"],
  costo: ["costo unitario", "costo", "costo envase", "precio envase"],
  precioLista: ["precio lista", "precio de lista", "precio venta", "precio"],
  precioEfectivo: ["precio efectivo", "precio en efectivo"],
  codigoProveedor: ["codigo proveedor", "codigo del proveedor"],
};

/** Las columnas de la planilla modelo, en orden. */
export const COLUMNAS_PLANILLA = [
  "Código",
  "Nombre",
  "Variante",
  "Tipo de producto",
  "Unidad",
  "Contenido envase",
  "Cantidad",
  "Costo unitario $",
  "Precio lista $",
  "Precio efectivo $",
  "Código proveedor",
] as const;

export function normalizarTexto(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function texto(c: CeldaLeida | undefined): string {
  if (c == null) return "";
  return typeof c === "number" ? String(c) : c.replace(/\s+/g, " ").trim();
}

/**
 * Número de una celda. Excel los guarda como número, pero si la columna quedó
 * como texto llegan "5.445,63" o "5,445.63" según la configuración de la PC.
 * Vacío → null; ilegible → NaN.
 */
export function numeroDe(c: CeldaLeida | undefined): number | null {
  if (c == null) return null;
  if (typeof c === "number") return c;
  const s = c.replace(/[$\s]/g, "");
  if (s === "") return null;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) return Number(s.replace(/\./g, "").replace(",", "."));
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^-?\d+,\d+$/.test(s)) return Number(s.replace(",", "."));
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return NaN;
}

function tipoDe(s: string): TipoProducto | null {
  const n = normalizarTexto(s);
  if (n === "" || n === "venta" || n === "reventa") return "venta";
  if (n === "bacha" || n === "uso interno" || n === "insumo") return "bacha";
  return null;
}

function unidadDe(s: string): UnidadProducto | null {
  const n = normalizarTexto(s);
  if (n === "" || ["ud", "u", "un", "unidad", "unidades", "uds"].includes(n)) return "ud";
  if (["ml", "cc", "mililitros"].includes(n)) return "ml";
  if (["g", "gr", "grs", "gramos"].includes(n)) return "g";
  return null;
}

export type LecturaPlanilla =
  | { ok: true; filas: FilaProducto[]; errores: ErrorFila[] }
  | { ok: false; error: string };

/**
 * Busca el encabezado en las primeras filas (puede haber un título arriba) y
 * valida cada renglón. Las filas vacías se saltean.
 */
export function leerPlanillaProductos(celdas: CeldaLeida[][]): LecturaPlanilla {
  let filaEncabezado = -1;
  let columnas: Partial<Record<Campo, number>> = {};
  for (let r = 0; r < Math.min(celdas.length, 15); r++) {
    const normal = (celdas[r] ?? []).map((c) => normalizarTexto(texto(c)));
    const encontradas: Partial<Record<Campo, number>> = {};
    // Del encabezado más largo al más corto: "codigo proveedor" no tiene que
    // quedarse con la columna "codigo", ni "precio" con "precio efectivo".
    const pares = (Object.entries(ENCABEZADOS) as [Campo, string[]][])
      .flatMap(([campo, alias]) => alias.map((a) => [campo, a] as const))
      .sort((a, b) => b[1].length - a[1].length);
    const usadas = new Set<number>();
    for (const [campo, alias] of pares) {
      if (encontradas[campo] != null) continue;
      const i = normal.findIndex((h, idx) => !usadas.has(idx) && h === alias);
      if (i >= 0) {
        encontradas[campo] = i;
        usadas.add(i);
      }
    }
    if (encontradas.nombre != null && encontradas.cantidad != null) {
      filaEncabezado = r;
      columnas = encontradas;
      break;
    }
  }
  if (filaEncabezado < 0) {
    return {
      ok: false,
      error:
        'No encontré el encabezado. La planilla tiene que tener al menos las columnas "Nombre" y "Cantidad" (bajá la planilla modelo para ver el formato).',
    };
  }

  const filas: FilaProducto[] = [];
  const errores: ErrorFila[] = [];
  const codigos = new Map<string, number>();
  const nombres = new Map<string, number>();

  for (let r = filaEncabezado + 1; r < celdas.length; r++) {
    const celda = (campo: Campo) => {
      const i = columnas[campo];
      return i == null ? undefined : celdas[r]?.[i];
    };
    const fila = r + 1;
    if ((celdas[r] ?? []).every((c) => texto(c) === "")) continue;
    const problemas: string[] = [];

    const codigo = texto(celda("codigo")).toUpperCase() || null;
    let nombre = texto(celda("nombre"));
    const variante = texto(celda("variante"));
    if (!nombre) problemas.push("falta el nombre");
    // La variante distingue colores y tamaños del mismo modelo: va al nombre,
    // que es lo que se ve al vender.
    if (nombre && variante && !normalizarTexto(nombre).includes(normalizarTexto(variante))) {
      nombre = `${nombre} · ${variante}`;
    }

    const tipo = tipoDe(texto(celda("tipo")));
    if (!tipo) problemas.push(`el tipo "${texto(celda("tipo"))}" no es Venta ni Bacha`);
    const unidad = unidadDe(texto(celda("unidad")));
    if (!unidad) problemas.push(`la unidad "${texto(celda("unidad"))}" no es ud, ml ni g`);

    const contenidoLeido = numeroDe(celda("contenido"));
    const contenido = contenidoLeido ?? 1;
    if (!(contenido > 0)) problemas.push("el contenido del envase tiene que ser mayor a 0");
    else if (unidad === "ud" && contenido !== 1) {
      problemas.push("si la unidad es ud, el contenido del envase es 1");
    }

    const cantidad = numeroDe(celda("cantidad"));
    if (cantidad == null) problemas.push("falta la cantidad");
    else if (!Number.isInteger(cantidad) || cantidad < 0) {
      problemas.push("la cantidad tiene que ser un número entero, 0 o más");
    }

    const plata = (campo: Campo, etiqueta: string) => {
      const n = numeroDe(celda(campo));
      if (n != null && !(n >= 0)) problemas.push(`${etiqueta} no es un número válido`);
      return n;
    };
    const costo = plata("costo", "el costo");
    const precioLista = plata("precioLista", "el precio de lista");
    const precioEfectivo = plata("precioEfectivo", "el precio en efectivo");
    if (precioLista != null && precioEfectivo != null && precioEfectivo > precioLista) {
      problemas.push("el precio en efectivo es mayor que el de lista");
    }

    if (codigo) {
      const otra = codigos.get(codigo);
      if (otra != null) problemas.push(`el código ${codigo} ya está en la fila ${otra}`);
      else codigos.set(codigo, fila);
    }
    if (nombre) {
      const clave = normalizarTexto(nombre);
      const otra = nombres.get(clave);
      if (otra != null && !codigo) problemas.push(`el nombre ya está en la fila ${otra}`);
      else if (otra == null) nombres.set(clave, fila);
    }

    if (problemas.length > 0) {
      errores.push({ fila, mensaje: problemas.join("; ") });
      continue;
    }
    filas.push({
      fila,
      codigo,
      nombre,
      tipo: tipo!,
      unidad: unidad!,
      contenido: unidad === "ud" ? 1 : contenido,
      cantidad: cantidad!,
      costo,
      precioLista,
      precioEfectivo,
    });
  }
  if (filas.length === 0 && errores.length === 0) {
    return { ok: false, error: "La planilla no tiene productos debajo del encabezado." };
  }
  return { ok: true, filas, errores };
}

export interface ProductoExistente {
  id: string;
  codigo: string | null;
  nombre: string;
  activo: boolean;
  tamanoEnvase: number;
  tipo: TipoProducto;
}

export type ItemImportacion =
  | { accion: "nuevo"; fila: FilaProducto }
  | { accion: "sumar"; fila: FilaProducto; existente: ProductoExistente };

export interface PlanImportacion {
  items: ItemImportacion[];
  errores: ErrorFila[];
}

/**
 * Cruza las filas con el catálogo de la sucursal. El código manda: si coincide,
 * es ese producto aunque el nombre haya cambiado. Sin código, se busca por
 * nombre.
 */
export function planImportacion(filas: FilaProducto[], existentes: ProductoExistente[]): PlanImportacion {
  const porCodigo = new Map(
    existentes.filter((e) => e.codigo).map((e) => [e.codigo!.trim().toUpperCase(), e]),
  );
  const porNombre = new Map(existentes.map((e) => [normalizarTexto(e.nombre), e]));
  const items: ItemImportacion[] = [];
  const errores: ErrorFila[] = [];

  for (const fila of filas) {
    const mismoNombre = porNombre.get(normalizarTexto(fila.nombre));
    const existente = fila.codigo ? porCodigo.get(fila.codigo) : mismoNombre;
    if (existente) {
      items.push({ accion: "sumar", fila, existente });
      continue;
    }
    if (mismoNombre) {
      errores.push({
        fila: fila.fila,
        mensaje: `ya hay un producto "${mismoNombre.nombre}" con otro código (${mismoNombre.codigo ?? "sin código"}): corregí el código o el nombre`,
      });
      continue;
    }
    const faltan: string[] = [];
    if (fila.costo == null) faltan.push("el costo");
    if (fila.tipo === "venta" && fila.precioLista == null) faltan.push("el precio de lista");
    if (faltan.length > 0) {
      errores.push({ fila: fila.fila, mensaje: `es un producto nuevo y falta ${faltan.join(" y ")}` });
      continue;
    }
    items.push({ accion: "nuevo", fila });
  }
  return { items, errores };
}
