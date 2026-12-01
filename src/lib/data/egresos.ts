"use server";

import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client/postgres";
import {
  buildAccessScope,
  isSucursalAllowed,
} from "@/lib/auth/access";
import { requireUser } from "@/lib/auth/session";
import { formatYmdAr, hoyAr, instanteEnFechaAr } from "@/lib/fecha-ar";
import {
  anticipos as anticiposTable,
  cierresCaja as cierresCajaTable,
  egresos as egresosTable,
  liquidaciones as liquidacionesTable,
  movimientosStock as movimientosStockTable,
  insumos as insumosTable,
  mediosPago as mediosPagoTable,
  proveedores as proveedoresTable,
  rubrosGasto as rubrosGastoTable,
  sucursales as sucursalesTable,
  viaticos as viaticosTable,
} from "@/lib/db/schema";
import { fieldErrors, requireRole, type ActionResult } from "./_helpers";
import { egresoSchema } from "@/lib/validations/egreso";
import { applyMovementTx } from "./stock";
import {
  cierreConMovimientosDelEgresoTx,
  dueñoDelEgresoTx,
  habilitarProveedorEnSucursalTx,
  verificarCajaParaGastoTx,
} from "./egresos-alta";
import {
  deleteMovimientosByRefTx,
  emitMovimientoBancarioTx,
  getCuentaIdForMpTx,
} from "./movimientos-bancarios-helpers";
import type {
  Egreso,
  Insumo,
  MedioPago,
  Proveedor,
  RubroGasto,
  Sucursal,
} from "@/lib/types";
import type { EgresoConDetalle } from "./egresos-helpers";
import { resolverProveedorInline } from "./proveedores";
import { coberturaFacturasTx } from "./proveedor-cuenta-helpers";
import { montosAPagar } from "@/lib/proveedor-cuenta";

export interface EgresoFiltros {
  sucursalId?: string;
  rubroId?: string;
  proveedorId?: string;
  desde?: string; // ISO
  hasta?: string; // ISO
  soloPendientes?: boolean;
  /** Por defecto los anulados no se listan: no cuentan en ningún número. */
  incluirAnulados?: boolean;
}

function createId() {
  return crypto.randomUUID();
}

function mapEgreso(row: typeof egresosTable.$inferSelect): Egreso {
  return {
    id: row.id,
    fecha: row.fecha.toISOString(),
    sucursal_id: row.sucursalId,
    rubro_id: row.rubroId,
    insumo_id: row.insumoId ?? undefined,
    proveedor_id: row.proveedorId ?? undefined,
    cantidad: row.cantidad ?? undefined,
    valor: row.valor,
    mp_id: row.mpId ?? undefined,
    mp1_cuenta_id: row.mp1CuentaId ?? undefined,
    mp2_id: row.mp2Id ?? undefined,
    valor2: row.valor2 ?? undefined,
    mp2_cuenta_id: row.mp2CuentaId ?? undefined,
    observacion: row.observacion ?? undefined,
    comprobante: row.comprobante ?? undefined,
    pagado: row.pagado,
    cubierto_a_cuenta: row.cubiertoACuenta ?? undefined,
    anulado: row.anulado,
    usuario_id: row.usuarioId,
  };
}

function mapRubro(row: typeof rubrosGastoTable.$inferSelect): RubroGasto {
  return {
    id: row.id,
    rubro: row.rubro,
    subrubro: row.subrubro ?? undefined,
    activo: row.activo,
  };
}

function mapSucursal(row: typeof sucursalesTable.$inferSelect): Sucursal {
  return {
    id: row.id,
    nombre: row.nombre,
    activo: row.activo,
    slug: row.slug ?? undefined,
    direccion: row.direccion ?? undefined,
    telefono: row.telefono ?? undefined,
    horario_resumen: row.horarioResumen ?? undefined,
    rating: row.rating ?? undefined,
    reviews: row.reviews ?? undefined,
    mapa_url: row.mapaUrl ?? undefined,
    descripcion_corta: row.descripcionCorta ?? undefined,
  };
}

