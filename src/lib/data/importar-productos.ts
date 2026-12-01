"use server";

import { and, desc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { movimientosStock as movimientosStockTable } from "@/lib/db/schema";
import { formatYmdAr } from "@/lib/fecha-ar";
import { getDb } from "@/lib/db/client/postgres";
import { getActiveSucursalForUser } from "@/lib/auth/session";
import { leerPlanillaProductos, planImportacion, type ErrorFila } from "@/lib/importar-productos";
import { leerXlsx } from "@/lib/xlsx-leer";
import { ImportacionConErrores, importarProductosTx, productosDeSucursal } from "./importar-productos-tx";
import { requireRole } from "./_helpers";

export interface FilaRevision {
  fila: number;
  codigo: string | null;
  nombre: string;
  cantidad: number;
  costo: number | null;
  precioLista: number | null;
  precioEfectivo: number | null;
  /** Nombre del producto del sistema al que se le suma, si ya existe. */
  sumaA: string | null;
}

export type ImportacionResult =
  | { estado: "error"; mensaje: string }
  | {
      estado: "revision";
      archivo: string;
      filas: FilaRevision[];
      errores: ErrorFila[];
      /** Si un archivo con el mismo nombre ya se cargó: la fecha (dd/mm/aaaa). */
      yaCargado: string | null;
    }
  | { estado: "cargado"; nuevos: number; sumados: number; unidades: number };

/**
 * Revisa la planilla y, si viene `confirmar`, la carga. Las dos cosas leen el
 * archivo de nuevo: el navegador lo vuelve a mandar al confirmar, así no hay
 * un estado guardado en el medio que pueda quedar viejo.
 */
export async function importarProductos(
  _prev: ImportacionResult | null,
  formData: FormData,
): Promise<ImportacionResult> {
  const user = await requireRole(["admin"]);
  const sucursal = await getActiveSucursalForUser(user);
  if (!sucursal) return { estado: "error", mensaje: "Elegí la sucursal arriba antes de importar." };

  const archivo = formData.get("archivo");
  if (!(archivo instanceof File) || archivo.size === 0) {
    return { estado: "error", mensaje: "Elegí el archivo de Excel." };
  }
  if (!/\.xlsx$/i.test(archivo.name)) {
    return {
      estado: "error",
      mensaje: 'El archivo tiene que ser un Excel .xlsx. Si es otro formato, abrilo en Excel y guardalo como "Libro de Excel (.xlsx)".',
    };
  }
  let lectura;
  try {
    lectura = leerPlanillaProductos(leerXlsx(Buffer.from(await archivo.arrayBuffer())));
  } catch (err) {
    return { estado: "error", mensaje: err instanceof Error ? err.message : "No se pudo leer el Excel." };
  }
  if (!lectura.ok) return { estado: "error", mensaje: lectura.error };

  const db = getDb();
  const motivo = `Planilla "${archivo.name}"`;
  // Volver a subir el mismo archivo duplica el stock: todo lo que ya existe
  // "suma". Se avisa y hay que tildar que es a propósito.
  const [anterior] = await db
    .select({ fecha: movimientosStockTable.fecha })
    .from(movimientosStockTable)
    .where(
      and(
        eq(movimientosStockTable.sucursalId, sucursal.id),
        eq(movimientosStockTable.refTipo, "importacion"),
        eq(movimientosStockTable.motivo, motivo),
      ),
    )
    .orderBy(desc(movimientosStockTable.fecha))
    .limit(1);
  const yaCargado = anterior
    ? formatYmdAr(anterior.fecha.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }))
    : null;
  const plan = planImportacion(lectura.filas, await productosDeSucursal(db, sucursal.id));
  const errores = [...lectura.errores, ...plan.errores].sort((a, b) => a.fila - b.fila);
  const revision: ImportacionResult = {
    estado: "revision",
    archivo: archivo.name,
    errores,
    yaCargado,
    filas: plan.items.map((i) => ({
      fila: i.fila.fila,
      codigo: i.fila.codigo,
      nombre: i.fila.nombre,
      cantidad: i.fila.cantidad,
      costo: i.fila.costo,
      precioLista: i.fila.precioLista,
      precioEfectivo: i.fila.precioEfectivo,
      sumaA: i.accion === "sumar" ? i.existente.nombre : null,
    })),
  };
  if (formData.get("confirmar") !== "1" || errores.length > 0) return revision;
  if (yaCargado && formData.get("cargar_igual") !== "1") return revision;

  const ubicacion = formData.get("ubicacion") === "deposito" ? "deposito" : "exhibicion";
  const proveedorId = String(formData.get("proveedor_id") ?? "") || null;
  try {
    const items = await db.transaction((tx) =>
      importarProductosTx(tx, {
        sucursalId: sucursal.id,
        filas: lectura.filas,
        ubicacion,
        proveedorId,
        motivo,
        usuarioId: user.id,
      }),
    );
    revalidatePath("/catalogos/insumos");
    revalidatePath("/stock");
    revalidatePath("/ventas/nueva");
    return {
      estado: "cargado",
      nuevos: items.filter((i) => i.accion === "nuevo").length,
      sumados: items.filter((i) => i.accion === "sumar").length,
      unidades: items.reduce((s, i) => s + i.fila.cantidad, 0),
    };
  } catch (err) {
    if (err instanceof ImportacionConErrores) return { ...revision, errores: err.errores };
    throw err;
  }
}
