"use server";

import { factorPromoConPagoMixto } from "@/lib/ventas/pago-mixto";
import { and, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client/postgres";
import {
  aperturasCaja as aperturasCajaTable,
  clientes as clientesTable,
  cierresCaja as cierresCajaTable,
  empleados as empleadosTable,
  ingresoLineas as ingresoLineasTable,
  ingresos as ingresosTable,
  insumos as insumosTable,
  mediosPago as mediosPagoTable,
  motivosDescuento as motivosDescuentoTable,
  movimientosCc as movimientosCcTable,
  recetas as recetasTable,
  servicios as serviciosTable,
  sucursales as sucursalesTable,
} from "@/lib/db/schema";
import { requireUser } from "@/lib/auth/session";
import { buildAccessScope, isSucursalAllowed } from "@/lib/auth/access";
import {
  buildCostoInsumosByServicio,
  buildRecetasByServicio,
  comisionMontoServicio,
  factorEfectivoSobreLista,
  computeBreakdown,
  computeDescuento,
  computeRecargos,
  detallarLineas,
  type IngresoConDetalle,
} from "./ingresos-helpers";
import {
  insumoUsado,
  limpiarReemplazos,
  type Reemplazos,
} from "@/lib/ventas/tinturas";
import {
  ingresoDesdeFormData,
  ingresoSchema,
} from "@/lib/validations/ingreso";
import { fieldErrors, requireRole } from "./_helpers";
import { applyMovementTx } from "./stock";
import {
  emitMovimientoBancarioTx,
  getCuentaIdForMpTx,
} from "./movimientos-bancarios-helpers";
import { canjearGiftCardTx } from "./gift-cards";
import type {
  Cliente,
  Empleado,
  Ingreso,
  IngresoLinea,
  Insumo,
  MedioPago,
  Receta,
  Servicio,
} from "@/lib/types";
import { formatYmdAr, hoyAr, sumarDiasYmd } from "@/lib/fecha-ar";

export interface IngresoFiltros {
  sucursalId?: string;
  empleadoId?: string;
  clienteId?: string;
  /** Solo los tickets que llevan este producto (insumo de venta). */
  insumoId?: string;
  desde?: string; // ISO
  hasta?: string; // ISO
  incluirAnulados?: boolean;
  revision?: "ok" | "error" | "sin"; // "sin" = sin revisar
}

function createId() {
  return crypto.randomUUID();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function existeIngreso(id: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: ingresosTable.id })
    .from(ingresosTable)
    .where(eq(ingresosTable.id, id))
    .limit(1);
  return !!row;
}

function mapIngreso(row: typeof ingresosTable.$inferSelect): Ingreso {
  return {
    id: row.id,
    fecha: row.fecha.toISOString(),
    sucursal_id: row.sucursalId,
    cliente_id: row.clienteId ?? undefined,
    subtotal: row.subtotal,
    descuento_pct: row.descuentoPct,
    descuento_monto: row.descuentoMonto,
    descuento_motivo_id: row.descuentoMotivoId ?? undefined,
    total: row.total,
    mp1_id: row.mp1Id,
    valor1: row.valor1,
    mp1_cuenta_id: row.mp1CuentaId ?? undefined,
    mp2_id: row.mp2Id ?? undefined,
    valor2: row.valor2 ?? undefined,
    mp2_cuenta_id: row.mp2CuentaId ?? undefined,
    mp3_id: row.mp3Id ?? undefined,
    valor3: row.valor3 ?? undefined,
    mp3_cuenta_id: row.mp3CuentaId ?? undefined,
    observacion: row.observacion ?? undefined,
    usuario_id: row.usuarioId,
    anulado: row.anulado,
    // Se reutiliza la columna `revision`: "ok" = satisfecho, "error" = no satisfecho.
    cliente_satisfecho:
      row.revision === "ok" ? true : row.revision === "error" ? false : undefined,
    satisfaccion_nota: row.revisionNota ?? undefined,
  };
}

function mapIngresoLinea(row: typeof ingresoLineasTable.$inferSelect): IngresoLinea {
  return {
    id: row.id,
    ingreso_id: row.ingresoId,
    servicio_id: row.servicioId ?? undefined,
    insumo_id: row.insumoId ?? undefined,
    empleado_id: row.empleadoId ?? undefined,
    precio_efectivo: row.precioEfectivo,
    cantidad: row.cantidad,
    subtotal: row.subtotal,
    comision_pct: row.comisionPct,
    comision_monto: row.comisionMonto,
    soporta_descuento: row.soportaDescuento,
    promo_servicio_id: row.promoServicioId ?? undefined,
    reemplazos: row.reemplazos ?? undefined,
  };
}

