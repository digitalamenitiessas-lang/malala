"use server";

import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client/postgres";

type DbOrTx = ReturnType<typeof getDb> | Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
import { requireSupabaseRuntime } from "@/lib/db/env";
import { buildAccessScope, isSucursalAllowed } from "@/lib/auth/access";
import { requireUser } from "@/lib/auth/session";
import {
  anticipos as anticiposTable,
  descuentos as descuentosTable,
  horasExtra as horasExtraTable,
  viaticos as viaticosTable,
  cierresCaja as cierresCajaTable,
  empleados as empleadosTable,
  egresos as egresosTable,
  ingresoLineas as ingresoLineasTable,
  ingresos as ingresosTable,
  insumos as insumosTable,
  liquidacionLineas as liquidacionLineasTable,
  liquidaciones as liquidacionesTable,
  mediosPago as mediosPagoTable,
  profesionalesHorarios as profesionalesHorariosTable,
  profiles as profilesTable,
  rubrosGasto as rubrosGastoTable,
  servicios as serviciosTable,
  sucursales as sucursalesTable,
} from "@/lib/db/schema";
import type {
  Empleado,
  Liquidacion,
  LiquidacionEstado,
  LiquidacionLinea,
  MedioPago,
  Sucursal,
  TipoComision,
} from "@/lib/types";
import {
  liquidacionCreateSchema,
  liquidacionPagoSchema,
} from "@/lib/validations/liquidacion";
import { fieldErrors, requireRole } from "./_helpers";
import { formatARS } from "@/lib/utils";
import { calcularLiquidacion, resolverPago } from "@/lib/liquidacion-formula";
import {
  diasTrabajadosEnPeriodo,
  esDePeriodoAnterior,
  pisoDePendientes,
} from "@/lib/liquidacion-periodo";
import { listEmpleados } from "./empleados";
import { listSaldos } from "./cuentas-bancarias";
import {
  deleteMovimientosByRefTx,
  emitMovimientoBancarioTx,
  getCuentaIdForMpTx,
} from "./movimientos-bancarios-helpers";
import { notificarLiquidacionEmpleadoPush } from "@/lib/integraciones/push";
import {
  fechaArDeISO,
  finDeDiaArISO,
  hoyAr,
  inicioDeDiaArISO,
  minutoDelDiaAr,
  sumarDiasYmd,
} from "@/lib/fecha-ar";
// Mismo cálculo que muestra la ficha de la empleada: el total que la encargada
// verifica en pantalla y el que se paga acá tienen que ser el mismo número.
import { horasDeFranjasEnRango } from "@/lib/horas-franjas";

function createId() {
  return crypto.randomUUID();
}

function ymd(value: string | Date): string {
  if (typeof value === "string") return value.slice(0, 10);
  // El día argentino del instante, no el del reloj del server (UTC): una venta
  // de las 21:00 se liquidaba con la fecha del día siguiente.
  return fechaArDeISO(value.toISOString());
}

// Días argentinos, por lo mismo: el rango del período se corría tres horas.
const isoStart = inicioDeDiaArISO;
const isoEnd = finDeDiaArISO;

function mapLiquidacion(
  row: typeof liquidacionesTable.$inferSelect,
): Liquidacion {
  return {
    id: row.id,
    sucursal_id: row.sucursalId,
    empleado_id: row.empleadoId,
    periodo_desde: ymd(row.periodoDesde),
    periodo_hasta: ymd(row.periodoHasta),
    total_servicios: row.totalServicios,
    dias_trabajados: row.diasTrabajados,
    total_comision: row.totalComision,
    horas_trabajadas: row.horasTrabajadas,
    valor_hora: row.valorHora,
    sueldo_horas: row.sueldoHoras,
    sueldo_basico: row.sueldoBasico,
    viatico_por_dia: row.viaticoPorDia,
    dias_viatico: row.diasViatico,
    total_viatico: row.totalViatico,
    total_anticipos: row.totalAnticipos,
    total_descuentos: row.totalDescuentos,
    total_horas_extra: row.totalHorasExtra,
    total_pagar: row.totalPagar,
    total_pagado: row.totalPagado ?? undefined,
    arrastre: row.arrastre,
    estado: row.estado as LiquidacionEstado,
    mp_id: row.mpId ?? undefined,
    fecha_pago: row.fechaPago?.toISOString() ?? undefined,
    observacion: row.observacion ?? undefined,
    egreso_id: row.egresoId ?? undefined,
    usuario_id: row.usuarioId,
    creado_en: row.creadoEn.toISOString(),
  };
}

function mapLinea(
  row: typeof liquidacionLineasTable.$inferSelect,
): LiquidacionLinea {
  return {
    id: row.id,
    liquidacion_id: row.liquidacionId,
    ingreso_linea_id: row.ingresoLineaId ?? undefined,
    ingreso_id: row.ingresoId ?? undefined,
    fecha: ymd(row.fecha),
    servicio_nombre: row.servicioNombre,
    precio: row.precio,
    comision_pct: row.comisionPct,
    comision_monto: row.comisionMonto,
  };
}

export interface LiquidacionPreviewLinea {
  ingreso_linea_id: string;
  ingreso_id: string;
  fecha: string;
  servicio_nombre: string;
  precio: number;
  comision_pct: number;
  comision_monto: number;
  /**
   * Es de antes del período y no se había liquidado: se cargó tarde, o quedó
   * afuera de la liquidación de su semana. Entra igual; se marca para que no
   * parezca un error.
   */
  anterior: boolean;
}

export interface LiquidacionPreviewAnticipo {
  id: string;
  fecha: string;
  monto: number;
  observacion?: string;
  /** Se tendría que haber descontado en un período anterior. */
  anterior: boolean;
}

export interface LiquidacionPreviewDescuento {
  id: string;
  fecha: string;
  monto: number;
  /** Por qué se le descuenta. Lo que hace que el número se entienda. */
  concepto: string;
  observacion?: string;
  /** Se tendría que haber descontado en un período anterior. */
  anterior: boolean;
}

export interface LiquidacionPreviewHorasExtra {
  id: string;
  fecha: string;
  horas: number;
  valor_hora: number;
  monto: number;
  motivo: string;
  /** Es de un día de antes del período. */
  anterior: boolean;
}

export interface LiquidacionPreviewViatico {
  id: string;
  fecha: string;
  monto: number;
  pagado: boolean;
  observacion?: string;
  /** Es de un día de antes del período. */
  anterior: boolean;
}

export interface LiquidacionPreview {
  empleado_id: string;
  sucursal_id: string;
  periodo_desde: string;
  periodo_hasta: string;
  lineas: LiquidacionPreviewLinea[];
  total_comision: number;
  total_servicios: number;
  dias_trabajados: number;
  valor_hora: number;
  /** Define como se paga: la mayor, horas + comision, o todo sumado. */
  tipo_comision: TipoComision;
  horas_sugeridas: number;
  sueldo_basico_sugerido: number;
  viaticos: LiquidacionPreviewViatico[];
  /** Todo lo que cobró de viático en el período. Es lo que se muestra. */
  total_viatico: number;
  /** Sólo lo que todavía NO se le dio: lo único que se suma al total a pagar. */
  viatico_a_pagar: number;
  anticipos: LiquidacionPreviewAnticipo[];
  total_anticipos: number;
  /** Cursos, productos: se restan igual, pero nunca salieron de la caja. */
  descuentos: LiquidacionPreviewDescuento[];
  total_descuentos: number;
  /** Las anotadas por día que todavía no se pagaron. Se suman. */
  horas_extra: LiquidacionPreviewHorasExtra[];
  total_horas_extra: number;
  /**
   * Lo que quedó a favor de liquidaciones anteriores y se suma a esta.
   *
   * Pagan redondeado —"cuando me dice $237.340 yo pago $237.000"— y esa
   * diferencia queda para la semana siguiente. Cero es el caso normal.
   */
  arrastre: number;
}

/**
 * El `desde` de la primera liquidación de la empleada en la sucursal, como
 * piso de lo que se busca sin liquidar (ver liquidacion-periodo).
 */
async function getPisoPendientes(
  args: { empleadoId: string; sucursalId: string; desde: string },
  db: DbOrTx = getDb(),
): Promise<string> {
  const [row] = await db
    .select({ primera: sql<unknown>`min(${liquidacionesTable.periodoDesde})` })
    .from(liquidacionesTable)
    .where(
      and(
        eq(liquidacionesTable.empleadoId, args.empleadoId),
        eq(liquidacionesTable.sucursalId, args.sucursalId),
      ),
    );
  return pisoDePendientes(row?.primera ? aYmd(row.primera) : null, args.desde);
}

/**
 * Las líneas sin liquidar hasta `hasta`, aunque sean de antes de `desde`.
 *
 * Antes se miraba sólo [desde, hasta], y una venta cargada después de liquidar
 * su semana no entraba nunca: su período ya estaba tomado y el siguiente no la
 * miraba. Lo que evita pagarla dos veces es que la línea queda enganchada a su
 * liquidación (liquidacion_lineas.ingreso_linea_id es único), no la fecha.
 */
