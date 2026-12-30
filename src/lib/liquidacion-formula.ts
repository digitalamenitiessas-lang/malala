import type { TipoComision } from "@/lib/types";

/**
 * Cuánto se le paga a una empleada en una liquidación.
 *
 * Hay tres arreglos distintos en el salón y cada uno se calcula distinto. No es
 * un detalle de presentación: usar el equivocado le paga de más o de menos a
 * una persona, y el sistema los sumaba todos.
 *
 * PROFESIONAL (tipo_comision = "porcentaje")
 *   Cobra la comisión O el asegurado, LO QUE SEA MAYOR. Nunca los dos.
 *   El asegurado son las horas de la semana por su tarifa —40 h × $6.000 =
 *   $240.000— y es un piso, no un sueldo: si comisionó $250.000 cobra
 *   $250.000, si comisionó $200.000 cobra los $240.000. Se mide por semana
 *   entera, no día por día: un día flojo se compensa con uno bueno.
 *
 * ENCARGADA (tipo_comision = "sueldo_fijo")
 *   Horas por tarifa MÁS comisión. Acá sí se suma, porque la comisión de una
 *   encargada no es por servicios —no atiende— sino por venta de productos.
 *   Son dos conceptos distintos y no compiten.
 *
 * MIXTO (tipo_comision = "mixto")
 *   Hace de profesional y de encargada en la misma semana: comisión de sus
 *   servicios, más las horas que cubre como encargada, más un básico. Todo
 *   suma. Hoy es una sola persona (Valentina, en Centro, que los lunes y dos
 *   horas del sábado está de encargada).
 *
 * Los viáticos se suman y los anticipos se restan en los tres casos: no son
 * parte del arreglo, son plata que ya se le dio o que le corresponde aparte.
 * Los descuentos también se restan, pero no son anticipos: esa plata nunca
 * salió de la caja, es lo que el salón le cobra el sábado por un curso o un
 * producto. El arrastre suma o resta: es lo que quedó pendiente de la semana
 * pasada por pagar redondeado, para cualquiera de los dos lados.
 */
export interface ArgsLiquidacion {
  tipoComision: TipoComision;
  /** Comisiones del período, ya calculadas línea por línea. */
  totalComision: number;
  /** Horas cargadas × valor hora. Para una profesional, esto es el asegurado. */
  sueldoHoras: number;
  /** Básico semanal prorrateado. Sólo lo usa el arreglo mixto. */
  sueldoBasico: number;
  /** Viáticos del período que todavía no se le entregaron. */
  viaticoAPagar: number;
  /**
   * Horas extra anotadas día por día. Van fuera de la base: son plata que se
   * suma a lo que sea que le toque por su arreglo.
   */
  totalHorasExtra?: number;
  /** Adelantos ya cobrados, que se descuentan. */
  totalAnticipos: number;
  /**
   * Lo que se le cobra sin que haya salido plata de la caja: un curso, un
   * producto que se llevó.
   *
   * Va aparte de los anticipos y no sumado a ellos, porque no son lo mismo: el
   * anticipo ya salió del cajón el día que se dio, esto no salió nunca. "Para
   * muchos items que no salen de la caja hasta el día del pago del sábado".
   */
  totalDescuentos?: number;
  /**
   * Lo que quedo debiendole de liquidaciones anteriores.
   *
   * El salon paga redondeado —"cuando me dice $237.340 yo pago $237.000"— y
   * esa diferencia no se regala: queda a favor de la empleada para la semana
   * que viene. Positivo suma; es plata que el salon le debe.
   */
  arrastre?: number;
}

export interface DetalleLiquidacion {
  /** Lo que sale del arreglo, antes de viáticos y anticipos. */
  base: number;
  total: number;
  /**
   * Para una profesional: qué ganó, la comisión o el asegurado. Sirve para
   * decirlo en pantalla, que es la diferencia entre un número que se entiende
   * y uno que parece un error.
   */
  gana: "comision" | "asegurado" | null;
}

/**
 * A quién se le pueden anotar horas extra: a las que cobran sus horas siempre
 * (sueldo fijo y mixto). A una profesional se le paga lo mayor entre comisión y
 * horas: sumarle horas aparte sería otra regla, que el salón no definió.
 */
export function cobraHorasExtra(tipoComision: TipoComision): boolean {
  return tipoComision === "sueldo_fijo" || tipoComision === "mixto";
}

export function calcularLiquidacion(args: ArgsLiquidacion): DetalleLiquidacion {
  const { tipoComision, totalComision, sueldoHoras, sueldoBasico } = args;

  let base: number;
  let gana: DetalleLiquidacion["gana"] = null;

  if (tipoComision === "sueldo_fijo") {
    base = sueldoHoras + totalComision;
  } else if (tipoComision === "mixto") {
    base = sueldoHoras + totalComision + sueldoBasico;
  } else {
    // Empate: da igual cuál se diga, pero decir "asegurado" es lo honesto —
    // cobra ese piso, no es que haya comisionado justo.
    base = Math.max(totalComision, sueldoHoras);
    gana = totalComision > sueldoHoras ? "comision" : "asegurado";
  }

  return {
    base,
    gana,
    total:
      base +
      args.viaticoAPagar +
      (args.totalHorasExtra ?? 0) -
      args.totalAnticipos -
      (args.totalDescuentos ?? 0) +
      (args.arrastre ?? 0),
  };
}

export interface PagoResuelto {
  /** Lo que sale de la caja. Nunca negativo: a una empleada no se le cobra en el mostrador. */
  montoAPagar: number;
  /**
   * Lo que se guarda en liquidaciones.total_pagado. Null cuando se pagó justo
   * el total; si no, lo entregado, que es de donde getArrastrePendiente saca
   * la diferencia para la liquidación siguiente.
   */
  totalPagado: number | null;
  /** Positivo: el salón le queda debiendo. Negativo: ella queda debiendo. */
  quedaAFavor: number;
}

/**
 * Cuánto se entrega al marcar pagada una liquidación, y qué queda pendiente.
 *
 * `pedido` es lo que cargaron en el formulario; undefined es "lo que diga la
 * liquidación". Cero es un monto válido y no "no lo tocaron": es exactamente
 * lo que se entrega cuando los descuentos superan lo que cobró.
 *
 * El caso que lo motivó: un total de −$15.000 (un curso más caro que la
 * semana). El formulario mandaba 0 y prometía "se le descuentan solos de la
 * próxima", pero el 0 se tiraba como vacío, se tomaba el total negativo como
 * lo pagado, total_pagado quedaba null y la deuda desaparecía.
 */
export function resolverPago(totalPagar: number, pedido?: number): PagoResuelto {
  const montoAPagar =
    pedido != null && pedido >= 0 ? pedido : Math.max(totalPagar, 0);
  return {
    montoAPagar,
    totalPagado: Math.abs(montoAPagar - totalPagar) < 0.01 ? null : montoAPagar,
    quedaAFavor: totalPagar - montoAPagar,
  };
}