function mapCliente(row: typeof clientesTable.$inferSelect): Cliente {
  return {
    id: row.id,
    nombre: row.nombre,
    telefono: row.telefono ?? undefined,
    observacion: row.observacion ?? undefined,
    activo: row.activo,
    saldo_cc: row.saldoCc,
    cuenta_corriente_habilitada: row.cuentaCorrienteHabilitada,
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

function mapServicio(row: typeof serviciosTable.$inferSelect): Servicio {
  return {
    id: row.id,
    rubro: row.rubro,
    nombre: row.nombre,
    codigo: row.codigo ?? undefined,
    precio_lista: row.precioLista,
    precio_efectivo: row.precioEfectivo,
    comision_default_pct: row.comisionDefaultPct,
    activo: row.activo,
    duracion_min: row.duracionMin ?? undefined,
    descripcion_corta: row.descripcionCorta ?? undefined,
    destacado_pct: row.destacadoPct ?? undefined,
  };
}

function mapEmpleado(row: typeof empleadosTable.$inferSelect): Empleado {
  return {
    id: row.id,
    nombre: row.nombre,
    activo: row.activo,
    sucursal_principal_id: row.sucursalPrincipalId,
    tipo_comision: row.tipoComision,
    porcentaje_default: row.porcentajeDefault,
    sueldo_basico_semanal: row.sueldoBasicoSemanal,
    valor_hora: row.valorHora,
    viatico_por_dia: row.viaticoPorDia,
    viatico_sabado: row.viaticoSabado,
    horas_por_semana: row.horasPorSemana,
    dias_trabajo: row.diasTrabajo ?? [],
    dias_viatico: row.diasViatico ?? [],
    observacion: row.observacion ?? undefined,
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

function mapReceta(row: typeof recetasTable.$inferSelect): Receta {
  return {
    id: row.id,
    sucursal_id: row.sucursalId,
    servicio_id: row.servicioId,
    insumo_id: row.insumoId,
    cantidad: row.cantidad,
    confirmada: row.confirmada,
  };
}

async function loadIngresoCatalogs(args: {
  ingresos: Ingreso[];
  lineas: IngresoLinea[];
}) {
  const db = getDb();
  const clienteIds = Array.from(
    new Set(args.ingresos.map((item) => item.cliente_id).filter(Boolean)),
  ) as string[];
  const medioPagoIds = Array.from(
    new Set(
      args.ingresos.flatMap((item) =>
        [item.mp1_id, item.mp2_id, item.mp3_id].filter(Boolean),
      ),
    ),
  ) as string[];
  const servicioIds = Array.from(
    new Set(args.lineas.map((item) => item.servicio_id).filter(Boolean)),
  ) as string[];
  const insumoIdsDirectos = Array.from(
    new Set(args.lineas.map((item) => item.insumo_id).filter(Boolean)),
  ) as string[];
  const empleadoIds = Array.from(
    new Set(args.lineas.map((item) => item.empleado_id).filter(Boolean)),
  ) as string[];
  // Las recetas son por sucursal: solo las de las sucursales de estos ingresos.
  const sucursalIds = Array.from(
    new Set(args.ingresos.map((item) => item.sucursal_id).filter(Boolean)),
  ) as string[];

  const [clientesRows, mediosPagoRows, serviciosRows, empleadosRows, recetasRows] =
    await Promise.all([
      clienteIds.length > 0
        ? db
            .select()
            .from(clientesTable)
            .where(inArray(clientesTable.id, clienteIds))
        : Promise.resolve([]),
      medioPagoIds.length > 0
        ? db
            .select()
            .from(mediosPagoTable)
            .where(inArray(mediosPagoTable.id, medioPagoIds))
        : Promise.resolve([]),
      servicioIds.length > 0
        ? db
            .select()
            .from(serviciosTable)
            .where(inArray(serviciosTable.id, servicioIds))
        : Promise.resolve([]),
      empleadoIds.length > 0
        ? db
            .select()
            .from(empleadosTable)
            .where(inArray(empleadosTable.id, empleadoIds))
        : Promise.resolve([]),
      servicioIds.length > 0 && sucursalIds.length > 0
        ? db
            .select()
            .from(recetasTable)
            .where(
              and(
                inArray(recetasTable.servicioId, servicioIds),
                inArray(recetasTable.sucursalId, sucursalIds),
              ),
            )
        : Promise.resolve([]),
    ]);

  const recetaRowsMapped = recetasRows.map(mapReceta);
  const insumoIds = Array.from(
    new Set([
      ...recetaRowsMapped.map((item) => item.insumo_id),
      ...insumoIdsDirectos,
      // La tintura que se usó en lugar de la de la receta, para su costo.
      ...args.lineas.flatMap((item) => Object.values(item.reemplazos ?? {})),
    ]),
  );
  const insumosRows =
    insumoIds.length > 0
      ? await db
          .select()
          .from(insumosTable)
          .where(inArray(insumosTable.id, insumoIds))
      : [];

  const servicios = serviciosRows.map(mapServicio);
  const empleados = empleadosRows.map(mapEmpleado);
  const insumos = insumosRows.map(mapInsumo);
  const costoInsumosByServicio = buildCostoInsumosByServicio(
    recetaRowsMapped,
    insumos,
  );

  return {
    clientesById: new Map(clientesRows.map((item) => [item.id, mapCliente(item)])),
    mediosPagoById: new Map(
      mediosPagoRows.map((item) => [item.id, mapMedioPago(item)]),
    ),
    serviciosById: new Map(servicios.map((item) => [item.id, item])),
    insumosById: new Map(insumos.map((item) => [item.id, item])),
    empleadosById: new Map(empleados.map((item) => [item.id, item])),
    costoInsumosByServicio,
    recetasByServicio: buildRecetasByServicio(recetaRowsMapped),
  };
}

function buildIngresosConDetalle(args: {
  ingresos: Ingreso[];
  lineas: IngresoLinea[];
  clientesById: Map<string, Cliente>;
  mediosPagoById: Map<string, MedioPago>;
  serviciosById: Map<string, Servicio>;
  insumosById: Map<string, Insumo>;
  empleadosById: Map<string, Empleado>;
  costoInsumosByServicio: Map<string, number>;
  recetasByServicio: Map<string, Receta[]>;
}) {
  const lineasByIngreso = new Map<string, IngresoLinea[]>();
  for (const linea of args.lineas) {
    const current = lineasByIngreso.get(linea.ingreso_id) ?? [];
    current.push(linea);
    lineasByIngreso.set(linea.ingreso_id, current);
  }

  return args.ingresos.map((ingreso): IngresoConDetalle => {
    const lineas = detallarLineas(
      lineasByIngreso.get(ingreso.id) ?? [],
      {
        serviciosById: args.serviciosById,
        insumosById: args.insumosById,
        empleadosById: args.empleadosById,
        costoInsumosByServicio: args.costoInsumosByServicio,
        recetasByServicio: args.recetasByServicio,
      },
      ingreso.sucursal_id,
    );
    return {
      ingreso,
      cliente: ingreso.cliente_id
        ? (args.clientesById.get(ingreso.cliente_id) ?? null)
        : null,
      mp1: args.mediosPagoById.get(ingreso.mp1_id) ?? null,
      mp2: ingreso.mp2_id
        ? (args.mediosPagoById.get(ingreso.mp2_id) ?? null)
        : null,
      mp3: ingreso.mp3_id
        ? (args.mediosPagoById.get(ingreso.mp3_id) ?? null)
        : null,
      lineas,
      breakdown: computeBreakdown(ingreso, lineas),
    };
  });
}

export async function listIngresos(
  filtros: IngresoFiltros = {},
): Promise<IngresoConDetalle[]> {
  const user = await requireUser();
  const scope = buildAccessScope(user);

  if (filtros.sucursalId && !isSucursalAllowed(scope, filtros.sucursalId)) {
    return [];
  }
  // Fail-closed: un empleado sin ficha vinculada (empleado_id) no ve ninguna
  // venta, en vez de filtrar "abierto" y ver todas las de la sucursal.
  if (scope.rol === "empleado" && !scope.empleadoId) {
    return [];
  }
  if (
    scope.rol === "empleado" &&
    filtros.empleadoId &&
    filtros.empleadoId !== scope.empleadoId
  ) {
    return [];
  }

  const filters = [inArray(ingresosTable.sucursalId, scope.sucursalIdsPermitidas)];
  if (!filtros.incluirAnulados) {
    filters.push(eq(ingresosTable.anulado, false));
  }
  if (filtros.sucursalId) {
    filters.push(eq(ingresosTable.sucursalId, filtros.sucursalId));
  }
  if (filtros.clienteId) {
    filters.push(eq(ingresosTable.clienteId, filtros.clienteId));
  }
  if (filtros.insumoId) {
    // "¿A quién le vendimos esta pulsera?": el ticket entero, no solo la línea.
    filters.push(
      inArray(
        ingresosTable.id,
        getDb()
          .select({ id: ingresoLineasTable.ingresoId })
          .from(ingresoLineasTable)
          .where(eq(ingresoLineasTable.insumoId, filtros.insumoId)),
      ),
    );
  }
  if (filtros.desde) {
    filters.push(gte(ingresosTable.fecha, new Date(filtros.desde)));
  }
  if (filtros.hasta) {
    filters.push(lte(ingresosTable.fecha, new Date(filtros.hasta)));
  }
  if (filtros.revision === "sin") {
    filters.push(isNull(ingresosTable.revision));
  } else if (filtros.revision === "ok" || filtros.revision === "error") {
    filters.push(eq(ingresosTable.revision, filtros.revision));
  }

  const db = getDb();
  const ingresosRows = await db
    .select()
    .from(ingresosTable)
    .where(and(...filters))
    .orderBy(desc(ingresosTable.fecha));

  if (ingresosRows.length === 0) return [];

  let lineas = (
    await db
      .select()
      .from(ingresoLineasTable)
      .where(
        inArray(
          ingresoLineasTable.ingresoId,
          ingresosRows.map((item) => item.id),
        ),
      )
  ).map(mapIngresoLinea);

  const empleadoId = scope.rol === "empleado" ? scope.empleadoId : filtros.empleadoId;
  if (empleadoId) {
    const ingresoIdsPermitidos = new Set(
      lineas
        .filter((linea) => linea.empleado_id === empleadoId)
        .map((linea) => linea.ingreso_id),
    );
    // SOLO sus líneas, no todas las del ticket.
    //
    // Antes se devolvían las ventas en las que ella participó, enteras. En un
    // ticket que atienden dos profesionales eso le sumaba la comisión de la
    // otra: "en Ángela me tendría que dar $42.000 no $53.700, y veo que en la
    // venta de Facunda García quizás está el problema; hay dos profesionales
    // que lo realizaron". Los $11.700 de diferencia eran exactamente las dos
    // líneas de Camila en ese ticket.
    //
    // El total del ticket no se toca —sigue siendo el de la venta—, lo que se
    // acota son las líneas, que es lo que se pidió al filtrar por ella.
    lineas = lineas.filter((linea) => linea.empleado_id === empleadoId);
    const ingresos = ingresosRows
      .filter((item) => ingresoIdsPermitidos.has(item.id))
      .map(mapIngreso);
    if (ingresos.length === 0) return [];
    const lookups = await loadIngresoCatalogs({ ingresos, lineas });
    return buildIngresosConDetalle({
      ingresos,
      lineas,
      ...lookups,
    });
  }

  const ingresos = ingresosRows.map(mapIngreso);
  const lookups = await loadIngresoCatalogs({ ingresos, lineas });
  return buildIngresosConDetalle({
    ingresos,
    lineas,
    ...lookups,
  });
}

export async function getIngreso(
  ingresoId: string,
): Promise<IngresoConDetalle | null> {
  const user = await requireUser();
  const scope = buildAccessScope(user);
  const db = getDb();
  const [row] = await db
    .select()
    .from(ingresosTable)
    .where(eq(ingresosTable.id, ingresoId))
    .limit(1);

  if (!row) return null;
  if (!scope.sucursalIdsPermitidas.includes(row.sucursalId)) return null;

  const lineas = (
    await db
      .select()
      .from(ingresoLineasTable)
      .where(eq(ingresoLineasTable.ingresoId, ingresoId))
  ).map(mapIngresoLinea);

  if (scope.rol === "empleado") {
    // Fail-closed: sin ficha vinculada no ve ningún detalle; con ficha, solo
    // las ventas donde participó.
    if (!scope.empleadoId) return null;
    const isOwn = lineas.some((linea) => linea.empleado_id === scope.empleadoId);
    if (!isOwn) return null;
  }

  const ingreso = mapIngreso(row);
  const lookups = await loadIngresoCatalogs({
    ingresos: [ingreso],
    lineas,
  });
  return buildIngresosConDetalle({
    ingresos: [ingreso],
    lineas,
    ...lookups,
  })[0] ?? null;
}

export type CreateIngresoResult =
  | { ok: true; ingresoId: string; warnings?: string[] }
  | { ok: false; errors: Record<string, string[]> };

export async function createIngreso(
  formData: FormData,
): Promise<CreateIngresoResult> {
  // Sin "empleado": las ventas las carga el mostrador.
  //
  // No es sólo la regla del salón. Esta función nunca validó que las líneas se
  // le asignen a quien la llama, y el selector de empleada del formulario ofrece
  // a todas las activas: con el rol empleado habilitado, cualquiera podía
  // registrar una venta y adjudicarle la comisión a otra persona. El chequeo de
  // rol que había en listIngresos era sólo para LEER.
  const user = await requireRole(["admin", "encargada"]);
  const scope = buildAccessScope(user);

  const lineasRaw = formData.get("lineas");
  let lineasParsed: unknown = [];
  if (typeof lineasRaw === "string") {
    try {
      lineasParsed = JSON.parse(lineasRaw);
    } catch {
      return { ok: false, errors: { lineas: ["JSON invalido"] } };
    }
  }

  const parsed = ingresoSchema.safeParse(
    ingresoDesdeFormData(formData, lineasParsed),
  );

  if (!parsed.success) {
    return { ok: false, errors: fieldErrors(parsed.error) };
  }

  if (!isSucursalAllowed(scope, parsed.data.sucursal_id)) {
    return {
      ok: false,
      errors: { sucursal_id: ["No tienes acceso a esa sucursal"] },
    };
  }

  const data = parsed.data;

  // La misma venta que llega dos veces. Centro, 02/11: Ana Camila Segli quedó
  // cargada dos veces con dos segundos de diferencia —el botón se rehabilita
  // entre que termina el guardado y cambia la pantalla—, y la comisión de la
  // peluquera salió doble. El formulario manda un id por venta y se usa como id
  // del ingreso: si ya existe, ésta es la repetición y se devuelve la primera.
  const envioId = String(formData.get("envio_id") ?? "");
  const idDelEnvio = UUID_RE.test(envioId) ? envioId : null;
  if (idDelEnvio && (await existeIngreso(idDelEnvio))) {
    return { ok: true, ingresoId: idDelEnvio };
  }

  // Satisfacción del cliente (la marca quien registra la venta). Por defecto
  // se asume satisfecho; solo se guarda "no satisfecho" si se desmarca.
  const satisfechoRaw = formData.get("cliente_satisfecho");
  const clienteNoSatisfecho =
    satisfechoRaw === "false" || satisfechoRaw === "no" || satisfechoRaw === "0";
  const satisfaccionNota = String(formData.get("satisfaccion_nota") ?? "").trim();

  // El precio de la línea es unitario en los dos casos: un servicio también
  // puede venir por cantidad (cinco cortes en el mismo ticket).
  const subtotalLinea = (linea: (typeof data.lineas)[number]) =>
    linea.precio_efectivo * linea.cantidad;
  const subtotal = data.lineas.reduce((acc, linea) => acc + subtotalLinea(linea), 0);
  const { descuentoMonto, descuentoPct, totalNeto } = computeDescuento({
    subtotal,
    descuentoTipo: data.descuento_tipo,
    descuentoValor: data.descuento_valor,
  });

  const db = getDb();

  // El tercer medio es función paga: si la sucursal no lo tiene prendido, el
  // formulario no lo muestra, y esto frena una venta que lo traiga igual.
  if (data.mp3_id) {
    const [suc] = await db
      .select({ medio3Habilitado: sucursalesTable.medio3Habilitado })
      .from(sucursalesTable)
      .where(eq(sucursalesTable.id, data.sucursal_id))
      .limit(1);
    if (!suc?.medio3Habilitado) {
      return {
        ok: false,
        errors: {
          mp3_id: ["Esta sucursal no tiene habilitado el tercer medio de pago"],
        },
      };
    }
  }

  // Recargo automático según el medio de pago (ej. tarjeta de crédito).
  // El recargo se calcula sobre la porción base cobrada con cada medio.
  const mpIds = [data.mp1_id, data.mp2_id, data.mp3_id].filter(Boolean) as string[];
  const mediosRows =
    mpIds.length > 0
      ? await db
          .select()
          .from(mediosPagoTable)
          .where(inArray(mediosPagoTable.id, mpIds))
      : [];
  const recargoPctById = new Map(mediosRows.map((m) => [m.id, m.recargoPct]));

  // Cuenta corriente: el medio con código "CC" no es un cobro real, sino que
  // genera deuda en la cuenta corriente del cliente (no impacta en bancos).
  const codigoById = new Map(mediosRows.map((m) => [m.id, m.codigo]));
  const mp1EsCc = codigoById.get(data.mp1_id) === "CC";
  const mp2EsCc = data.mp2_id ? codigoById.get(data.mp2_id) === "CC" : false;
  const mp3EsCc = data.mp3_id ? codigoById.get(data.mp3_id) === "CC" : false;
  const usaCc = mp1EsCc || mp2EsCc || mp3EsCc;
  if (usaCc && !data.cliente_id) {
    return {
      ok: false,
      errors: {
        cliente_id: [
          "Para cargar a cuenta corriente tenés que elegir un cliente",
        ],
      },
    };
  }

  // Gift card: el medio "GIFT" tampoco es un cobro real. La plata entró cuando
  // se vendió la tarjeta; acá sólo se descuenta el saldo. Esto sí es una venta
  // -el servicio se prestó- así que el ingreso se registra completo y la
  // empleada cobra su comisión; lo único que no pasa es que entre plata.
  const mp1EsGift = codigoById.get(data.mp1_id) === "GIFT";
  const mp2EsGift = data.mp2_id ? codigoById.get(data.mp2_id) === "GIFT" : false;
  const mp3EsGift = data.mp3_id ? codigoById.get(data.mp3_id) === "GIFT" : false;
  if (mp1EsGift && !data.gift_card_1_id) {
    return {
      ok: false,
      errors: { gift_card_1_id: ["Elegí qué gift card se está canjeando"] },
    };
  }
  if (mp2EsGift && !data.gift_card_2_id) {
    return {
      ok: false,
      errors: { gift_card_2_id: ["Elegí qué gift card se está canjeando"] },
    };
  }
  if (mp3EsGift && !data.gift_card_3_id) {
    return {
      ok: false,
      errors: { gift_card_3_id: ["Elegí qué gift card se está canjeando"] },
    };
  }

  // Cobro en otra moneda: sin la cotización el importe en pesos no se puede
  // explicar ni rehacer. Es el dato que hoy se perdía, porque la sacaban con la
  // calculadora y cargaban sólo el resultado.
  const monedaById = new Map(mediosRows.map((m) => [m.id, m.moneda]));
  const usaOtraMoneda =
    monedaById.get(data.mp1_id) !== "ARS" ||
    (!!data.mp2_id && monedaById.get(data.mp2_id) !== "ARS") ||
    (!!data.mp3_id && monedaById.get(data.mp3_id) !== "ARS");
  if (usaOtraMoneda && !(Number(data.cotizacion) > 0)) {
    return {
      ok: false,
      errors: { cotizacion: ["Poné la cotización que usaste"] },
    };
  }

  const { valor1Cobrado, valor2Cobrado, valor3Cobrado, total } =
    computeRecargos({
      totalNeto,
      mp1Id: data.mp1_id,
      valor1: data.valor1,
      mp2Id: data.mp2_id,
      valor2: data.valor2,
      mp3Id: data.mp3_id,
      valor3: data.valor3,
      recargoPctById,
    });

  // Hay motivos de descuento donde el servicio se regala por decisión del
  // negocio -publicidad, canje con influencers- y la chica igual lo trabajó:
  // ahí el descuento lo pone el local y no le baja la comisión. Está marcado en
  // el motivo, una vez, y no se pregunta en el mostrador: el caso real que lo
  // originó fue una venta de $22.000 al 100% de descuento donde la comisión
  // quedó en cero sin que nadie lo notara hasta el día siguiente.
  let motivoIgnoraDescuento = false;
  if (descuentoMonto > 0 && data.descuento_motivo_id) {
    const [motivo] = await db
      .select({
        comisionIgnoraDescuento: motivosDescuentoTable.comisionIgnoraDescuento,
      })
      .from(motivosDescuentoTable)
      .where(eq(motivosDescuentoTable.id, data.descuento_motivo_id))
      .limit(1);
    motivoIgnoraDescuento = motivo?.comisionIgnoraDescuento ?? false;
  }

  // Precio en efectivo del catálogo: es la base de la comisión (ver
  // comisionMontoServicio). Se lee acá y no se confía en el precio que vino del
  // formulario, que es el que se le cobró a la clienta.
  const servicioIdsComision = Array.from(
    new Set(
      data.lineas
        .filter(
          (l): l is Extract<typeof l, { tipo: "servicio" }> =>
            l.tipo === "servicio",
        )
        .map((l) => l.servicio_id),
    ),
  );
  const precioEfectivoById = new Map(
    (servicioIdsComision.length > 0
      ? await db
          .select({
            id: serviciosTable.id,
            precioEfectivo: serviciosTable.precioEfectivo,
          })
          .from(serviciosTable)
          .where(inArray(serviciosTable.id, servicioIdsComision))
      : []
    ).map((s) => [s.id, s.precioEfectivo]),
  );

  // Una promo cobrada a precio de lista comisiona sobre su precio en efectivo,
  // igual que un servicio suelto. Los precios se leen acá, no del formulario.
  const promoIdsLista = Array.from(
    new Set(
      data.lineas
        .filter(
          (l): l is Extract<typeof l, { tipo: "servicio" }> =>
            l.tipo === "servicio" && !!l.promo_servicio_id && l.precio_tipo === "lista",
        )
        .map((l) => l.promo_servicio_id as string),
    ),
  );
  const factorPromoListaById = new Map(
    (promoIdsLista.length > 0
      ? await db
          .select({
            id: serviciosTable.id,
            precioEfectivo: serviciosTable.precioEfectivo,
            precioLista: serviciosTable.precioLista,
          })
          .from(serviciosTable)
          .where(inArray(serviciosTable.id, promoIdsLista))
      : []
    ).map((s) => [s.id, factorEfectivoSobreLista(s.precioEfectivo, s.precioLista)]),
  );

  const comisionMontoDeLinea = (
    linea: Extract<(typeof data.lineas)[number], { tipo: "servicio" }>,
  ): number =>
    comisionMontoServicio({
      // Por cantidad: si se cargaron cinco cortes en una línea, la comisión es
      // por los cinco. Los dos precios se multiplican igual para que la base
      // siga siendo comparable con lo cobrado.
      precioCobrado: linea.precio_efectivo * linea.cantidad,
      precioEfectivoServicio: (() => {
        const unitario = precioEfectivoById.get(linea.servicio_id);
        return unitario != null ? unitario * linea.cantidad : undefined;
      })(),
      esDePromo: !!linea.promo_servicio_id,
      factorPromoLista:
        linea.promo_servicio_id && linea.precio_tipo === "lista"
          ? (() => {
              const factor = factorPromoListaById.get(linea.promo_servicio_id);
              // Pago mixto: parte se cobró a efectivo, así que lo cobrado ya
              // está más cerca del precio en efectivo.
              return factor != null && data.fraccion_efectivo
                ? factorPromoConPagoMixto(factor, data.fraccion_efectivo)
                : factor;
            })()
          : undefined,
      comisionPct: linea.comision_pct,
      soportaDescuento: linea.soporta_descuento && !motivoIgnoraDescuento,
      subtotal,
      descuentoMonto,
    });

  const ingresoId = idDelEnvio ?? createId();

  // Fecha retroactiva: una venta que no se cargó el día que pasó.
  //
  // Pedido desde las dos sucursales, que se estaban trabando: cuando un día no
  // se carga (pasó con el 26/9 en Yerba Buena), esas ventas no existen en
  // ningún lado —ni en facturación, ni en comisiones, ni en los reportes— y
  // cargarlas hoy las mete en el día equivocado, que ensucia dos días en vez
  // de arreglar uno.
  //
  // Se acota a 60 días para atrás porque el error de tipeo que importa es el
  // año: un 2025 en vez de 2026 mandaría la venta a un período ya liquidado.
  const fechaPedida = (data.fecha ?? "").trim();
  let fecha = new Date();
  if (fechaPedida) {
    if (fechaPedida > hoyAr()) {
      return { ok: false, errors: { fecha: ["No se puede cargar a futuro"] } };
    }
    if (fechaPedida < sumarDiasYmd(hoyAr(), -60)) {
      return {
        ok: false,
        errors: { fecha: ["Esa fecha es de hace más de 60 días. Avisanos y lo cargamos nosotros."] },
      };
    }
    // Mediodía argentino: dentro del día elegido mire desde donde se mire, sin
    // que el corrimiento de zona lo pase al día anterior o al siguiente.
    fecha = new Date(`${fechaPedida}T12:00:00-03:00`);
  }
  // hoyAr y no toISOString: el server corre en UTC y la apertura de caja se
  // guarda con la fecha ARGENTINA (ver caja/apertura). Con toISOString, a partir
  // de las 21:00 hora argentina esto devolvía la fecha de MAÑANA, así que la
  // venta buscaba una apertura que no existía y tiraba "Tenés que abrir la caja
  // de hoy" aunque estuviera abierta — todas las noches, en el horario en que un
  // salón justamente cierra. Y de paso el chequeo de caja cerrada tampoco
  // encontraba el cierre de hoy, o sea que dejaba vender sobre un día cerrado.
  // El dia de la venta, que ya no es necesariamente hoy. Todo lo que sigue
  // —caja abierta, caja cerrada, el movimiento bancario— se cuelga de aca, asi
  // que una venta retroactiva cae en el arqueo del dia que corresponde.
  const hoyYmd = fechaPedida || hoyAr();
  const esRetroactiva = hoyYmd !== hoyAr();
  const warnings: string[] = [];

  try {
    await db.transaction(async (tx) => {
      const [cierreDelDia] = await tx
        .select({ id: cierresCajaTable.id })
        .from(cierresCajaTable)
        .where(
          and(
            eq(cierresCajaTable.sucursalId, data.sucursal_id),
            eq(cierresCajaTable.fecha, hoyYmd),
          ),
        )
        .limit(1);

      if (cierreDelDia) {
        // Decir la fecha y el camino exacto.
        //
        // Este mensaje salió a producción sin la fecha —"La caja del  ya esta
        // cerrada"— y encima mandaba a "reabrir ese cierre desde Caja" sin
        // decir dónde. El cierre viejo se alcanza por Caja → Cierres
        // anteriores → "Ver más", que no es obvio: Jo quedó trabada cargando
        // el pack de masajes del 29/09 sin saber que ese camino existía.
        throw new Error(
          esRetroactiva
            ? `Esa venta es del ${formatYmdAr(hoyYmd)} y la caja de ese día ya está cerrada. Para cargarla, entrá a Caja → Cierres anteriores, abrí el cierre del ${formatYmdAr(hoyYmd)} y tocá "Reabrir cierre". Después volvé a guardar la venta y cerrá de nuevo ese día.`
            : "La caja de hoy ya está cerrada para esta sucursal. Reabrí el cierre desde Caja para registrar más ventas.",
        );
      }

      // Apertura obligatoria: no se puede vender si la caja del día no fue abierta.
      const [aperturaDelDia] = await tx
        .select({ id: aperturasCajaTable.id })
        .from(aperturasCajaTable)
        .where(
          and(
            eq(aperturasCajaTable.sucursalId, data.sucursal_id),
            eq(aperturasCajaTable.fecha, hoyYmd),
          ),
        )
        .limit(1);

      if (!aperturaDelDia) {
        // Nombrar el día, no decir "hoy".
        //
        // En una venta retroactiva el chequeo es sobre la caja de ESE día, pero
        // el mensaje decía "la caja de hoy" — y hoy casi siempre está abierta,
        // así que la frase era incomprensible justo cuando el sistema tenía
        // razón. Pasó en Centro cargando ventas del 26/09: "y la caja está
        // abierta porque acabo de grabar una venta".
        throw new Error(
          esRetroactiva
            ? `Esa venta es del ${formatYmdAr(hoyYmd)} y la caja de ese día nunca se abrió. Abrila desde Caja → Abrir caja, con el selector "Abrir otro día".`
            : "Tenés que abrir la caja de hoy antes de registrar ventas.",
        );
      }

      await tx.insert(ingresosTable).values({
        id: ingresoId,
        fecha,
        sucursalId: data.sucursal_id,
        clienteId: data.cliente_id ?? null,
        subtotal,
        descuentoPct,
        descuentoMonto,
        descuentoMotivoId:
          descuentoMonto > 0 ? (data.descuento_motivo_id ?? null) : null,
        total,
        mp1Id: data.mp1_id,
        valor1: valor1Cobrado,
        mp1CuentaId: data.mp1_cuenta_id ?? null,
        mp2Id: data.mp2_id ?? null,
        valor2: valor2Cobrado,
        mp2CuentaId: data.mp2_cuenta_id ?? null,
        mp3Id: data.mp3_id ?? null,
        valor3: valor3Cobrado,
        mp3CuentaId: data.mp3_cuenta_id ?? null,
        cotizacion: usaOtraMoneda ? (Number(data.cotizacion) || null) : null,
        observacion: data.observacion ?? null,
        usuarioId: user.id,
        anulado: false,
        // Satisfacción del cliente marcada al registrar (default: satisfecho).
        revision: clienteNoSatisfecho ? "error" : "ok",
        revisionNota:
          clienteNoSatisfecho && satisfaccionNota ? satisfaccionNota : null,
      });

      const lineasServicio = data.lineas.filter(
        (l): l is Extract<typeof l, { tipo: "servicio" }> => l.tipo === "servicio",
      );
      const lineasProducto = data.lineas.filter(
        (l): l is Extract<typeof l, { tipo: "producto" }> => l.tipo === "producto",
      );

      // Validar que los insumos vendidos sigan siendo de venta y activos
      const insumoIdsVendidos = Array.from(
        new Set(lineasProducto.map((l) => l.insumo_id)),
      );
      const insumosVendidosRows =
        insumoIdsVendidos.length > 0
          ? await tx
              .select()
              .from(insumosTable)
              .where(inArray(insumosTable.id, insumoIdsVendidos))
          : [];
      const insumosVendiblesById = new Map(
        insumosVendidosRows.map((row) => [row.id, row]),
      );
      for (const linea of lineasProducto) {
        const insumo = insumosVendiblesById.get(linea.insumo_id);
        if (!insumo || !insumo.activo || insumo.tipo !== "venta") {
          throw new Error(
            `El producto seleccionado no está disponible para la venta`,
          );
        }
      }

      const servicioIds = Array.from(
        new Set(lineasServicio.map((linea) => linea.servicio_id)),
      );
      const recetasRows =
        servicioIds.length > 0
          ? await tx
              .select()
              .from(recetasTable)
              .where(
                and(
                  inArray(recetasTable.servicioId, servicioIds),
                  eq(recetasTable.sucursalId, data.sucursal_id),
                ),
              )
          : [];
      const recetaMap = new Map<string, Array<(typeof recetasTable.$inferSelect)>>(
        servicioIds.map((servicioId) => [servicioId, []]),
      );
      for (const receta of recetasRows) {
        const current = recetaMap.get(receta.servicioId) ?? [];
        current.push(receta);
        recetaMap.set(receta.servicioId, current);
      }

      // La tintura elegida al cobrar (ver lib/ventas/tinturas). Se valida antes
      // de guardar: si no corresponde, la venta no se registra.
      const insumoIdsReemplazo = Array.from(
        new Set([
          ...recetasRows.map((r) => r.insumoId),
          ...lineasServicio.flatMap((l) => Object.values(l.reemplazos ?? {})),
        ]),
      );
      const insumosReemplazoById = new Map(
        (insumoIdsReemplazo.length > 0 &&
        lineasServicio.some((l) => l.reemplazos && Object.keys(l.reemplazos).length > 0)
          ? await tx
              .select()
              .from(insumosTable)
              .where(inArray(insumosTable.id, insumoIdsReemplazo))
          : []
        ).map((row) => [
          row.id,
          {
            id: row.id,
            sucursal_id: row.sucursalId,
            nombre: row.nombre,
            unidad_medida: row.unidadMedida,
            activo: row.activo,
            grupo_reemplazo: row.grupoReemplazo,
          },
        ]),
      );
      const reemplazosDeLinea = new Map<(typeof data.lineas)[number], Reemplazos | null>();
      for (const linea of lineasServicio) {
        reemplazosDeLinea.set(
          linea,
          limpiarReemplazos({
            reemplazos: linea.reemplazos,
            insumosReceta: (recetaMap.get(linea.servicio_id) ?? []).map((r) => r.insumoId),
            insumosById: insumosReemplazoById,
            sucursalId: data.sucursal_id,
          }),
        );
      }

      await tx.insert(ingresoLineasTable).values(
        data.lineas.map((linea) => {
          if (linea.tipo === "producto") {
            const subtotalProd = linea.precio_efectivo * linea.cantidad;
            // Sin vendedora asignada no hay comisión, aunque venga un % en el
            // payload: la comisión es de alguien o no es.
            const pctProd = linea.empleado_id ? linea.comision_pct : 0;
            // Los productos tienen la misma doble columna que los servicios
            // (precio_venta = tarjeta, precio_venta_efectivo = efectivo), así
            // que corre el mismo criterio: la comisión sale del precio en
            // efectivo y el recargo de tarjeta queda para el local.
            const precioEfectivoProd =
              insumosVendiblesById.get(linea.insumo_id)?.precioVentaEfectivo ??
              undefined;
            return {
              id: createId(),
              ingresoId,
              servicioId: null,
              insumoId: linea.insumo_id,
              empleadoId: linea.empleado_id ?? null,
              precioEfectivo: linea.precio_efectivo,
              cantidad: linea.cantidad,
              subtotal: subtotalProd,
              comisionPct: pctProd,
              comisionMonto: comisionMontoServicio({
                precioCobrado: subtotalProd,
                // Por cantidad: el precio de catálogo es unitario.
                precioEfectivoServicio:
                  precioEfectivoProd != null
                    ? precioEfectivoProd * linea.cantidad
                    : undefined,
                esDePromo: false,
                comisionPct: pctProd,
                // El motivo también rige acá: si el descuento lo pone el local,
                // lo pone para todo el ticket, no sólo para los servicios.
                soportaDescuento: !motivoIgnoraDescuento,
                subtotal,
                descuentoMonto,
              }),
              soportaDescuento: !motivoIgnoraDescuento,
              promoServicioId: null,
            };
          }
          return {
            id: createId(),
            ingresoId,
            servicioId: linea.servicio_id,
            insumoId: null,
            empleadoId: linea.empleado_id,
            precioEfectivo: linea.precio_efectivo,
            cantidad: linea.cantidad,
            subtotal: linea.precio_efectivo * linea.cantidad,
            comisionPct: linea.comision_pct,
            comisionMonto: comisionMontoDeLinea(linea),
            // El mismo criterio con el que se calculó el monto de arriba: si se
            // guardara sólo linea.soporta_descuento, el ticket diría un criterio
            // y el número mostraría otro.
            soportaDescuento: linea.soporta_descuento && !motivoIgnoraDescuento,
            promoServicioId: linea.promo_servicio_id ?? null,
            reemplazos: reemplazosDeLinea.get(linea) ?? null,
          };
        }),
      );


      const deltasPorInsumo = new Map<string, number>();
      for (const linea of lineasServicio) {
        const recetasDeServicio = recetaMap.get(linea.servicio_id) ?? [];
        for (const receta of recetasDeServicio) {
          // Por la cantidad de la línea: cinco cortes gastan cinco veces la
          // receta. Sin esto el stock se descontaría una sola vez y el faltante
          // aparecería recién en el próximo recuento, sin explicación.
          // Los gramos de la receta, de la tintura que se usó.
          const insumoId = insumoUsado(receta.insumoId, reemplazosDeLinea.get(linea));
          deltasPorInsumo.set(
            insumoId,
            (deltasPorInsumo.get(insumoId) ?? 0) -
              receta.cantidad * linea.cantidad,
          );
        }
      }
      for (const linea of lineasProducto) {
        deltasPorInsumo.set(
          linea.insumo_id,
          (deltasPorInsumo.get(linea.insumo_id) ?? 0) - linea.cantidad,
        );
      }

      const insumoIds = Array.from(deltasPorInsumo.keys());
      const insumosRows =
        insumoIds.length > 0
          ? await tx
              .select()
              .from(insumosTable)
              .where(inArray(insumosTable.id, insumoIds))
          : [];
      const insumoNombreById = new Map(
        insumosRows.map((item) => [item.id, item.nombre]),
      );

      for (const [insumoId, delta] of deltasPorInsumo.entries()) {
        const { stock } = await applyMovementTx(tx, {
          insumo_id: insumoId,
          sucursal_id: data.sucursal_id,
          delta,
          tipo: "venta",
          ref_tipo: "ingreso",
          ref_id: ingresoId,
          usuario_id: user.id,
        });

        if (stock.cantidad < 0) {
          warnings.push(
            `Stock negativo en ${insumoNombreById.get(insumoId) ?? "insumo"}: ${stock.cantidad}`,
          );
        }
      }

      // Movimientos bancarios: una entrada por cada medio de pago usado
      const cobros: Array<{
        mpId: string;
        monto: number;
        cuentaOverride?: string;
        esCc: boolean;
        giftCardId?: string;
      }> = [
        {
          mpId: data.mp1_id,
          monto: valor1Cobrado,
          cuentaOverride: data.mp1_cuenta_id,
          esCc: mp1EsCc,
          giftCardId: mp1EsGift ? data.gift_card_1_id : undefined,
        },
      ];
      if (data.mp2_id && valor2Cobrado != null) {
        cobros.push({
          mpId: data.mp2_id,
          monto: valor2Cobrado,
          cuentaOverride: data.mp2_cuenta_id,
          esCc: mp2EsCc,
          giftCardId: mp2EsGift ? data.gift_card_2_id : undefined,
        });
      }
      if (data.mp3_id && valor3Cobrado != null) {
        cobros.push({
          mpId: data.mp3_id,
          monto: valor3Cobrado,
          cuentaOverride: data.mp3_cuenta_id,
          esCc: mp3EsCc,
          giftCardId: mp3EsGift ? data.gift_card_3_id : undefined,
        });
      }

      // Canje: descuenta el saldo de cada tarjeta usada. canjearGiftCardTx hace
      // un UPDATE condicional; si la tarjeta no da (sin saldo, anulada, de otra
      // sucursal) tira y toda la venta hace rollback, que es lo que queremos:
      // no puede quedar registrada una venta cobrada con una tarjeta que no
      // existía.
      for (const cobro of cobros) {
        if (!cobro.giftCardId || cobro.monto <= 0) continue;
        await canjearGiftCardTx(tx, {
          giftCardId: cobro.giftCardId,
          sucursalId: data.sucursal_id,
          monto: cobro.monto,
          ingresoId,
          usuarioId: user.id,
          fecha,
        });
      }

      // Porción fiada: genera deuda en la cuenta corriente del cliente en lugar
      // de impactar en bancos. Un único cargo por venta.
      const montoCc = cobros.reduce(
        (acc, c) => (c.esCc ? acc + c.monto : acc),
        0,
      );
      if (montoCc > 0) {
        const clienteIdCc = data.cliente_id!;
        const [cli] = await tx
          .select()
          .from(clientesTable)
          .where(eq(clientesTable.id, clienteIdCc))
          .limit(1);
        if (!cli) throw new Error("Cliente no encontrado");
        if (!cli.cuentaCorrienteHabilitada) {
          throw new Error("El cliente no tiene la cuenta corriente habilitada");
        }
        await tx.insert(movimientosCcTable).values({
          id: createId(),
          clienteId: clienteIdCc,
          fecha,
          tipo: "cargo",
          monto: montoCc,
          sucursalId: data.sucursal_id,
          mpId: null,
          refTipo: "ingreso",
          refId: ingresoId,
          descripcion: "Venta fiada a cuenta corriente",
          usuarioId: user.id,
        });
        await tx
          .update(clientesTable)
          .set({ saldoCc: cli.saldoCc + montoCc })
          .where(eq(clientesTable.id, clienteIdCc));
      }

      for (const cobro of cobros) {
        if (cobro.esCc) continue; // lo fiado no entra a bancos
        // Un canje tampoco: esa plata entró cuando se vendió la tarjeta. Si
        // emitiera movimiento acá, el arqueo del día daría sobrante.
        if (cobro.giftCardId) continue;
        const cuentaId =
          cobro.cuentaOverride ?? (await getCuentaIdForMpTx(tx, cobro.mpId));
        if (!cuentaId) {
          warnings.push(
            "Medio de pago sin cuenta asignada: el cobro no impacta en bancos hasta asignarla.",
          );
          continue;
        }
        await emitMovimientoBancarioTx(tx, {
          cuentaId,
          fecha,
          monto: cobro.monto,
          tipo: "ingreso",
          sucursalId: data.sucursal_id,
          refTipo: "ingreso",
          refId: ingresoId,
          descripcion: "Cobro de venta",
          usuarioId: user.id,
        });
      }
    });
  } catch (error) {
    // Las dos llegaron a la vez y ésta perdió contra la clave primaria: la
    // venta está guardada una vez, que es lo que se quería.
    if (idDelEnvio && (await existeIngreso(idDelEnvio))) {
      return { ok: true, ingresoId: idDelEnvio };
    }
    return {
      ok: false,
      errors: {
        _: [error instanceof Error ? error.message : "No se pudo crear la venta"],
      },
    };
  }

  revalidatePath("/ventas");
  revalidatePath("/stock");
  revalidatePath("/dashboard");
  revalidatePath("/caja");
  revalidatePath("/bancos");
  if (usaCc) {
    revalidatePath("/catalogos/clientes");
    // El saldo del cliente cambió: el aviso de "tiene X a favor" del form de
    // venta tiene que reflejarlo en la próxima venta.
    revalidatePath("/ventas/nueva");
  }
  return { ok: true, ingresoId, warnings: warnings.length ? warnings : undefined };
}