async function fetchLineasPendientes(args: {
  sucursalId: string;
  empleadoId: string;
  /** Donde arranca el período: lo de antes se marca como anterior. */
  desde: string;
  /** Desde donde se busca. Ver getPisoPendientes. */
  piso: string;
  hasta: string;
}): Promise<LiquidacionPreviewLinea[]> {
  const db = getDb();

  const rows = await db
    .select({
      lineaId: ingresoLineasTable.id,
      ingresoId: ingresoLineasTable.ingresoId,
      fecha: ingresosTable.fecha,
      servicioNombre: serviciosTable.nombre,
      insumoNombre: insumosTable.nombre,
      precio: ingresoLineasTable.precioEfectivo,
      pct: ingresoLineasTable.comisionPct,
      monto: ingresoLineasTable.comisionMonto,
    })
    .from(ingresoLineasTable)
    .innerJoin(ingresosTable, eq(ingresoLineasTable.ingresoId, ingresosTable.id))
    // leftJoin y no innerJoin: una línea de venta de producto no tiene
    // servicio_id, y con el innerJoin quedaba afuera de la liquidación — la
    // comisión se registraba en la venta y no se le pagaba nunca.
    .leftJoin(serviciosTable, eq(ingresoLineasTable.servicioId, serviciosTable.id))
    .leftJoin(insumosTable, eq(ingresoLineasTable.insumoId, insumosTable.id))
    .leftJoin(
      liquidacionLineasTable,
      eq(liquidacionLineasTable.ingresoLineaId, ingresoLineasTable.id),
    )
    .where(
      and(
        eq(ingresoLineasTable.empleadoId, args.empleadoId),
        eq(ingresosTable.sucursalId, args.sucursalId),
        eq(ingresosTable.anulado, false),
        gte(ingresosTable.fecha, new Date(isoStart(args.piso))),
        lte(ingresosTable.fecha, new Date(isoEnd(args.hasta))),
        isNull(liquidacionLineasTable.id),
      ),
    );

  return rows
    .map((r) => {
      const fecha = ymd(r.fecha);
      return {
        ingreso_linea_id: r.lineaId,
        ingreso_id: r.ingresoId,
        fecha,
        servicio_nombre: r.servicioNombre ?? r.insumoNombre ?? "—",
        precio: r.precio,
        comision_pct: r.pct,
        comision_monto: r.monto,
        anterior: esDePeriodoAnterior(fecha, args.desde),
      };
    })
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/**
 * Viáticos cargados día por día que todavía no entraron en una liquidación,
 * hasta `hasta` y desde el piso: igual que las líneas, uno cargado tarde para
 * un día ya liquidado tiene que entrar en la siguiente.
 */
async function fetchViaticosPendientes(args: {
  empleadoId: string;
  sucursalId: string;
  desde: string;
  piso: string;
  hasta: string;
}) {
  const rows = await getDb()
    .select()
    .from(viaticosTable)
    .where(
      and(
        eq(viaticosTable.empleadoId, args.empleadoId),
        eq(viaticosTable.sucursalId, args.sucursalId),
        gte(viaticosTable.fecha, args.piso),
        lte(viaticosTable.fecha, args.hasta),
        isNull(viaticosTable.liquidacionId),
      ),
    );
  return rows.map((v) => ({
    ...v,
    anterior: esDePeriodoAnterior(v.fecha, args.desde),
  }));
}

/**
 * Horas extra anotadas que todavía no entraron en una liquidación, hasta
 * `hasta`.
 *
 * Sin piso, a diferencia de lo demás: el piso existe para no arrastrar ventas
 * de antes de que el sistema liquidara, y esto lo cargó alguien a propósito
 * para que se pague. Con piso, unas horas de antes de su primera liquidación
 * quedarían "pendientes" para siempre.
 */
async function fetchHorasExtraPendientes(args: {
  empleadoId: string;
  sucursalId: string;
  desde: string;
  hasta: string;
}): Promise<LiquidacionPreviewHorasExtra[]> {
  const rows = await getDb()
    .select()
    .from(horasExtraTable)
    .where(
      and(
        eq(horasExtraTable.empleadoId, args.empleadoId),
        eq(horasExtraTable.sucursalId, args.sucursalId),
        lte(horasExtraTable.fecha, args.hasta),
        isNull(horasExtraTable.liquidacionId),
      ),
    )
    .orderBy(asc(horasExtraTable.fecha));
  return rows.map((h) => ({
    ...mapHorasExtra(h),
    anterior: esDePeriodoAnterior(h.fecha, args.desde),
  }));
}

function mapHorasExtra(h: typeof horasExtraTable.$inferSelect) {
  return {
    id: h.id,
    fecha: h.fecha,
    horas: h.horas,
    valor_hora: h.valorHora,
    monto: h.horas * h.valorHora,
    motivo: h.motivo,
  };
}

/** "09:30" → 570. */
/** Cuenta los días del rango [desde, hasta] cuyo día de semana está en `dias`. */
function contarDiasLaborables(
  desde: string,
  hasta: string,
  dias: number[],
): number {
  if (dias.length === 0) return 0;
  const set = new Set(dias);
  let count = 0;
  const cur = new Date(`${desde}T12:00:00`);
  const fin = new Date(`${hasta}T12:00:00`);
  while (cur <= fin) {
    if (set.has(cur.getDay())) count += 1;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

/** Valor hora + jornada del empleado + anticipos pendientes de descontar en el período. */
async function fetchValorHoraYAnticipos(args: {
  empleadoId: string;
  sucursalId: string;
  desde: string;
  /** Desde donde se buscan anticipos y descuentos sin liquidar. */
  piso: string;
  hasta: string;
  /**
   * Si `hasta` es hoy, contar de hoy sólo las horas que ya pasaron. Es para la
   * proyección, que muestra lo acumulado; la liquidación paga el día entero.
   */
  hastaAhora?: boolean;
}): Promise<{
  valorHora: number;
  tipoComision: TipoComision;
  sueldoBasicoSugerido: number;
  horasSugeridas: number;
  viaticoPorDia: number;
  anticipos: LiquidacionPreviewAnticipo[];
  descuentos: LiquidacionPreviewDescuento[];
}> {
  const db = getDb();

  const [empleado] = await db
    .select({
      valorHora: empleadosTable.valorHora,
      tipoComision: empleadosTable.tipoComision,
      sueldoBasicoSemanal: empleadosTable.sueldoBasicoSemanal,
      viaticoPorDia: empleadosTable.viaticoPorDia,
      horasPorSemana: empleadosTable.horasPorSemana,
      diasTrabajo: empleadosTable.diasTrabajo,
    })
    .from(empleadosTable)
    .where(eq(empleadosTable.id, args.empleadoId))
    .limit(1);

  const anticipoRows = await db
    .select()
    .from(anticiposTable)
    .where(
      and(
        eq(anticiposTable.empleadoId, args.empleadoId),
        eq(anticiposTable.sucursalId, args.sucursalId),
        isNull(anticiposTable.liquidacionId),
        // Por el dia en que se DESCUENTA, no por el de la entrega.
        //
        // "Carolina pide $250.000... despues pide que sea recien el 24/10. La
        // plata sale pero se les descuenta mas adelante. SON TODO EL TIEMPO."
        // La columna fecha_descuento ya existia y la pantalla le prometia a la
        // encargada "se descuenta el 24/10", pero ACA se filtraba por la fecha
        // de entrega, asi que el anticipo caia igual en la liquidacion de esta
        // semana y le descontaba del sueldo plata que no correspondia todavia.
        //
        // Desde el piso y no desde el `desde`: uno cargado tarde, con el dia de
        // descuento en una semana ya liquidada, no se descontaba nunca.
        sql`coalesce(${anticiposTable.fechaDescuento}::text,
              to_char(${anticiposTable.fecha} at time zone 'America/Argentina/Buenos_Aires','YYYY-MM-DD'))
            between ${args.piso} and ${args.hasta}`,
      ),
    )
    .orderBy(asc(anticiposTable.fecha));

  // Descuentos: lo que se le cobra sin que haya salido plata de la caja (un
  // curso, un producto). Van aparte de los anticipos y no sumados, porque el
  // anticipo ya salió del cajón y esto no. Mismo criterio de fecha: manda el
  // día en que se descuenta, no el día en que se cargó el cargo.
  const descuentoRows = await db
    .select()
    .from(descuentosTable)
    .where(
      and(
        eq(descuentosTable.empleadoId, args.empleadoId),
        eq(descuentosTable.sucursalId, args.sucursalId),
        isNull(descuentosTable.liquidacionId),
        sql`coalesce(${descuentosTable.fechaDescuento}::text,
              to_char(${descuentosTable.fecha} at time zone 'America/Argentina/Buenos_Aires','YYYY-MM-DD'))
            between ${args.piso} and ${args.hasta}`,
      ),
    )
    .orderBy(asc(descuentosTable.fecha));

  // Las horas salen del horario semanal cargado en Disponibilidad pública, que
  // es el mismo que usa la reserva online. Es lo que pidió el salón: un solo
  // lugar donde se declara la semana de cada persona.
  //
  // FALLBACK A LA FICHA, y no es cosmético: sin franjas cargadas la reserva
  // entiende "disponible todo el día", así que interpretar la ausencia como
  // "cero horas a pagar" convertiría un dato que hoy significa lo contrario en
  // un sueldo en cero. Mientras no haya franjas cargadas se usa la jornada
  // semanal de la ficha, prorrateada al período.
  const franjas = await db
    .select()
    .from(profesionalesHorariosTable)
    .where(
      and(
        eq(profesionalesHorariosTable.empleadoId, args.empleadoId),
        eq(profesionalesHorariosTable.sucursalId, args.sucursalId),
      ),
    );

  // La jornada de la ficha está en horas por SEMANA, que es como la lleva el
  // salón. Para un período cualquiera hay que prorratearla: los días laborables
  // que caen en el rango, sobre los que trabaja por semana. Así un período de
  // diez días no paga lo mismo que uno de un mes, y una semana justa da la
  // jornada exacta sin arrastrar el redondeo de dividirla en un valor diario.
  const diasPorSemana = empleado?.diasTrabajo?.length ?? 0;
  const diasEnRango = contarDiasLaborables(
    args.desde,
    args.hasta,
    empleado?.diasTrabajo ?? [],
  );
  /**
   * Las franjas mandan, y la ficha en cero NO significa "no cobra por hora".
   *
   * Intenté lo contrario y rompí cinco sueldos: Celeste, Fatyma, Priscila,
   * Valentina y Zoe tienen 0 en la ficha justamente porque su semana está
   * declarada en Disponibilidad pública, que es el único lugar donde el salón
   * la carga. Zoe cobra el asegurado y su liquidación pasó de $160.000 a
   * $18.000 —sólo la comisión— hasta que Elu lo vio.
   *
   * Si a alguien no hay que pagarle horas, eso se arregla en su configuración
   * —su tipo de comisión, o no tener franjas si no atiende clientas—, no
   * anulando la única fuente que tiene el sistema para saber su jornada.
   */
  /**
   * EXCEPCIÓN PARA EL ARREGLO MIXTO: ahí mandan las horas de la ficha.
   *
   * Para una profesional, sus franjas son su jornada y pagarlas está bien.
   * Para alguien mixto NO son lo mismo: la agenda declara cuándo se le pueden
   * reservar turnos —toda su jornada como profesional— y las horas que se le
   * pagan son sólo su turno de encargada. Usar las franjas le pagaba el
   * tiempo dos veces: como hora de encargada y como comisión de lo que
   * atendió en esa misma hora.
   *
   * Valentina tenía 41,5 h semanales de agenda y es encargada 8,5: "estaba
   * viendo lo de Valentina y no da". Su arreglo, dicho por el salón, es
   * "8,5 hs encargada x $5.000, profesional fijo $50.000 más comisión, y
   * también el 10% de venta de productos. Esto suma".
   */
  const horasDeFicha =
    diasPorSemana > 0
      ? (diasEnRango / diasPorSemana) * (empleado?.horasPorSemana ?? 0)
      : 0;
  const esMixto = (empleado?.tipoComision ?? "porcentaje") === "mixto";
  const horasSugeridas = esMixto
    ? horasDeFicha
    : franjas.length > 0
      ? horasDeFranjasEnRango(
          args.desde,
          args.hasta,
          franjas,
          args.hastaAhora && args.hasta === hoyAr() ? minutoDelDiaAr() : undefined,
        )
      : horasDeFicha;

  // El basico es semanal y el periodo se cuenta en SEMANAS, no en dias.
  //
  // Dividir por 7 estaba mal: el salon liquida semanal pero la semana no dura
  // lo mismo en las dos sucursales. Centro va de sabado a viernes (7 dias) y
  // Yerba Buena de lunes a sabado (6, porque el domingo esta cerrado). Con la
  // division por dias, una semana entera en YB pagaba 6/7 del basico: $42.857
  // en vez de $50.000, y todas las semanas.
  //
  // Se redondea a la semana mas cercana, con minimo de una: un periodo de 6 o
  // de 7 dias es una semana, uno de 14 son dos. Queda editable igual, que es
  // donde se resuelve cualquier caso raro.
  const diasDelPeriodo =
    Math.round(
      (new Date(`${args.hasta}T12:00:00Z`).getTime() -
        new Date(`${args.desde}T12:00:00Z`).getTime()) /
        86400000,
    ) + 1;
  const semanas = Math.max(1, Math.round(diasDelPeriodo / 7));
  const sueldoBasicoSugerido = (empleado?.sueldoBasicoSemanal ?? 0) * semanas;

  return {
    valorHora: empleado?.valorHora ?? 0,
    tipoComision: (empleado?.tipoComision ?? "porcentaje") as TipoComision,
    sueldoBasicoSugerido,
    horasSugeridas,
    viaticoPorDia: empleado?.viaticoPorDia ?? 0,
    // "Anterior" por el día en que se descuenta, que es por el que se filtra.
    anticipos: anticipoRows.map((a) => ({
      id: a.id,
      fecha: ymd(a.fecha),
      monto: a.monto,
      observacion: a.observacion ?? undefined,
      anterior: esDePeriodoAnterior(a.fechaDescuento ?? ymd(a.fecha), args.desde),
    })),
    descuentos: descuentoRows.map((d) => ({
      id: d.id,
      fecha: ymd(d.fecha),
      monto: d.monto,
      concepto: d.concepto,
      observacion: d.observacion ?? undefined,
      anterior: esDePeriodoAnterior(d.fechaDescuento ?? ymd(d.fecha), args.desde),
    })),
  };
}

async function empleadoPerteneceASucursal(
  empleadoId: string,
  sucursalId: string,
): Promise<boolean> {
  const db = getDb();
  const [empleado] = await db
    .select({ sucursalId: empleadosTable.sucursalPrincipalId })
    .from(empleadosTable)
    .where(eq(empleadosTable.id, empleadoId))
    .limit(1);

  return empleado?.sucursalId === sucursalId;
}

/**
 * Busca una liquidación ya existente del mismo empleado+sucursal cuyo período se
 * superponga con [desde, hasta]. Dos rangos se solapan si: existente.desde <=
 * nuevo.hasta && existente.hasta >= nuevo.desde. Las liquidaciones anuladas se
 * borran de la tabla, así que cualquier fila encontrada está vigente.
 */
async function buscarLiquidacionSolapada(
  args: { empleadoId: string; sucursalId: string; desde: string; hasta: string },
  db: DbOrTx = getDb(),
): Promise<{ desde: string; hasta: string } | null> {
  const [row] = await db
    .select({
      desde: liquidacionesTable.periodoDesde,
      hasta: liquidacionesTable.periodoHasta,
    })
    .from(liquidacionesTable)
    .where(
      and(
        eq(liquidacionesTable.empleadoId, args.empleadoId),
        eq(liquidacionesTable.sucursalId, args.sucursalId),
        lte(liquidacionesTable.periodoDesde, args.hasta),
        gte(liquidacionesTable.periodoHasta, args.desde),
      ),
    )
    .limit(1);

  return row ? { desde: ymd(row.desde), hasta: ymd(row.hasta) } : null;
}

function errorSolapada(solapada: { desde: string; hasta: string }) {
  const f = (s: string) => s.split("-").reverse().join("/");
  return {
    ok: false as const,
    errors: {
      _: [
        `Ya existe una liquidación de este empleado que cubre esas fechas ` +
          `(${f(solapada.desde)} a ${f(solapada.hasta)}). Anulala o ajustá el período.`,
      ],
    },
  };
}

export async function previewLiquidacion(input: {
  sucursalId: string;
  empleadoId: string;
  periodoDesde: string;
  periodoHasta: string;
}): Promise<
  | { ok: true; preview: LiquidacionPreview }
  | { ok: false; errors: Record<string, string[]> }
> {
  await requireRole(["admin", "encargada"]);
  requireSupabaseRuntime("Las liquidaciones requieren Supabase configurado.");

  const parsed = liquidacionCreateSchema.safeParse({
    sucursal_id: input.sucursalId,
    empleado_id: input.empleadoId,
    periodo_desde: input.periodoDesde,
    periodo_hasta: input.periodoHasta,
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };

  const user = await requireUser();
  const scope = buildAccessScope(user);
  if (!isSucursalAllowed(scope, parsed.data.sucursal_id)) {
    return { ok: false, errors: { sucursal_id: ["Sin acceso a esa sucursal"] } };
  }
  if (
    !(await empleadoPerteneceASucursal(
      parsed.data.empleado_id,
      parsed.data.sucursal_id,
    ))
  ) {
    return {
      ok: false,
      errors: {
        empleado_id: ["La empleada no pertenece a la sucursal seleccionada"],
      },
    };
  }

  const solapada = await buscarLiquidacionSolapada({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
    hasta: parsed.data.periodo_hasta,
  });
  if (solapada) return errorSolapada(solapada);

  const piso = await getPisoPendientes({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
  });

  const lineas = await fetchLineasPendientes({
    sucursalId: parsed.data.sucursal_id,
    empleadoId: parsed.data.empleado_id,
    desde: parsed.data.periodo_desde,
    piso,
    hasta: parsed.data.periodo_hasta,
  });

  const totalComision = lineas.reduce((s, l) => s + l.comision_monto, 0);

  const {
    valorHora,
    tipoComision,
    horasSugeridas,
    sueldoBasicoSugerido,
    anticipos,
    descuentos,
  } = await fetchValorHoraYAnticipos({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
    piso,
    hasta: parsed.data.periodo_hasta,
  });
  const totalAnticipos = anticipos.reduce((s, a) => s + a.monto, 0);
  const totalDescuentos = descuentos.reduce((s, d) => s + d.monto, 0);

  const arrastre = await getArrastrePendiente({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
  });

  // Viáticos cargados día por día. Ya no se estima como "días × monto fijo": ese
  // camino adivinaba la asistencia contando ventas y no dejaba que el monto
  // variara de un día a otro.
  const viaticosPeriodo = await fetchViaticosPendientes({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
    piso,
    hasta: parsed.data.periodo_hasta,
  });

  const horasExtra = await fetchHorasExtraPendientes({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
    hasta: parsed.data.periodo_hasta,
  });

  return {
    ok: true,
    preview: {
      empleado_id: parsed.data.empleado_id,
      sucursal_id: parsed.data.sucursal_id,
      periodo_desde: parsed.data.periodo_desde,
      periodo_hasta: parsed.data.periodo_hasta,
      lineas,
      total_comision: totalComision,
      total_servicios: lineas.length,
      dias_trabajados: diasTrabajadosEnPeriodo(
        lineas.map((l) => l.fecha),
        parsed.data.periodo_desde,
        parsed.data.periodo_hasta,
      ),
      valor_hora: valorHora,
      tipo_comision: tipoComision,
      horas_sugeridas: horasSugeridas,
      sueldo_basico_sugerido: sueldoBasicoSugerido,
      viaticos: viaticosPeriodo.map((v) => ({
        id: v.id,
        fecha: v.fecha,
        monto: v.monto,
        pagado: v.pagado,
        observacion: v.observacion ?? undefined,
        anterior: v.anterior,
      })),
      total_viatico: viaticosPeriodo.reduce((acc, v) => acc + v.monto, 0),
      viatico_a_pagar: viaticosPeriodo
        .filter((v) => !v.pagado)
        .reduce((acc, v) => acc + v.monto, 0),
      anticipos,
      total_anticipos: totalAnticipos,
      descuentos,
      total_descuentos: totalDescuentos,
      horas_extra: horasExtra,
      total_horas_extra: horasExtra.reduce((s, h) => s + h.monto, 0),
      arrastre,
    },
  };
}

export type CreateLiquidacionResult =
  | { ok: true; liquidacionId: string }
  | { ok: false; errors: Record<string, string[]> };

export async function createLiquidacion(
  formData: FormData,
): Promise<CreateLiquidacionResult> {
  const user = await requireRole(["admin", "encargada"]);
  requireSupabaseRuntime("Las liquidaciones requieren Supabase configurado.");

  const parsed = liquidacionCreateSchema.safeParse({
    sucursal_id: formData.get("sucursal_id"),
    empleado_id: formData.get("empleado_id"),
    periodo_desde: formData.get("periodo_desde"),
    periodo_hasta: formData.get("periodo_hasta"),
    horas_trabajadas: formData.get("horas_trabajadas"),
    sueldo_basico: formData.get("sueldo_basico"),
    dias_viatico: formData.get("dias_viatico"),
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };

  const scope = buildAccessScope(user);
  if (!isSucursalAllowed(scope, parsed.data.sucursal_id)) {
    return { ok: false, errors: { sucursal_id: ["Sin acceso a esa sucursal"] } };
  }
  if (
    !(await empleadoPerteneceASucursal(
      parsed.data.empleado_id,
      parsed.data.sucursal_id,
    ))
  ) {
    return {
      ok: false,
      errors: {
        empleado_id: ["La empleada no pertenece a la sucursal seleccionada"],
      },
    };
  }

  const horasTrabajadas = parsed.data.horas_trabajadas;
  const diasViatico = parsed.data.dias_viatico;

  const piso = await getPisoPendientes({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
  });

  const lineas = await fetchLineasPendientes({
    sucursalId: parsed.data.sucursal_id,
    empleadoId: parsed.data.empleado_id,
    desde: parsed.data.periodo_desde,
    piso,
    hasta: parsed.data.periodo_hasta,
  });

  const horasExtra = await fetchHorasExtraPendientes({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
    hasta: parsed.data.periodo_hasta,
  });

  if (
    lineas.length === 0 &&
    horasTrabajadas <= 0 &&
    diasViatico <= 0 &&
    horasExtra.length === 0
  ) {
    // Salvo que haya quedado algo pendiente de antes: una semana sin trabajo
    // pero con plata a favor igual se liquida, es lo único que hay para
    // pagarle; y si ella quedó debiendo, también hay que poder dejarlo
    // asentado. (El número que vale es el que se vuelve a leer dentro de la
    // transacción; este es sólo para no cortarle el paso acá.)
    const aFavor = await getArrastrePendiente({
      empleadoId: parsed.data.empleado_id,
      sucursalId: parsed.data.sucursal_id,
    });
    if (Math.abs(aFavor) < 0.01) {
      return {
        ok: false,
        errors: {
          _: ["No hay servicios, horas ni viatico para liquidar en ese período"],
        },
      };
    }
  }

  const { valorHora, tipoComision, viaticoPorDia, anticipos, descuentos } =
    await fetchValorHoraYAnticipos({
      empleadoId: parsed.data.empleado_id,
      sucursalId: parsed.data.sucursal_id,
      desde: parsed.data.periodo_desde,
      piso,
      hasta: parsed.data.periodo_hasta,
    });

  const diasTrabajados = diasTrabajadosEnPeriodo(
    lineas.map((l) => l.fecha),
    parsed.data.periodo_desde,
    parsed.data.periodo_hasta,
  );
  const totalComision = lineas.reduce((s, l) => s + l.comision_monto, 0);
  const sueldoHoras = horasTrabajadas * valorHora;
  const sueldoBasico = parsed.data.sueldo_basico;

  // Viáticos del período: los que se cargaron día por día, no un fijo por una
  // cantidad de días adivinada. Se toman sólo los que no entraron todavía en
  // otra liquidación.
  const viaticosPeriodo = await fetchViaticosPendientes({
    empleadoId: parsed.data.empleado_id,
    sucursalId: parsed.data.sucursal_id,
    desde: parsed.data.periodo_desde,
    piso,
    hasta: parsed.data.periodo_hasta,
  });

  // El total de viáticos entra en lo que la empleada COBRÓ en el período: es
  // parte de su ingreso y por eso se muestra.
  const totalViatico = viaticosPeriodo.reduce((s, v) => s + v.monto, 0);
  // Pero sólo se PAGA acá lo que todavía no se le dio. Los que se entregaron en
  // el momento ya salieron de la caja como egreso; sumarlos otra vez sería
  // pagarle dos veces el mismo almuerzo.
  const viaticoAPagar = viaticosPeriodo
    .filter((v) => !v.pagado)
    .reduce((s, v) => s + v.monto, 0);

  const totalAnticipos = anticipos.reduce((s, a) => s + a.monto, 0);
  const totalDescuentos = descuentos.reduce((s, d) => s + d.monto, 0);
  const totalHorasExtra = horasExtra.reduce((s, h) => s + h.monto, 0);
  const liquidacionId = createId();

  let solapadaError: ReturnType<typeof errorSolapada> | null = null;
  const db = getDb();
  await db.transaction(async (tx) => {
    // Check de solapamiento dentro de la transacción para evitar race condition.
    const solapada = await buscarLiquidacionSolapada(
      {
        empleadoId: parsed.data.empleado_id,
        sucursalId: parsed.data.sucursal_id,
        desde: parsed.data.periodo_desde,
        hasta: parsed.data.periodo_hasta,
      },
      tx,
    );
    if (solapada) {
      solapadaError = errorSolapada(solapada);
      throw new Error("SOLAP");
    }

    // Lo que quedó debiéndosele de semanas anteriores por pagar redondeado.
    // Se lee ACÁ adentro y no antes a propósito: entre la lectura y el insert
    // se puede estar creando otra liquidación de la misma empleada, y las dos
    // se llevarían la misma diferencia.
    const arrastre = await getArrastrePendiente(
      {
        empleadoId: parsed.data.empleado_id,
        sucursalId: parsed.data.sucursal_id,
      },
      tx,
    );

    // Tres arreglos distintos, tres cuentas distintas: ver liquidacion-formula.
    // Antes esto sumaba los tres conceptos para todo el mundo, asi que a una
    // profesional le pagaba la comision Y el asegurado en vez de la mayor.
    const { total: totalPagar } = calcularLiquidacion({
      tipoComision,
      totalComision,
      sueldoHoras,
      sueldoBasico,
      viaticoAPagar,
      totalHorasExtra,
      totalAnticipos,
      totalDescuentos,
      arrastre,
    });

    await tx.insert(liquidacionesTable).values({
      id: liquidacionId,
      sucursalId: parsed.data.sucursal_id,
      empleadoId: parsed.data.empleado_id,
      periodoDesde: parsed.data.periodo_desde,
      periodoHasta: parsed.data.periodo_hasta,
      totalServicios: lineas.length,
      diasTrabajados,
      totalComision,
      horasTrabajadas,
      valorHora,
      sueldoHoras,
      sueldoBasico,
      viaticoPorDia,
      diasViatico,
      totalViatico,
      totalAnticipos,
      totalDescuentos,
      totalHorasExtra,
      arrastre,
      totalPagar,
      estado: "pendiente",
      usuarioId: user.id,
    });

    // Marcar los anticipos del período como descontados en esta liquidación.
    if (anticipos.length > 0) {
      await tx
        .update(anticiposTable)
        .set({ liquidacionId })
        .where(
          inArray(
            anticiposTable.id,
            anticipos.map((a) => a.id),
          ),
        );
    }

    // Los descuentos igual: sin esto el mismo curso se cobraría todas las
    // semanas.
    if (descuentos.length > 0) {
      await tx
        .update(descuentosTable)
        .set({ liquidacionId })
        .where(
          inArray(
            descuentosTable.id,
            descuentos.map((d) => d.id),
          ),
        );
    }

    // Las horas extra también: es lo que impide pagarlas dos veces.
    if (horasExtra.length > 0) {
      const marcadas = await tx
        .update(horasExtraTable)
        .set({ liquidacionId })
        .where(
          and(
            inArray(
              horasExtraTable.id,
              horasExtra.map((h) => h.id),
            ),
            isNull(horasExtraTable.liquidacionId),
          ),
        )
        .returning({ id: horasExtraTable.id });
      // Alguien borró una mientras se guardaba: el total ya la incluye.
      if (marcadas.length !== horasExtra.length) {
        solapadaError = {
          ok: false,
          errors: {
            _: [
              "Las horas extra cambiaron mientras se guardaba. Volvé a calcular la liquidación.",
            ],
          },
        };
        throw new Error("SOLAP");
      }
    }

    // Y los viáticos, por lo mismo: es lo que impide que el mismo almuerzo entre
    // en dos liquidaciones.
    if (viaticosPeriodo.length > 0) {
      await tx
        .update(viaticosTable)
        .set({ liquidacionId })
        .where(
          inArray(
            viaticosTable.id,
            viaticosPeriodo.map((v) => v.id),
          ),
        );
    }

    const rows = lineas.map((l) => ({
      id: createId(),
      liquidacionId,
      ingresoLineaId: l.ingreso_linea_id,
      ingresoId: l.ingreso_id,
      fecha: l.fecha,
      servicioNombre: l.servicio_nombre,
      precio: l.precio,
      comisionPct: l.comision_pct,
      comisionMonto: l.comision_monto,
    }));

    // Insertar en chunks por si hay muchas
    const CHUNK = 200;
    for (let i = 0; i < rows.length; i += CHUNK) {
      await tx.insert(liquidacionLineasTable).values(rows.slice(i, i + CHUNK));
    }
  }).catch((err) => {
    if (!(err instanceof Error && err.message === "SOLAP")) throw err;
  });

  if (solapadaError) return solapadaError;

  await notificarLiquidacionEmpleadoPush({ liquidacionId }).catch(() => {});
  revalidatePath("/liquidaciones");
  return { ok: true, liquidacionId };
}

export interface LiquidacionConDetalle {
  liquidacion: Liquidacion;
  empleado: Empleado;
  sucursal: Sucursal;
  medioPago: MedioPago | null;
  cerrado_por_nombre: string;
  lineas: LiquidacionLinea[];
  /** Los anticipos que se descontaron en esta liquidación. */
  anticipos: Omit<LiquidacionPreviewAnticipo, "anterior">[];
  /** Los descuentos que se aplicaron en esta liquidación. */
  descuentos: Omit<LiquidacionPreviewDescuento, "anterior">[];
  /** Las horas extra que se pagaron en esta liquidación. */
  horas_extra: Omit<LiquidacionPreviewHorasExtra, "anterior">[];
}

export interface LiquidacionListItem {
  liquidacion: Liquidacion;
  empleado_nombre: string;
  sucursal_nombre: string;
}

export async function listLiquidaciones(opts?: {
  sucursalId?: string;
  empleadoId?: string;
  estado?: LiquidacionEstado;
  limit?: number;
}): Promise<LiquidacionListItem[]> {
  await requireRole(["admin", "encargada"]);
  requireSupabaseRuntime("Las liquidaciones requieren Supabase configurado.");

  const user = await requireUser();
  const scope = buildAccessScope(user);
  if (opts?.sucursalId && !isSucursalAllowed(scope, opts.sucursalId)) return [];

  const db = getDb();
  const filters = [inArray(liquidacionesTable.sucursalId, scope.sucursalIdsPermitidas)];
  if (opts?.sucursalId) {
    filters.push(eq(liquidacionesTable.sucursalId, opts.sucursalId));
  }
  if (opts?.empleadoId) {
    filters.push(eq(liquidacionesTable.empleadoId, opts.empleadoId));
  }
  if (opts?.estado) {
    filters.push(eq(liquidacionesTable.estado, opts.estado));
  }

  const rows = await db
    .select({
      liq: liquidacionesTable,
      empleadoNombre: empleadosTable.nombre,
      sucursalNombre: sucursalesTable.nombre,
    })
    .from(liquidacionesTable)
    .innerJoin(empleadosTable, eq(liquidacionesTable.empleadoId, empleadosTable.id))
    .innerJoin(sucursalesTable, eq(liquidacionesTable.sucursalId, sucursalesTable.id))
    .where(and(...filters))
    .orderBy(desc(liquidacionesTable.creadoEn))
    .limit(opts?.limit ?? 100);

  return rows.map((row) => ({
    liquidacion: mapLiquidacion(row.liq),
    empleado_nombre: row.empleadoNombre,
    sucursal_nombre: row.sucursalNombre,
  }));
}

function mapEmpleadoRow(row: typeof empleadosTable.$inferSelect): Empleado {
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

function mapSucursalRow(row: typeof sucursalesTable.$inferSelect): Sucursal {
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

function mapMpRow(row: typeof mediosPagoTable.$inferSelect): MedioPago {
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

export async function getLiquidacion(
  id: string,
): Promise<LiquidacionConDetalle | null> {
  await requireRole(["admin", "encargada"]);
  requireSupabaseRuntime("Las liquidaciones requieren Supabase configurado.");

  const user = await requireUser();
  const scope = buildAccessScope(user);
  const db = getDb();

  const [row] = await db
    .select({
      liq: liquidacionesTable,
      empleado: empleadosTable,
      sucursal: sucursalesTable,
      usuarioNombre: profilesTable.nombre,
    })
    .from(liquidacionesTable)
    .innerJoin(empleadosTable, eq(liquidacionesTable.empleadoId, empleadosTable.id))
    .innerJoin(sucursalesTable, eq(liquidacionesTable.sucursalId, sucursalesTable.id))
    .leftJoin(profilesTable, eq(liquidacionesTable.usuarioId, profilesTable.userId))
    .where(eq(liquidacionesTable.id, id))
    .limit(1);

  if (!row) return null;
  if (!scope.sucursalIdsPermitidas.includes(row.liq.sucursalId)) return null;

  const lineas = await db
    .select()
    .from(liquidacionLineasTable)
    .where(eq(liquidacionLineasTable.liquidacionId, id))
    .orderBy(asc(liquidacionLineasTable.fecha));

  // Uno por uno y no sólo el total: sin esto, en el detalle de una
  // liquidación pagada no había dónde ver qué anticipo o qué curso se le
  // descontó, ni leer su observación.
  const [anticipoRows, descuentoRows, horasExtraRows] = await Promise.all([
    db
      .select()
      .from(anticiposTable)
      .where(eq(anticiposTable.liquidacionId, id))
      .orderBy(asc(anticiposTable.fecha)),
    db
      .select()
      .from(descuentosTable)
      .where(eq(descuentosTable.liquidacionId, id))
      .orderBy(asc(descuentosTable.fecha)),
    db
      .select()
      .from(horasExtraTable)
      .where(eq(horasExtraTable.liquidacionId, id))
      .orderBy(asc(horasExtraTable.fecha)),
  ]);

  let medioPago: MedioPago | null = null;
  if (row.liq.mpId) {
    const [mp] = await db
      .select()
      .from(mediosPagoTable)
      .where(eq(mediosPagoTable.id, row.liq.mpId))
      .limit(1);
    medioPago = mp ? mapMpRow(mp) : null;
  }

  return {
    liquidacion: mapLiquidacion(row.liq),
    empleado: mapEmpleadoRow(row.empleado),
    sucursal: mapSucursalRow(row.sucursal),
    medioPago,
    cerrado_por_nombre: row.usuarioNombre ?? "Sistema",
    lineas: lineas.map(mapLinea),
    anticipos: anticipoRows.map((a) => ({
      id: a.id,
      fecha: ymd(a.fecha),
      monto: a.monto,
      observacion: a.observacion ?? undefined,
    })),
    descuentos: descuentoRows.map((d) => ({
      id: d.id,
      fecha: ymd(d.fecha),
      monto: d.monto,
      concepto: d.concepto,
      observacion: d.observacion ?? undefined,
    })),
    horas_extra: horasExtraRows.map(mapHorasExtra),
  };
}

export type MarcarPagadaResult =
  | { ok: true }
  | { ok: false; errors: Record<string, string[]> };

export async function marcarLiquidacionPagada(
  id: string,
  formData: FormData,
): Promise<MarcarPagadaResult> {
  const user = await requireRole(["admin", "encargada"]);
  requireSupabaseRuntime("Las liquidaciones requieren Supabase configurado.");

  const parsed = liquidacionPagoSchema.safeParse({
    mp_id: formData.get("mp_id"),
    total_pagado: formData.get("total_pagado"),
    mp2_id: formData.get("mp2_id"),
    fecha: formData.get("fecha"),
    valor2: formData.get("valor2"),
    observacion: formData.get("observacion"),
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };

  const scope = buildAccessScope(user);
  const db = getDb();

  const [existing] = await db
    .select()
    .from(liquidacionesTable)
    .where(eq(liquidacionesTable.id, id))
    .limit(1);

  if (!existing) return { ok: false, errors: { _: ["Liquidación no encontrada"] } };
  if (!scope.sucursalIdsPermitidas.includes(existing.sucursalId)) {
    return { ok: false, errors: { _: ["Sin acceso a esta liquidación"] } };
  }
  if (existing.estado !== "pendiente") {
    return { ok: false, errors: { _: ["La liquidación no está pendiente"] } };
  }
  // Cero es un monto válido (ver resolverPago), pero sólo tiene sentido cuando
  // no hay nada que darle. Con un sueldo a cobrar, un 0 es un campo borrado:
  // marcarla pagada pasaría todo el sueldo a la semana que viene sin que nadie
  // lo haya decidido.
  if (parsed.data.total_pagado === 0 && existing.totalPagar > 0.01) {
    return {
      ok: false,
      errors: {
        total_pagado: [
          "Poné cuánto le das. Si todavía no se le paga, dejá la liquidación pendiente.",
        ],
      },
    };
  }

  const [empleado] = await db
    .select({ nombre: empleadosTable.nombre })
    .from(empleadosTable)
    .where(eq(empleadosTable.id, existing.empleadoId))
    .limit(1);

  const [rubro] = await db
    .select({ id: rubrosGastoTable.id })
    .from(rubrosGastoTable)
    .where(ilike(rubrosGastoTable.rubro, "Sueldos"))
    .limit(1);

  if (!rubro) {
    return {
      ok: false,
      errors: {
        _: [
          'No existe el rubro de gasto "Sueldos". Creálo en Catálogos → Rubros antes de pagar liquidaciones.',
        ],
      },
    };
  }

  // Fecha del pago. Vacía es ahora, que es el caso normal.
  //
  // Hace falta porque el pago se carga después: el salón paga el sábado y el
  // lunes lo registra. Con la fecha de hoy, esa plata sale de la caja de hoy y
  // deja corta la del sábado, que es cuando salió de verdad. Pedido así desde
  // Yerba Buena mientras ponían las comisiones en cero para arrancar limpio.
  //
  // El ymd manda sobre el chequeo de caja cerrada de más abajo, así que un pago
  // retroactivo a un día ya cerrado avisa en vez de ensuciarlo.
  const fechaPedida = (parsed.data.fecha ?? "").trim();
  if (fechaPedida) {
    if (fechaPedida > hoyAr()) {
      return { ok: false, errors: { fecha: ["No se puede pagar a futuro"] } };
    }
    if (fechaPedida < sumarDiasYmd(hoyAr(), -60)) {
      return { ok: false, errors: { fecha: ["Esa fecha es de hace más de 60 días"] } };
    }
  }
  const ahora = fechaPedida
    ? new Date(`${fechaPedida}T12:00:00-03:00`)
    : new Date();
  // Fecha argentina: el cierre de caja se guarda con la fecha local, no UTC.
  const ymdHoy = fechaPedida || hoyAr();
  const egresoId = createId();
  const observacionEgreso =
    `Liquidación ${empleado?.nombre ?? "empleado"} ` +
    `(${existing.periodoDesde} a ${existing.periodoHasta})` +
    (parsed.data.observacion ? ` — ${parsed.data.observacion}` : "");

  try {
    await db.transaction(async (tx) => {
      const [cierreDelDia] = await tx
        .select({ id: cierresCajaTable.id })
        .from(cierresCajaTable)
        .where(
          and(
            eq(cierresCajaTable.sucursalId, existing.sucursalId),
            eq(cierresCajaTable.fecha, ymdHoy),
          ),
        )
        .limit(1);

      if (cierreDelDia) {
        throw new Error(
          `La caja del ${ymdHoy} ya está cerrada para esta sucursal. Reabrí el cierre antes de registrar el pago.`,
        );
      }

      // Monto neto a pagar al empleado: comisiones + sueldo por horas − anticipos
      // (los anticipos ya salieron de caja al registrarse). Solo genera egreso si
      // queda saldo a favor del empleado.
      /**
       * Lo que se entrega, que puede ser distinto del total EN LOS DOS
       * SENTIDOS.
       *
       * Redondean para los dos lados, segun lo que haya en el cajon: "si me
       * dice $153.760 yo pago $154.000. Asi muchas veces. Y tambien a la
       * inversa: si no tengo los $3.000 pago $150.000". Al principio esto
       * aceptaba solo pagar de menos, y el salon se topo con el tope en plena
       * pagada del sabado.
       *
       * De menos: el salon le queda debiendo y se le suma la semana que viene.
       * De mas: la empleada queda debiendo y se le descuenta. Es la misma
       * cuenta con el signo cambiado.
       *
       * Con total negativo no sale nada de la caja y lo que debe queda
       * guardado como pagado en 0, que es lo que lo arrastra a la próxima.
       */
      const {
        montoAPagar,
        totalPagado,
        quedaAFavor,
      } = resolverPago(existing.totalPagar, parsed.data.total_pagado);
      // Que el egreso diga por qué no coincide con la liquidación: si no, el
      // día que alguien revise la caja ve un sueldo que no cierra y no hay
      // dónde leer la explicación.
      const observacionConSaldo =
        Math.abs(quedaAFavor) < 0.01
          ? observacionEgreso
          : quedaAFavor > 0
            ? `${observacionEgreso} — queda a favor ${formatARS(quedaAFavor)}`
            : `${observacionEgreso} — se le adelantaron ${formatARS(-quedaAFavor)}`;
      let egresoIdFinal: string | null = null;

      if (montoAPagar > 0.01) {
        egresoIdFinal = egresoId;

        // Reparto entre los dos medios. El total lo fija la liquidación, así
        // que sólo se pide cuánto va por el segundo y el resto cae en el
        // primero: pedir los dos montos permitiría que sumen otra cosa que el
        // sueldo. Se acota para que una cifra de más no deje el primero en
        // negativo.
        const monto2 = parsed.data.mp2_id
          ? Math.min(Math.max(Number(parsed.data.valor2) || 0, 0), montoAPagar)
          : 0;
        const monto1 = montoAPagar - monto2;

        await tx.insert(egresosTable).values({
          id: egresoId,
          fecha: ahora,
          sucursalId: existing.sucursalId,
          rubroId: rubro.id,
          valor: montoAPagar,
          mpId: parsed.data.mp_id,
          mp2Id: monto2 > 0 ? parsed.data.mp2_id : null,
          valor2: monto2 > 0 ? monto2 : null,
          observacion: observacionConSaldo,
          pagado: true,
          usuarioId: user.id,
        });

        // Un movimiento por medio, igual que un gasto cargado a mano. Si fuera
        // uno solo por el total, el arqueo de efectivo descontaría también la
        // parte que salió del banco.
        const pagos: Array<{ mpId: string; monto: number }> = [
          { mpId: parsed.data.mp_id, monto: monto1 },
        ];
        if (monto2 > 0 && parsed.data.mp2_id) {
          pagos.push({ mpId: parsed.data.mp2_id, monto: monto2 });
        }
        for (const pago of pagos) {
          if (pago.monto <= 0.01) continue;
          const cuentaId = await getCuentaIdForMpTx(tx, pago.mpId);
          if (!cuentaId) continue;
          await emitMovimientoBancarioTx(tx, {
            cuentaId,
            fecha: ahora,
            monto: -Math.abs(pago.monto),
            tipo: "egreso",
            sucursalId: existing.sucursalId,
            refTipo: "egreso",
            refId: egresoId,
            descripcion: observacionConSaldo,
            usuarioId: user.id,
          });
        }
      }

      await tx
        .update(liquidacionesTable)
        .set({
          estado: "pagada",
          mpId: parsed.data.mp_id,
          mp2Id: parsed.data.mp2_id ?? null,
          valor2: parsed.data.mp2_id ? (Number(parsed.data.valor2) || 0) : null,
          // Null cuando se pagó justo: guardar el mismo número dos veces
          // invita a que queden desfasados. Se guarda tanto si se pagó de
          // menos como de más.
          totalPagado,
          fechaPago: ahora,
          observacion: parsed.data.observacion ?? null,
          egresoId: egresoIdFinal,
        })
        .where(eq(liquidacionesTable.id, id));
    });
  } catch (error) {
    return {
      ok: false,
      errors: {
        _: [
          error instanceof Error
            ? error.message
            : "No se pudo registrar el pago",
        ],
      },
    };
  }

  revalidatePath("/liquidaciones");
  revalidatePath(`/liquidaciones/${id}`);
  revalidatePath("/egresos");
  revalidatePath("/caja");
  revalidatePath("/dashboard");
  revalidatePath("/bancos");
  return { ok: true };
}

export async function anularLiquidacion(
  id: string,
): Promise<{ ok: true } | { ok: false; errors: Record<string, string[]> }> {
  const user = await requireRole(["admin"]);
  const scope = buildAccessScope(user);
  const db = getDb();

  const [existing] = await db
    .select()
    .from(liquidacionesTable)
    .where(eq(liquidacionesTable.id, id))
    .limit(1);
  if (!existing) return { ok: false, errors: { _: ["No encontrada"] } };
  if (!scope.sucursalIdsPermitidas.includes(existing.sucursalId)) {
    return { ok: false, errors: { _: ["Sin acceso"] } };
  }

  // Si esta liquidación se pagó redondeada, su diferencia quedó a favor (o en
  // contra) y pudo haberse saldado ya en una posterior. Anular BORRA la fila,
  // así que la diferencia desaparecería pero el arrastre que la cobró seguiría
  // contado: la cuenta quedaría torcida y alguien cobraría de menos sin que
  // nada lo explique. Se corta acá, que es donde se puede decir por qué.
  if (existing.totalPagado != null) {
    const [posterior] = await db
      .select({ id: liquidacionesTable.id })
      .from(liquidacionesTable)
      .where(
        and(
          eq(liquidacionesTable.empleadoId, existing.empleadoId),
          eq(liquidacionesTable.sucursalId, existing.sucursalId),
          gte(liquidacionesTable.periodoDesde, existing.periodoHasta),
          ne(liquidacionesTable.id, id),
          ne(liquidacionesTable.arrastre, 0),
        ),
      )
      .limit(1);
    if (posterior) {
      return {
        ok: false,
        errors: {
          _: [
            "Esta liquidación se pagó redondeada y esa diferencia ya se saldó " +
              "en una liquidación posterior. Anulá primero la posterior.",
          ],
        },
      };
    }
  }

  try {
    await db.transaction(async (tx) => {
      if (existing.egresoId) {
        const [eg] = await tx
          .select({ fecha: egresosTable.fecha })
          .from(egresosTable)
          .where(eq(egresosTable.id, existing.egresoId))
          .limit(1);

        if (eg) {
          // El egreso es un instante guardado: su dia de negocio es el dia AR.
          const ymdEgreso = fechaArDeISO(eg.fecha.toISOString());
          const [cierre] = await tx
            .select({ id: cierresCajaTable.id })
            .from(cierresCajaTable)
            .where(
              and(
                eq(cierresCajaTable.sucursalId, existing.sucursalId),
                eq(cierresCajaTable.fecha, ymdEgreso),
              ),
            )
            .limit(1);
          if (cierre) {
            throw new Error(
              `El pago se registró el ${ymdEgreso} y la caja de ese día ya está cerrada. Reabrí el cierre antes de anular.`,
            );
          }
          await deleteMovimientosByRefTx(tx, "egreso", existing.egresoId);
          await tx.delete(egresosTable).where(eq(egresosTable.id, existing.egresoId));
        }
      }

      // Liberar los anticipos descontados: vuelven a quedar pendientes para una
      // futura liquidación (la plata del anticipo NO se devuelve, su egreso sigue).
      await tx
        .update(anticiposTable)
        .set({ liquidacionId: null })
        .where(eq(anticiposTable.liquidacionId, id));

      // Y los descuentos: el curso sigue debiéndose, sólo que todavía no se
      // le cobró. Sin esto quedarían apuntando a una liquidación borrada y no
      // se le descontarían nunca más.
      await tx
        .update(descuentosTable)
        .set({ liquidacionId: null })
        .where(eq(descuentosTable.liquidacionId, id));

      // Las horas extra vuelven a quedar pendientes de pagar.
      await tx
        .update(horasExtraTable)
        .set({ liquidacionId: null })
        .where(eq(horasExtraTable.liquidacionId, id));

      // Los viáticos, por lo mismo. Faltaba, y no era cosmético: viaticos
      // .liquidacion_id es clave foránea, así que anular una liquidación que
      // tuviera viáticos cargados fallaba entera con "Failed query: delete
      // from liquidaciones". El flag `pagado` no se toca: dice si esa plata
      // ya salió del cajón, que es otra cosa y sigue siendo cierta.
      await tx
        .update(viaticosTable)
        .set({ liquidacionId: null })
        .where(eq(viaticosTable.liquidacionId, id));

      // Borrar libera las líneas para futuras liquidaciones
      await tx.delete(liquidacionesTable).where(eq(liquidacionesTable.id, id));
    });
  } catch (error) {
    return {
      ok: false,
      errors: {
        _: [
          error instanceof Error ? error.message : "No se pudo anular la liquidación",
        ],
      },
    };
  }

  revalidatePath("/liquidaciones");
  revalidatePath("/egresos");
  revalidatePath("/caja");
  revalidatePath("/dashboard");
  revalidatePath("/bancos");
  return { ok: true };
}

export interface EfectivoPeriodo {
  ingresos_ef: number;
  egresos_ef: number;
  neto_ef: number;
}

export async function getEfectivoEsperadoPeriodo(args: {
  sucursalId: string;
  desde: string;
  hasta: string;
}): Promise<EfectivoPeriodo> {
  await requireRole(["admin", "encargada"]);
  const db = getDb();

  const desdeIso = new Date(isoStart(args.desde));
  const hastaIso = new Date(isoEnd(args.hasta));

  const [mpEf] = await db
    .select()
    .from(mediosPagoTable)
    .where(eq(mediosPagoTable.codigo, "EF"))
    .limit(1);
  if (!mpEf) return { ingresos_ef: 0, egresos_ef: 0, neto_ef: 0 };

  const ingresosRows = await db
    .select({
      mp1: ingresosTable.mp1Id,
      v1: ingresosTable.valor1,
      mp2: ingresosTable.mp2Id,
      v2: ingresosTable.valor2,
    })
    .from(ingresosTable)
    .where(
      and(
        eq(ingresosTable.sucursalId, args.sucursalId),
        eq(ingresosTable.anulado, false),
        gte(ingresosTable.fecha, desdeIso),
        lte(ingresosTable.fecha, hastaIso),
      ),
    );

  let ingresosEf = 0;
  for (const r of ingresosRows) {
    if (r.mp1 === mpEf.id) ingresosEf += r.v1;
    if (r.mp2 === mpEf.id && r.v2 != null) ingresosEf += r.v2;
  }

  const egresosRows = await db
    .select({ valor: egresosTable.valor })
    .from(egresosTable)
    .where(
      and(
        eq(egresosTable.sucursalId, args.sucursalId),
        eq(egresosTable.pagado, true),
        eq(egresosTable.anulado, false),
        eq(egresosTable.mpId, mpEf.id),
        gte(egresosTable.fecha, desdeIso),
        lte(egresosTable.fecha, hastaIso),
      ),
    );

  const egresosEf = egresosRows.reduce((s, r) => s + r.valor, 0);

  return {
    ingresos_ef: ingresosEf,
    egresos_ef: egresosEf,
    neto_ef: ingresosEf - egresosEf,
  };
}

/**
 * Cuánto de las comisiones devengadas en un período ya se pagó.
 *
 * La comisión no es un egreso que alguien carga: nace con la venta y se paga
 * cuando esa línea entra en una liquidación. Para el estado de resultados hace
 * falta separar las dos cosas — lo devengado es el costo del mes, lo pagado es
 * lo que salió de caja, y la diferencia es plata que el salón le debe al
 * equipo. Sin esto, las comisiones aparecían todas como si estuvieran saldadas.
 *
 * Sólo cuentan las liquidaciones en estado "pagada": una pendiente es una
 * intención, no un pago.
 */
export async function getComisionesPagadasEnPeriodo(args: {
  sucursalId?: string;
  desde: string;
  hasta: string;
}): Promise<number> {
  const user = await requireUser();
  const scope = buildAccessScope(user);
  const db = getDb();

  const filtros = [
    eq(liquidacionesTable.estado, "pagada"),
    gte(ingresosTable.fecha, new Date(args.desde)),
    lte(ingresosTable.fecha, new Date(args.hasta)),
    inArray(ingresosTable.sucursalId, scope.sucursalIdsPermitidas),
    eq(ingresosTable.anulado, false),
  ];
  if (args.sucursalId) {
    if (!isSucursalAllowed(scope, args.sucursalId)) return 0;
    filtros.push(eq(ingresosTable.sucursalId, args.sucursalId));
  }

  const filas = await db
    .select({ monto: ingresoLineasTable.comisionMonto })
    .from(liquidacionLineasTable)
    .innerJoin(
      liquidacionesTable,
      eq(liquidacionesTable.id, liquidacionLineasTable.liquidacionId),
    )
    .innerJoin(
      ingresoLineasTable,
      eq(ingresoLineasTable.id, liquidacionLineasTable.ingresoLineaId),
    )
    .innerJoin(ingresosTable, eq(ingresosTable.id, ingresoLineasTable.ingresoId))
    .where(and(...filtros));

  return filas.reduce((acc, f) => acc + f.monto, 0);
}

/**
 * Empleadas dadas de baja a las que todavía se les debe comisión.
 *
 * Sirve para no tener que elegir entre dos cosas malas. El salón no quiere ver
 * en las pantallas de todos los días a gente que ya no trabaja ahí, pero a
 * quien se fue hay que pagarle lo último que hizo — y si desaparece de la
 * pantalla de liquidaciones, esa plata queda sin forma de pagarse.
 *
 * La regla que sale de ahí: una empleada de baja se sigue viendo mientras se le
 * deba algo, y se va sola en cuanto se le liquida.
 */
export async function getEmpleadosInactivosConDeuda(
  sucursalIds: string[],
): Promise<string[]> {
  const user = await requireUser();
  const scope = buildAccessScope(user);
  const permitidas = sucursalIds.filter((id) =>
    scope.sucursalIdsPermitidas.includes(id),
  );
  if (permitidas.length === 0) return [];

  const db = getDb();
  const filas = await db
    .selectDistinct({ empleadoId: ingresoLineasTable.empleadoId })
    .from(ingresoLineasTable)
    .innerJoin(ingresosTable, eq(ingresosTable.id, ingresoLineasTable.ingresoId))
    .innerJoin(
      empleadosTable,
      eq(empleadosTable.id, ingresoLineasTable.empleadoId),
    )
    .leftJoin(
      liquidacionLineasTable,
      eq(liquidacionLineasTable.ingresoLineaId, ingresoLineasTable.id),
    )
    .where(
      and(
        eq(empleadosTable.activo, false),
        eq(ingresosTable.anulado, false),
        inArray(ingresosTable.sucursalId, permitidas),
        isNull(liquidacionLineasTable.id),
      ),
    );

  return filas
    .map((f) => f.empleadoId)
    .filter((id): id is string => id != null);
}

export interface ProyeccionEmpleado {
  empleadoId: string;
  nombre: string;
  comision: number;
  sueldoHoras: number;
  sueldoBasico: number;
  viatico: number;
  /** Las anotadas por día que todavía no se pagaron. */
  horasExtra: number;
  anticipos: number;
  /** Cursos, productos: bajan el total aunque nunca salieron de la caja. */
  descuentos: number;
  /** Lo que quedó a favor de semanas anteriores por pagar redondeado. */
  arrastre: number;
  total: number;
  /** Para una profesional: si hoy gana por comisión o por el asegurado. */
  gana: "comision" | "asegurado" | null;
  /** Cobra un fijo mensual aparte: acá sólo se muestra lo que varía. */
  fijoMensual: boolean;
}

export interface ProyeccionSemanal {
  desde: string;
  hasta: string;
  empleados: ProyeccionEmpleado[];
  total: number;
  /** Lo que hay en la caja de efectivo de la sucursal, ahora. */
  efectivoDisponible: number;
}

/**
 * Cuánto va a haber que pagar esta semana, antes de armar las liquidaciones.
 *
 * El salón paga los sueldos EN EFECTIVO, así que durante la semana necesita ir
 * viendo si le va a alcanzar. Pedido así: "hay una manera que sepamos de un
 * vistazo cuánto tenemos que tener para pagar semanales, porque pagamos en
 * efectivo y necesitamos ir viendo si nos alcanzará".
 *
 * Es una ESTIMACIÓN y no puede ser otra cosa: las horas reales se cargan recién
 * al liquidar, así que acá se usan las de la ficha. Lo demás —comisiones,
 * viáticos, anticipos— sale de lo que ya está cargado y es firme.
 *
 * Usa la misma fórmula que la liquidación de verdad (ver liquidacion-formula),
 * no una cuenta parecida: si el numero de acá no es el que despues se paga, no
 * sirve para decidir si alcanza.
 */
export async function getProyeccionSemanal(args: {
  sucursalId: string;
  desde: string;
  hasta: string;
}): Promise<ProyeccionSemanal> {
  const user = await requireUser();
  const scope = buildAccessScope(user);
  if (!scope.puedeVerReportes || !isSucursalAllowed(scope, args.sucursalId)) {
    return {
      desde: args.desde,
      hasta: args.hasta,
      empleados: [],
      total: 0,
      efectivoDisponible: 0,
    };
  }

  const empleados = await listEmpleados({ sucursalId: args.sucursalId });

  // Desde cuándo se le debe a cada una: el día siguiente a su última
  // liquidación.
  //
  // No puede ser una ventana fija de siete días. Las comisiones ya liquidadas
  // salen solas (quedan enganchadas a su liquidación), pero las HORAS no: se
  // calculan por los días del rango. Con una ventana fija, a alguien que cobró
  // el viernes se le contaban de nuevo las horas de toda la semana contra las
  // comisiones de los dos días que van, así que el asegurado ganaba siempre y
  // el total no significaba nada. Lo marcaron desde el mostrador: "eso se
  // supone que es lo acumulado desde ayer lunes a hoy martes y no es correcto".
  const ultimas = await getDb()
    .select({
      empleadoId: liquidacionesTable.empleadoId,
      hasta: sql<string>`max(${liquidacionesTable.periodoHasta})`,
      // El piso de lo que queda sin liquidar: ver getPisoPendientes.
      primera: sql<string>`min(${liquidacionesTable.periodoDesde})`,
    })
    .from(liquidacionesTable)
    .where(
      and(
        eq(liquidacionesTable.sucursalId, args.sucursalId),
        ne(liquidacionesTable.estado, "anulada"),
      ),
    )
    .groupBy(liquidacionesTable.empleadoId);
  const ultimaPorEmpleado = new Map(ultimas.map((u) => [u.empleadoId, u.hasta]));
  const primeraPorEmpleado = new Map(
    ultimas.map((u) => [u.empleadoId, u.primera]),
  );

  const filas: ProyeccionEmpleado[] = [];
  let desdeReal = args.hasta;
  for (const emp of empleados) {
    const ultima = ultimaPorEmpleado.get(emp.id);
    // El piso de args.desde es para quien nunca cobró: sin él, la primera
    // proyección arrastraría meses de historia.
    // max() sobre una columna `date` vuelve como objeto Date, no como texto,
    // asi que no se le puede pedir .slice sin romper la pagina entera. Se
    // normaliza a YYYY-MM-DD aguantando las dos formas.
    const desde = ultima ? sumarDiasYmd(aYmd(ultima), 1) : args.desde;
    if (desde > args.hasta) continue; // ya está paga hasta hoy
    if (desde < desdeReal) desdeReal = desde;
    // Lo que quedó sin liquidar de semanas ya pagadas también hay que juntarlo:
    // el sábado se lo va a llevar la liquidación igual.
    const primera = primeraPorEmpleado.get(emp.id);
    const piso = pisoDePendientes(primera ? aYmd(primera) : null, desde);

    const [lineas, datos, viaticos, extras] = await Promise.all([
      fetchLineasPendientes({
        sucursalId: args.sucursalId,
        empleadoId: emp.id,
        desde,
        piso,
        hasta: args.hasta,
      }),
      fetchValorHoraYAnticipos({
        empleadoId: emp.id,
        sucursalId: args.sucursalId,
        desde,
        piso,
        hasta: args.hasta,
        hastaAhora: true,
      }),
      fetchViaticosPendientes({
        empleadoId: emp.id,
        sucursalId: args.sucursalId,
        desde,
        piso,
        hasta: args.hasta,
      }),
      fetchHorasExtraPendientes({
        empleadoId: emp.id,
        sucursalId: args.sucursalId,
        desde,
        hasta: args.hasta,
      }),
    ]);

    // Lo que quedó debiéndosele de semanas anteriores también hay que juntarlo.
    const arrastre = await getArrastrePendiente({
      empleadoId: emp.id,
      sucursalId: args.sucursalId,
    });

    const comision = lineas.reduce((s, l) => s + l.comision_monto, 0);
    const sueldoHoras = datos.horasSugeridas * datos.valorHora;
    const anticipos = datos.anticipos.reduce((s, a) => s + a.monto, 0);
    // Bajan lo que hay que juntar igual que un anticipo, aunque nunca hayan
    // salido del cajón: son plata que no se le va a entregar el sábado.
    const descuentos = datos.descuentos.reduce((s, d) => s + d.monto, 0);
    // Sólo los que todavía no se entregaron: los que ya se dieron salieron de
    // la caja en el momento y volver a contarlos seria pagarlos dos veces.
    const viatico = viaticos
      .filter((v) => !v.pagado)
      .reduce((s: number, v) => s + v.monto, 0);

    const horasExtra = extras.reduce((s, h) => s + h.monto, 0);

    // Las encargadas cobran un fijo mensual, y acá no va.
    //
    // Este panel contesta una sola pregunta: cuánta plata hay que juntar esta
    // semana. El fijo de una encargada no se junta semana a semana —se paga por
    // mes y ya se sabe cuánto es—, así que mostrarlo acá infla el total con
    // algo que no se paga el sábado. Lo único suyo que varía, y que por lo
    // tanto hay que mirar, es la comisión por venta de productos.
    //
    // Lo pidieron así, y además era inconsistente: Eliana aparecía con sus
    // $432.000 y Jo no, sólo porque Jo tiene las horas en cero en su ficha.
    // "Entonces por qué no pasa con Jo, ambas tenemos fijos... preferible que
    // eso no aparezca, sólo comisiones por venta de producto."
    const esFijoMensual = datos.tipoComision === "sueldo_fijo";
    const detalle = calcularLiquidacion({
      tipoComision: datos.tipoComision,
      totalComision: comision,
      sueldoHoras: esFijoMensual ? 0 : sueldoHoras,
      sueldoBasico: datos.sueldoBasicoSugerido,
      viaticoAPagar: viatico,
      totalHorasExtra: horasExtra,
      totalAnticipos: anticipos,
      totalDescuentos: descuentos,
      arrastre,
    });

    // Una empleada sin nada en la semana no se muestra: la lista es para ver
    // cuanto falta juntar, no un padron.
    if (
      detalle.total === 0 &&
      comision === 0 &&
      sueldoHoras === 0 &&
      horasExtra === 0 &&
      Math.abs(arrastre) < 0.01
    )
      continue;

    filas.push({
      empleadoId: emp.id,
      nombre: emp.nombre,
      comision,
      sueldoHoras: esFijoMensual ? 0 : sueldoHoras,
      sueldoBasico: datos.sueldoBasicoSugerido,
      viatico,
      horasExtra,
      anticipos,
      descuentos,
      arrastre,
      total: detalle.total,
      gana: detalle.gana,
      fijoMensual: esFijoMensual,
    });
  }

  filas.sort((a, b) => b.total - a.total);

  const saldos = await listSaldos({ sucursalId: args.sucursalId });
  const efectivoDisponible = saldos
    .filter((s) => s.cuenta.tipo === "efectivo" && s.cuenta.activo)
    .reduce((acc, s) => acc + s.saldo, 0);

  return {
    // El rango REAL: desde el dia siguiente al ultimo pago, no una ventana
    // fija. Es lo que hay que mostrar arriba, porque es el periodo que se esta
    // acumulando. Lo marcaron: "la fecha de arriba a la derecha no es la que
    // nos sirve realmente".
    desde: desdeReal,
    hasta: args.hasta,
    empleados: filas,
    total: filas.reduce((s, f) => s + f.total, 0),
    efectivoDisponible,
  };
}

/**
 * Normaliza a YYYY-MM-DD lo que vuelve de una columna `date`.
 *
 * El driver la devuelve como Date y no como texto, asi que pedirle .slice a eso
 * tira "slice is not a function" y se cae la pagina entera del lado del
 * servidor. Pasó exactamente eso.
 */
function aYmd(v: unknown): string {
  if (v instanceof Date) {
    // UTC: la fecha ya viene sin hora, y toISOString local la correria un dia.
    return new Date(
      Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()),
    )
      .toISOString()
      .slice(0, 10);
  }
  return String(v).slice(0, 10);
}

/**
 * Lo que quedó pendiente entre el salón y la empleada de semanas anteriores.
 *
 * Redondean para los dos lados, según lo que haya en el cajón: "si me dice
 * $153.760 yo pago $154.000. Así muchas veces. Y también a la inversa: si no
 * tengo los $3.000 pago $150.000".
 *
 * POSITIVO: el salón le debe, se le suma.
 * NEGATIVO: ella debe, se le descuenta.
 *
 * Se calcula como lo no pagado MENOS lo ya arrastrado. Sin restar lo arrastrado
 * la misma diferencia entraría en todas las liquidaciones siguientes, y se le
 * terminaría pagando muchas veces.
 */
export async function getArrastrePendiente(
  args: {
    empleadoId: string;
    sucursalId: string;
  },
  db: DbOrTx = getDb(),
): Promise<number> {
  const [row] = (await db.execute(sql`
    select
      coalesce(sum(
        case when estado = 'pagada'
             then total_pagar - coalesce(total_pagado, total_pagar)
             else 0 end
      ), 0) as debido,
      coalesce(sum(arrastre), 0) as ya_arrastrado
    from liquidaciones
    where empleado_id = ${args.empleadoId}
      and sucursal_id = ${args.sucursalId}
      and estado <> 'anulada'
  `)) as unknown as { debido: number; ya_arrastrado: number }[];

  const pendiente = Number(row?.debido ?? 0) - Number(row?.ya_arrastrado ?? 0);
  // Centavos de redondeo no son una deuda de nadie.
  return Math.abs(pendiente) < 0.01 ? 0 : pendiente;
}
