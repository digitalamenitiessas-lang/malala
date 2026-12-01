import { and, eq, inArray } from "drizzle-orm";
import type { getDb } from "@/lib/db/client/postgres";
import {
  anticipos as anticiposTable,
  aperturasCaja as aperturasCajaTable,
  cierresCaja as cierresCajaTable,
  liquidaciones as liquidacionesTable,
  movimientosBancarios as movimientosBancariosTable,
  proveedorSucursal as proveedorSucursalTable,
  viaticos as viaticosTable,
} from "@/lib/db/schema";
import { formatYmdAr } from "@/lib/fecha-ar";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/**
 * Un gasto sólo se carga en un día con la caja abierta y sin cerrar. Lo usan
 * el gasto suelto (createEgreso) y la factura de proveedor entera.
 */
export async function verificarCajaParaGastoTx(tx: Tx, sucursalId: string, ymdFecha: string) {
  const [cierreDelDia] = await tx
    .select({ id: cierresCajaTable.id })
    .from(cierresCajaTable)
    .where(and(eq(cierresCajaTable.sucursalId, sucursalId), eq(cierresCajaTable.fecha, ymdFecha)))
    .limit(1);
  if (cierreDelDia) {
    throw new Error(
      `La caja del ${formatYmdAr(ymdFecha)} ya está cerrada para esta sucursal. Para cargarlo igual, entrá a Caja → Cierres anteriores, abrí el cierre del ${formatYmdAr(ymdFecha)} y tocá "Reabrir cierre". Si no, cargá el gasto con otra fecha.`,
    );
  }

  // Apertura obligatoria: no se puede cargar egresos si la caja de ese día
  // no fue abierta en esta sucursal.
  const [aperturaDelDia] = await tx
    .select({ id: aperturasCajaTable.id })
    .from(aperturasCajaTable)
    .where(and(eq(aperturasCajaTable.sucursalId, sucursalId), eq(aperturasCajaTable.fecha, ymdFecha)))
    .limit(1);
  if (!aperturaDelDia) {
    throw new Error(`Tenés que abrir la caja del ${ymdFecha} antes de cargar egresos.`);
  }
}

/**
 * Un proveedor al que la sucursal le compra queda habilitado en ella.
 *
 * Si no, su deuda no se ve: Yerba Buena le cargó tres productos a "QUESTION
 * (Raul)", que sólo estaba habilitado en Centro (llegó solo, por ser el único
 * proveedor del producto), y la deuda no aparecía en su lista (24/11/2026).
 */
export async function habilitarProveedorEnSucursalTx(tx: Tx, proveedorId: string, sucursalId: string) {
  await tx
    .insert(proveedorSucursalTable)
    .values({ id: crypto.randomUUID(), proveedorId, sucursalId })
    .onConflictDoNothing();
}

/**
 * Qué pantalla generó el gasto, si fue una: un viático, un anticipo o una
 * liquidación. Esos gastos se tocan desde ahí, no desde Gastos.
 */
export async function dueñoDelEgresoTx(
  tx: Tx | ReturnType<typeof getDb>,
  egresoId: string,
): Promise<"viáticos" | "anticipos" | "liquidaciones" | null> {
  const [viatico] = await tx
    .select({ id: viaticosTable.id })
    .from(viaticosTable)
    .where(eq(viaticosTable.egresoId, egresoId))
    .limit(1);
  if (viatico) return "viáticos";
  const [anticipo] = await tx
    .select({ id: anticiposTable.id })
    .from(anticiposTable)
    .where(eq(anticiposTable.egresoId, egresoId))
    .limit(1);
  if (anticipo) return "anticipos";
  const [liquidacion] = await tx
    .select({ id: liquidacionesTable.id })
    .from(liquidacionesTable)
    .where(eq(liquidacionesTable.egresoId, egresoId))
    .limit(1);
  return liquidacion ? "liquidaciones" : null;
}

/**
 * El primer día con la caja cerrada en el que el gasto movió plata, si hay
 * uno. Dejarlo pendiente borra esos movimientos, y cambiaría un arqueo ya
 * cerrado sin que nadie se entere: la liquidación de Anita del 28/11 se dejó
 * pendiente el 30/11 y la caja de Yerba Buena apareció $400.000 arriba
 * (1/12/2026).
 */
export async function cierreConMovimientosDelEgresoTx(
  tx: Tx | ReturnType<typeof getDb>,
  egresoId: string,
  sucursalId: string,
): Promise<string | null> {
  const movs = await tx
    .select({ fecha: movimientosBancariosTable.fecha })
    .from(movimientosBancariosTable)
    .where(and(eq(movimientosBancariosTable.refTipo, "egreso"), eq(movimientosBancariosTable.refId, egresoId)));
  const dias = [
    ...new Set(movs.map((m) => m.fecha.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }))),
  ];
  if (dias.length === 0) return null;
  const [cierre] = await tx
    .select({ fecha: cierresCajaTable.fecha })
    .from(cierresCajaTable)
    .where(and(eq(cierresCajaTable.sucursalId, sucursalId), inArray(cierresCajaTable.fecha, dias)))
    .orderBy(cierresCajaTable.fecha)
    .limit(1);
  return cierre?.fecha ?? null;
}