function mapInsumo(row: typeof insumosTable.$inferSelect): Insumo {
  return {
    id: row.id,
    sucursal_id: row.sucursalId,
    nombre: row.nombre,
    codigo: row.codigo ?? undefined,
    unidad_medida: row.unidadMedida,
    tamano_envase: row.tamanoEnvase,
    precio_envase: row.precioEnvase,
    precio_unitario: row.precioUnitario ?? null,
    rinde: row.rinde ?? undefined,
    umbral_stock_bajo: row.umbralStockBajo,
    activo: row.activo,
    tipo: row.tipo,
    vendible: row.vendible,
    precio_venta: row.precioVenta ?? undefined,
    precio_venta_efectivo: row.precioVentaEfectivo ?? undefined,
    grupo_reemplazo: row.grupoReemplazo ?? undefined,
  };
}

function mapProveedor(row: typeof proveedoresTable.$inferSelect): Proveedor {
  return {
    id: row.id,
    nombre: row.nombre,
    telefono: row.telefono ?? undefined,
    cuit: row.cuit ?? undefined,
    deuda_pendiente: row.deudaPendiente,
  };
}

function mapMedioPago(row: typeof mediosPagoTable.$inferSelect): MedioPago {
  return {
    id: row.id,
    sucursal_id: row.sucursalId,
    codigo: row.codigo,
    nombre: row.nombre,
    activo: row.activo,
    cuenta_id: row.cuentaId ?? undefined,
    recargo_pct: row.recargoPct,
    moneda: row.moneda,
    mueve_plata: row.muevePlata,
  };
}

async function loadEgresoLookups(egresos: Egreso[]) {
  const db = getDb();
  const rubroIds = Array.from(new Set(egresos.map((item) => item.rubro_id)));
  const sucursalIds = Array.from(new Set(egresos.map((item) => item.sucursal_id)));
  const insumoIds = Array.from(
    new Set(egresos.map((item) => item.insumo_id).filter(Boolean)),
  ) as string[];
  const proveedorIds = Array.from(
    new Set(egresos.map((item) => item.proveedor_id).filter(Boolean)),
  ) as string[];
  const medioPagoIds = Array.from(
    new Set(
      egresos
        .flatMap((item) => [item.mp_id, item.mp2_id])
        .filter(Boolean) as string[],
    ),
  );

  const [rubrosRows, sucursalesRows, insumosRows, proveedoresRows, mediosPagoRows] =
    await Promise.all([
      rubroIds.length > 0
        ? db
            .select()
            .from(rubrosGastoTable)
            .where(inArray(rubrosGastoTable.id, rubroIds))
        : Promise.resolve([]),
      sucursalIds.length > 0
        ? db
            .select()
            .from(sucursalesTable)
            .where(inArray(sucursalesTable.id, sucursalIds))
        : Promise.resolve([]),
      insumoIds.length > 0
        ? db
            .select()
            .from(insumosTable)
            .where(inArray(insumosTable.id, insumoIds))
        : Promise.resolve([]),
      proveedorIds.length > 0
        ? db
            .select()
            .from(proveedoresTable)
            .where(inArray(proveedoresTable.id, proveedorIds))
        : Promise.resolve([]),
      medioPagoIds.length > 0
        ? db
            .select()
            .from(mediosPagoTable)
            .where(inArray(mediosPagoTable.id, medioPagoIds))
        : Promise.resolve([]),
    ]);

  return {
    rubrosById: new Map(rubrosRows.map((item) => [item.id, mapRubro(item)])),
    sucursalesById: new Map(
      sucursalesRows.map((item) => [item.id, mapSucursal(item)]),
    ),
    insumosById: new Map(insumosRows.map((item) => [item.id, mapInsumo(item)])),
    proveedoresById: new Map(
      proveedoresRows.map((item) => [item.id, mapProveedor(item)]),
    ),
    mediosPagoById: new Map(
      mediosPagoRows.map((item) => [item.id, mapMedioPago(item)]),
    ),
  };
}

