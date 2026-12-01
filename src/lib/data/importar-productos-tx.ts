import { eq } from "drizzle-orm";
import type { getDb } from "@/lib/db/client/postgres";
import { insumoProveedores as insumoProveedoresTable, insumos as insumosTable } from "@/lib/db/schema";
import {
  planImportacion,
  type FilaProducto,
  type ItemImportacion,
  type ProductoExistente,
} from "@/lib/importar-productos";
import { habilitarProveedorEnSucursalTx } from "./egresos-alta";
import { applyMovementTx } from "./stock";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Db = Tx | ReturnType<typeof getDb>;

/** El plan no cerró: hay filas con problemas. No se cargó nada. */
export class ImportacionConErrores extends Error {
  constructor(public errores: { fila: number; mensaje: string }[]) {
    super("La planilla tiene errores");
  }
}

export async function productosDeSucursal(db: Db, sucursalId: string): Promise<ProductoExistente[]> {
  return db
    .select({
      id: insumosTable.id,
      codigo: insumosTable.codigo,
      nombre: insumosTable.nombre,
      activo: insumosTable.activo,
      tamanoEnvase: insumosTable.tamanoEnvase,
      tipo: insumosTable.tipo,
    })
    .from(insumosTable)
    .where(eq(insumosTable.sucursalId, sucursalId));
}

export interface Importacion {
  sucursalId: string;
  filas: FilaProducto[];
  /** Dónde queda la reventa que entra (la de bacha no tiene ubicación). */
  ubicacion: "deposito" | "exhibicion";
  proveedorId: string | null;
  motivo: string;
  usuarioId: string;
}

/**
 * Da de alta los productos nuevos y suma el stock de todos, todo o nada. El
 * plan se arma otra vez acá adentro, con el catálogo tal como está ahora: si
 * entre la revisión y la carga alguien dio de alta uno, pasa a "sumar" en vez
 * de duplicarse.
 *
 * El stock entra como compra (cuenta en "compras" del control de stock), sin
 * gasto: lo que se le debe al proveedor, si se le debe, se carga aparte.
 */
export async function importarProductosTx(tx: Tx, imp: Importacion): Promise<ItemImportacion[]> {
  const plan = planImportacion(imp.filas, await productosDeSucursal(tx, imp.sucursalId));
  if (plan.errores.length > 0) throw new ImportacionConErrores(plan.errores);
  if (imp.proveedorId) await habilitarProveedorEnSucursalTx(tx, imp.proveedorId, imp.sucursalId);
  const refId = crypto.randomUUID();

  for (const item of plan.items) {
    const f = item.fila;
    let insumoId: string;
    let tamano: number;
    let tipo = f.tipo;
    if (item.accion === "nuevo") {
      insumoId = crypto.randomUUID();
      tamano = f.contenido;
      await tx.insert(insumosTable).values({
        id: insumoId,
        sucursalId: imp.sucursalId,
        nombre: f.nombre,
        codigo: f.codigo,
        unidadMedida: f.unidad,
        tamanoEnvase: f.contenido,
        precioEnvase: f.costo!,
        precioUnitario: f.costo! / f.contenido,
        umbralStockBajo: 0,
        activo: true,
        tipo: f.tipo,
        vendible: f.tipo === "venta",
        precioVenta: f.tipo === "venta" ? f.precioLista : null,
        precioVentaEfectivo: f.tipo === "venta" ? f.precioEfectivo : null,
      });
    } else {
      insumoId = item.existente.id;
      tamano = item.existente.tamanoEnvase > 0 ? item.existente.tamanoEnvase : 1;
      tipo = item.existente.tipo;
      if (!item.existente.activo) {
        await tx.update(insumosTable).set({ activo: true }).where(eq(insumosTable.id, insumoId));
      }
    }
    if (imp.proveedorId) {
      await tx
        .insert(insumoProveedoresTable)
        .values({ id: crypto.randomUUID(), insumoId, proveedorId: imp.proveedorId })
        .onConflictDoNothing();
    }
    if (f.cantidad > 0) {
      await applyMovementTx(tx, {
        insumo_id: insumoId,
        sucursal_id: imp.sucursalId,
        delta: f.cantidad * tamano,
        tipo: "compra",
        motivo: imp.motivo,
        ref_tipo: "importacion",
        ref_id: refId,
        usuario_id: imp.usuarioId,
        ubicacion: tipo === "venta" ? imp.ubicacion : undefined,
      });
    }
  }
  return plan.items;
}