function detallar(
  egresos: Egreso[],
  lookups: Awaited<ReturnType<typeof loadEgresoLookups>>,
): EgresoConDetalle[] {
  return egresos.map((egreso) => ({
    egreso,
    rubro: lookups.rubrosById.get(egreso.rubro_id) ?? null,
    sucursal: lookups.sucursalesById.get(egreso.sucursal_id) ?? null,
    insumo: egreso.insumo_id
      ? (lookups.insumosById.get(egreso.insumo_id) ?? null)
      : null,
    proveedor: egreso.proveedor_id
      ? (lookups.proveedoresById.get(egreso.proveedor_id) ?? null)
      : null,
    mp: egreso.mp_id ? (lookups.mediosPagoById.get(egreso.mp_id) ?? null) : null,
    mp2: egreso.mp2_id
      ? (lookups.mediosPagoById.get(egreso.mp2_id) ?? null)
      : null,
  }));
}

export async function listEgresos(
  filtros: EgresoFiltros = {},
): Promise<EgresoConDetalle[]> {
  const user = await requireUser();
  const scope = buildAccessScope(user);

  if (filtros.sucursalId && !isSucursalAllowed(scope, filtros.sucursalId)) {
    return [];
  }

  const filters = [inArray(egresosTable.sucursalId, scope.sucursalIdsPermitidas)];
  if (!filtros.incluirAnulados) {
    filters.push(eq(egresosTable.anulado, false));
  }
  if (filtros.sucursalId) {
    filters.push(eq(egresosTable.sucursalId, filtros.sucursalId));
  }
  if (filtros.rubroId) {
    filters.push(eq(egresosTable.rubroId, filtros.rubroId));
  }
  if (filtros.proveedorId) {
    filters.push(eq(egresosTable.proveedorId, filtros.proveedorId));
  }
  if (filtros.desde) {
    filters.push(gte(egresosTable.fecha, new Date(filtros.desde)));
  }
  if (filtros.hasta) {
    filters.push(lte(egresosTable.fecha, new Date(filtros.hasta)));
  }
  if (filtros.soloPendientes) {
    filters.push(eq(egresosTable.pagado, false));
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(egresosTable)
    .where(and(...filters))
    .orderBy(desc(egresosTable.fecha));

  const egresos = rows.map(mapEgreso);
  if (egresos.length === 0) return [];

  const lookups = await loadEgresoLookups(egresos);
  return detallar(egresos, lookups);
}

export async function getEgreso(
  egresoId: string,
): Promise<EgresoConDetalle | null> {
  const user = await requireUser();
  const scope = buildAccessScope(user);
  const db = getDb();
  const [row] = await db
    .select()
    .from(egresosTable)
    .where(eq(egresosTable.id, egresoId))
    .limit(1);

  if (!row) return null;
  if (!scope.sucursalIdsPermitidas.includes(row.sucursalId)) return null;

  const egreso = mapEgreso(row);
  const lookups = await loadEgresoLookups([egreso]);
  return detallar([egreso], lookups)[0] ?? null;
}

export type CreateEgresoResult =
  | { ok: true; egresoId: string }
  | { ok: false; errors: Record<string, string[]> };

/**
 * Crea un egreso.
 * - Si hay insumo + cantidad, registra entrada de stock.
 * - Si queda pendiente y tiene proveedor, suma a deuda_pendiente.
 */
export async function createEgreso(
  _prev: CreateEgresoResult | null,
  formData: FormData,
): Promise<CreateEgresoResult> {
  const user = await requireRole(["admin", "encargada"]);
  const scope = buildAccessScope(user);

  // Alta inline del proveedor, si el form la pidió. Va antes de validar para
  // que el gasto siga con el proveedor recién creado y no haya que salir al
  // catálogo a mitad de la carga.
  const prov = await resolverProveedorInline(formData);
  if (!prov.ok) return { ok: false, errors: prov.errors };

  const parsed = egresoSchema.safeParse({
    fecha: formData.get("fecha"),
    sucursal_id: formData.get("sucursal_id"),
    rubro_id: formData.get("rubro_id"),
    insumo_id: formData.get("insumo_id"),
    proveedor_id: prov.proveedorId || null,
    comprobante: formData.get("comprobante"),
    cantidad: formData.get("cantidad"),
    valor: formData.get("valor"),
    mp_id: formData.get("mp_id"),
    mp1_cuenta_id: formData.get("mp1_cuenta_id"),
    mp2_id: formData.get("mp2_id"),
    valor2: formData.get("valor2"),
    mp2_cuenta_id: formData.get("mp2_cuenta_id"),
    observacion: formData.get("observacion"),
    pagado: formData.get("pagado") ?? false,
  });

  if (!parsed.success) {
    return { ok: false, errors: fieldErrors(parsed.error) };
  }
  const data = parsed.data;

  if (!isSucursalAllowed(scope, data.sucursal_id)) {
    return {
      ok: false,
      errors: { sucursal_id: ["No tienes acceso a esa sucursal"] },
    };
  }

  const ymdFecha =
    data.fecha && /^\d{4}-\d{2}-\d{2}$/.test(data.fecha)
      ? data.fecha
      : hoyAr();

  let fechaIso: string;
  if (data.fecha && /^\d{4}-\d{2}-\d{2}$/.test(data.fecha)) {
    // El gasto tiene que caer en ESE día argentino. Armarlo desde la medianoche
    // del server (UTC) lo dejaba a las 21:00 del día anterior en Argentina, o
    // sea en la caja equivocada cuando se cargaba temprano.
    fechaIso = instanteEnFechaAr(data.fecha);
  } else {
    fechaIso = new Date().toISOString();
  }

  const egresoId = createId();
  const db = getDb();
  try {
    await db.transaction(async (tx) => {
      await verificarCajaParaGastoTx(tx, data.sucursal_id, ymdFecha);
      if (data.proveedor_id) {
        await habilitarProveedorEnSucursalTx(tx, data.proveedor_id, data.sucursal_id);
      }

      // El medio 1 cubre lo que no paga el medio 2 (si lo hay).
      const valor2 = data.mp2_id ? (data.valor2 ?? 0) : 0;
      const valor1 = data.valor - valor2;

      await tx.insert(egresosTable).values({
        id: egresoId,
        fecha: new Date(fechaIso),
        sucursalId: data.sucursal_id,
        rubroId: data.rubro_id,
        insumoId: data.insumo_id ?? null,
        proveedorId: data.proveedor_id ?? null,
        cantidad: data.cantidad ?? null,
        valor: data.valor,
        mpId: data.mp_id,
        mp1CuentaId: data.mp1_cuenta_id ?? null,
        mp2Id: data.mp2_id ?? null,
        valor2: data.mp2_id ? valor2 : null,
        mp2CuentaId: data.mp2_cuenta_id ?? null,
        observacion: data.observacion ?? null,
        comprobante: data.comprobante ?? null,
        pagado: data.pagado,
        usuarioId: user.id,
      });

      if (data.insumo_id && data.cantidad && data.cantidad > 0) {
        // `cantidad` viene en ENVASES. El stock se lleva en la unidad base del
        // insumo (ml/g/ud), igual que el consumo por receta y la valuación, así
        // que convertimos a unidad base con el tamaño del envase.
        const [insumoRow] = await tx
          .select({
            tamanoEnvase: insumosTable.tamanoEnvase,
            tipo: insumosTable.tipo,
          })
          .from(insumosTable)
          .where(eq(insumosTable.id, data.insumo_id))
          .limit(1);
        const tamanoEnvase = insumoRow?.tamanoEnvase ?? 1;
        await applyMovementTx(tx, {
          insumo_id: data.insumo_id,
          sucursal_id: data.sucursal_id,
          delta: data.cantidad * tamanoEnvase,
          tipo: "compra",
          motivo: `${data.cantidad} envase(s)`,
          ref_tipo: "egreso",
          ref_id: egresoId,
          usuario_id: user.id,
          // La mercadería de reventa que llega va al depósito; a la góndola
          // pasa con una reposición.
          ubicacion: insumoRow?.tipo === "venta" ? "deposito" : undefined,
        });
      }

      if (data.pagado) {
        // Un movimiento bancario por cada medio usado. La cuenta es la elegida
        // (override) o, si no se eligió, la cuenta por defecto del medio.
        // El schema ya exige el medio cuando pagado es true; este chequeo es
        // para que el tipo lo sepa y no haya que forzarlo.
        const pagos: Array<{
          mpId: string;
          cuentaOverride?: string;
          monto: number;
        }> = data.mp_id
          ? [{ mpId: data.mp_id, cuentaOverride: data.mp1_cuenta_id, monto: valor1 }]
          : [];
        if (data.mp2_id) {
          pagos.push({
            mpId: data.mp2_id,
            cuentaOverride: data.mp2_cuenta_id,
            monto: valor2,
          });
        }
        // Sin observación el movimiento decía literalmente "Egreso", y en la
        // caja aparecía un "Egreso $4.000" imposible de rastrear. El rubro
        // siempre está cargado (es obligatorio), así que sirve de concepto.
        const [rubroDelEgreso] = await tx
          .select({
            rubro: rubrosGastoTable.rubro,
            subrubro: rubrosGastoTable.subrubro,
          })
          .from(rubrosGastoTable)
          .where(eq(rubrosGastoTable.id, data.rubro_id))
          .limit(1);
        const conceptoRubro = rubroDelEgreso
          ? [rubroDelEgreso.rubro, rubroDelEgreso.subrubro]
              .filter(Boolean)
              .join(" · ")
          : "Egreso";

        for (const pago of pagos) {
          if (pago.monto <= 0) continue;
          const cuentaId =
            pago.cuentaOverride ?? (await getCuentaIdForMpTx(tx, pago.mpId));
          if (cuentaId) {
            await emitMovimientoBancarioTx(tx, {
              cuentaId,
              fecha: new Date(fechaIso),
              monto: -Math.abs(pago.monto),
              tipo: "egreso",
              sucursalId: data.sucursal_id,
              refTipo: "egreso",
              refId: egresoId,
              descripcion: data.observacion ?? conceptoRubro,
              usuarioId: user.id,
            });
          }
        }
      }

      if (!data.pagado && data.proveedor_id) {
        const [proveedor] = await tx
          .select()
          .from(proveedoresTable)
          .where(eq(proveedoresTable.id, data.proveedor_id))
          .limit(1);
        if (proveedor) {
          await tx
            .update(proveedoresTable)
            .set({ deudaPendiente: proveedor.deudaPendiente + data.valor })
            .where(eq(proveedoresTable.id, data.proveedor_id));
        }
      }
    });
  } catch (error) {
    return {
      ok: false,
      errors: {
        _: [error instanceof Error ? error.message : "No se pudo crear el egreso"],
      },
    };
  }

  revalidatePath("/egresos");
  revalidatePath("/stock");
  revalidatePath("/dashboard");
  revalidatePath("/caja");
  revalidatePath("/catalogos/proveedores");
  revalidatePath("/bancos");
  return { ok: true, egresoId };
}

/**
 * Marca un gasto como pagado, o vuelve a dejarlo a pagar.
 *
 * `mpId` viene cuando el gasto se cargó a cuenta corriente del proveedor y
 * todavía no tenía medio de pago: recién ahora, cuando el proveedor vino a
 * cobrar, se sabe con qué se le pagó. Es el dato que decide de qué cuenta sale
 * la plata, así que se pregunta en el momento en el que la plata sale y no una
 * semana antes.
 */
export async function togglePagadoEgreso(
  egresoId: string,
  mpId?: string,
  mpCuentaId?: string,
): Promise<ActionResult> {
  const user = await requireRole(["admin", "encargada"]);
  const scope = buildAccessScope(user);
  const db = getDb();
  const [egreso] = await db
    .select()
    .from(egresosTable)
    .where(eq(egresosTable.id, egresoId))
    .limit(1);

  if (!egreso) return { ok: false, errors: { _: ["Egreso no encontrado"] } };
  if (!scope.sucursalIdsPermitidas.includes(egreso.sucursalId)) {
    return { ok: false, errors: { _: ["No tienes acceso a ese egreso"] } };
  }

  // Igual que al anular: el gasto de una liquidación, un anticipo o un viático
  // se maneja desde esa pantalla. Dejar pendiente la liquidación de Anita
  // desde Gastos borró su pago y la caja quedó $400.000 arriba (1/12/2026).
  const dueño = await dueñoDelEgresoTx(db, egresoId);
  if (dueño) {
    return {
      ok: false,
      errors: { _: [`Este gasto lo generó un registro de ${dueño}. Se maneja desde ahí, no desde Gastos.`] },
    };
  }
  if (egreso.pagado) {
    const cerrado = await cierreConMovimientosDelEgresoTx(db, egresoId, egreso.sucursalId);
    if (cerrado) {
      return {
        ok: false,
        errors: {
          _: [
            `Este gasto se pagó el ${formatYmdAr(cerrado)} y esa caja ya está cerrada: dejarlo pendiente cambiaría ese arqueo. Si de verdad no se pagó, reabrí ese cierre desde Caja y volvé a intentarlo.`,
          ],
        },
      };
    }
  }

  const vaAPagarse = !egreso.pagado;
  const mpEfectivo = vaAPagarse ? (mpId ?? egreso.mpId) : egreso.mpId;

  // Lo que ya cubren los pagos a cuenta no vuelve a salir de la caja. Sin esto,
  // la factura de Walter de $686.917 con $400.000 ya pagados a cuenta sacaba
  // los $686.917 enteros. Ver drizzle/0079.
  const cubierto =
    vaAPagarse && egreso.proveedorId
      ? ((await coberturaFacturasTx(db, egreso.proveedorId)).get(egreso.id)
          ?.cubierto ?? 0)
      : 0;
  const falta = egreso.valor - cubierto;

  // Cubierta entera no mueve plata, así que no hace falta saber con qué.
  if (vaAPagarse && falta > 0 && !mpEfectivo) {
    return { ok: false, errors: { mp_id: ["Elegí con qué se pagó"] } };
  }

  await db.transaction(async (tx) => {
    const nuevoPagado = vaAPagarse;
    await tx
      .update(egresosTable)
      .set({
        pagado: nuevoPagado,
        // Si el medio se eligió recién ahora, queda guardado en el gasto: si no,
        // al desmarcarlo y volver a marcarlo habría que elegirlo de nuevo, y el
        // historial no diría con qué se pagó.
        ...(nuevoPagado && mpId
          ? { mpId, mp1CuentaId: mpCuentaId ?? egreso.mp1CuentaId }
          : {}),
        // Queda guardado para que esa plata no cubra otra factura, y para
        // devolverla al saldo si se la vuelve a dejar pendiente.
        cubiertoACuenta: nuevoPagado && cubierto > 0 ? cubierto : null,
      })
      .where(eq(egresosTable.id, egresoId));

    if (nuevoPagado) {
      // Un movimiento por cada medio usado, igual que al crear el egreso, por lo
      // que falta: lo cubierto a cuenta ya salió de la caja cuando se pagó.
      const { valor1, valor2 } = montosAPagar(
        egreso.valor - (egreso.mp2Id ? (egreso.valor2 ?? 0) : 0),
        egreso.mp2Id ? (egreso.valor2 ?? 0) : 0,
        cubierto,
      );
      const pagos: Array<{
        mpId: string;
        cuentaOverride: string | null;
        monto: number;
      }> = mpEfectivo
        ? [
            {
              mpId: mpEfectivo,
              cuentaOverride: mpCuentaId ?? egreso.mp1CuentaId,
              monto: valor1,
            },
          ]
        : [];
      if (egreso.mp2Id) {
        pagos.push({
          mpId: egreso.mp2Id,
          cuentaOverride: egreso.mp2CuentaId,
          monto: valor2,
        });
      }
      for (const pago of pagos) {
        if (pago.monto <= 0) continue;
        const cuentaId =
          pago.cuentaOverride ?? (await getCuentaIdForMpTx(tx, pago.mpId));
        if (cuentaId) {
          await emitMovimientoBancarioTx(tx, {
            cuentaId,
            fecha: new Date(),
            monto: -Math.abs(pago.monto),
            tipo: "egreso",
            sucursalId: egreso.sucursalId,
            refTipo: "egreso",
            refId: egreso.id,
            descripcion: egreso.observacion ?? "Pago a proveedor",
            usuarioId: user.id,
          });
        }
      }
    } else {
      await deleteMovimientosByRefTx(tx, "egreso", egreso.id);
    }

    if (egreso.proveedorId) {
      const [proveedor] = await tx
        .select()
        .from(proveedoresTable)
        .where(eq(proveedoresTable.id, egreso.proveedorId))
        .limit(1);
      if (proveedor) {
        // La deuda se mueve por lo que salió de la caja: lo cubierto a cuenta
        // ya la había bajado cuando se registró el pago.
        const nextDebt = egreso.pagado
          ? proveedor.deudaPendiente + egreso.valor - (egreso.cubiertoACuenta ?? 0)
          : Math.max(0, proveedor.deudaPendiente - falta);
        await tx
          .update(proveedoresTable)
          .set({ deudaPendiente: nextDebt })
          .where(eq(proveedoresTable.id, egreso.proveedorId));
      }
    }
  });

  revalidatePath("/egresos");
  revalidatePath("/dashboard");
  revalidatePath("/caja");
  revalidatePath("/catalogos/proveedores");
  revalidatePath("/bancos");
  return { ok: true };
}

/**
 * Anula un gasto y deshace lo que movió.
 *
 * No se borra: se marca, y las lecturas lo filtran (listEgresos, analytics, el
 * total por proveedor y el efectivo de la liquidación). Así el gasto sale de
 * todos los números pero queda el rastro de que existió, igual que las ventas.
 *
 * Revierte:
 *   · los movimientos bancarios y sus impuestos, si estaba pagado
 *   · el stock que sumó la compra, con un movimiento que lo descuenta
 *   · la deuda con el proveedor, si estaba pendiente de pago
 *
 * Lo que NO revierte, y conviene saberlo: el precio del insumo. Una compra
 * pisa el precio del envase con lo que se pagó, y el anterior no queda guardado
 * en ningún lado, así que no hay a qué volver. Si el precio quedó mal, se
 * corrige a mano en el insumo.
 */
export async function anularEgreso(
  egresoId: string,
  motivo?: string,
): Promise<ActionResult> {
  const user = await requireRole(["admin", "encargada"]);
  const scope = buildAccessScope(user);
  const db = getDb();

  const [egreso] = await db
    .select()
    .from(egresosTable)
    .where(eq(egresosTable.id, egresoId))
    .limit(1);
  if (!egreso) return { ok: false, errors: { _: ["Gasto no encontrado"] } };
  if (!isSucursalAllowed(scope, egreso.sucursalId)) {
    return { ok: false, errors: { _: ["No tenés acceso a ese gasto"] } };
  }
  if (egreso.anulado) {
    return { ok: false, errors: { _: ["Este gasto ya estaba anulado"] } };
  }

  // Los gastos que nacen de un viático, un anticipo o una liquidación los
  // maneja esa pantalla: anularlos por acá dejaría al viático o a la
  // liquidación apuntando a un gasto anulado, sin enterarse.
  const [dueñoViatico] = await db
    .select({ id: viaticosTable.id })
    .from(viaticosTable)
    .where(eq(viaticosTable.egresoId, egresoId))
    .limit(1);
  const [dueñoAnticipo] = await db
    .select({ id: anticiposTable.id })
    .from(anticiposTable)
    .where(eq(anticiposTable.egresoId, egresoId))
    .limit(1);
  const [dueñoLiquidacion] = await db
    .select({ id: liquidacionesTable.id })
    .from(liquidacionesTable)
    .where(eq(liquidacionesTable.egresoId, egresoId))
    .limit(1);
  const dueño = dueñoViatico
    ? 'viáticos'
    : dueñoAnticipo
      ? 'anticipos'
      : dueñoLiquidacion
        ? 'liquidaciones'
        : null;
  if (dueño) {
    return {
      ok: false,
      errors: {
        _: [
          `Este gasto lo generó un registro de ${dueño}. Anulalo desde ahí, no desde Gastos.`,
        ],
      },
    };
  }

  // La caja de ese día no puede estar cerrada: sus totales quedaron congelados.
  const ymdEgreso = egreso.fecha.toLocaleDateString('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  });
  const [cierre] = await db
    .select({ fecha: cierresCajaTable.fecha })
    .from(cierresCajaTable)
    .where(
      and(
        eq(cierresCajaTable.sucursalId, egreso.sucursalId),
        eq(cierresCajaTable.fecha, ymdEgreso),
      ),
    )
    .limit(1);
  if (cierre) {
    return {
      ok: false,
      errors: {
        _: [
          `La caja del ${cierre.fecha} ya está cerrada y este gasto entró en ese arqueo. Reabrí ese cierre desde Caja y volvé a intentarlo.`,
        ],
      },
    };
  }

  const nota = motivo?.trim();

  try {
    await db.transaction(async (tx) => {
      // Plata: sólo hay movimientos si estaba pagado. Los impuestos comparten
      // ref_id, así que se van con el mismo delete.
      await deleteMovimientosByRefTx(tx, "egreso", egresoId);

      // Stock: se descuenta lo que la compra había sumado, con su propio
      // movimiento para que en el libro se vea que entró y salió.
      const compras = await tx
        .select()
        .from(movimientosStockTable)
        .where(eq(movimientosStockTable.refId, egresoId));
      for (const compra of compras) {
        // Una reposición no es stock que entró: sólo cambió de lugar.
        if (compra.tipo === "reposicion") continue;
        await applyMovementTx(tx, {
          insumo_id: compra.insumoId,
          sucursal_id: compra.sucursalId,
          delta: -compra.cantidad,
          tipo: "ajuste_manual",
          motivo: "Salida por gasto anulado",
          ref_tipo: "egreso_anulado",
          ref_id: egresoId,
          usuario_id: user.id,
          // Sale de donde había entrado (el depósito, si era reventa).
          ubicacion: compra.ubicacion ?? undefined,
        });
      }

      // Pagada con una parte cubierta a cuenta: esos pagos quedan libres para
      // las otras facturas, así que la deuda baja en lo que cubrían. Ver
      // drizzle/0079.
      if (egreso.pagado && egreso.proveedorId && egreso.cubiertoACuenta) {
        const [prov] = await tx
          .select({ deuda: proveedoresTable.deudaPendiente })
          .from(proveedoresTable)
          .where(eq(proveedoresTable.id, egreso.proveedorId))
          .limit(1);
        if (prov) {
          await tx
            .update(proveedoresTable)
            .set({ deudaPendiente: prov.deuda - egreso.cubiertoACuenta })
            .where(eq(proveedoresTable.id, egreso.proveedorId));
        }
      }

      // Deuda con el proveedor: sólo se había sumado si quedó sin pagar.
      if (!egreso.pagado && egreso.proveedorId) {
        const [prov] = await tx
          .select({ deuda: proveedoresTable.deudaPendiente })
          .from(proveedoresTable)
          .where(eq(proveedoresTable.id, egreso.proveedorId))
          .limit(1);
        if (prov) {
          await tx
            .update(proveedoresTable)
            .set({ deudaPendiente: prov.deuda - egreso.valor })
            .where(eq(proveedoresTable.id, egreso.proveedorId));
        }
      }

      await tx
        .update(egresosTable)
        .set({
          anulado: true,
          observacion: `${egreso.observacion ? `${egreso.observacion} · ` : ""}ANULADO${nota ? `: ${nota}` : ""}`,
        })
        .where(eq(egresosTable.id, egresoId));
    });
  } catch (error) {
    return {
      ok: false,
      errors: {
        _: [error instanceof Error ? error.message : "No se pudo anular el gasto"],
      },
    };
  }

  revalidatePath("/egresos");
  revalidatePath("/caja");
  revalidatePath("/bancos");
  revalidatePath("/stock");
  revalidatePath("/dashboard");
  revalidatePath("/catalogos/proveedores");
  revalidatePath("/catalogos/insumos");
  return { ok: true };
}
