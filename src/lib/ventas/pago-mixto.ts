/**
 * Pago mixto: una parte en efectivo o transferencia, a precio de efectivo, y el
 * resto con tarjeta, a precio de lista.
 *
 * YB: "las ventas abonadas en efectivo o transferencia tienen un 20% de
 * descuento sobre el precio de lista, mientras que los pagos con tarjeta se
 * cobran a precio de lista. Que el sistema pueda discriminar y calcular
 * correctamente ambos importes dentro de una misma operación".
 *
 * La cuenta: lo que se paga en efectivo compra una FRACCIÓN del ticket a precio
 * de efectivo, y lo que queda se paga a precio de lista. Con un servicio de
 * lista $30.000 / efectivo $24.000 y $12.000 en efectivo, la fracción es la
 * mitad (12.000 de 24.000): esa mitad vale $12.000 y la otra mitad, a lista,
 * $15.000. Total $27.000.
 *
 * Se aplica a cada línea por igual —precio = lista − fracción × (lista −
 * efectivo)— así cada servicio conserva su propio descuento de efectivo, que no
 * siempre es el 20%. Con fracción 0 todo queda a lista, con 1 todo a efectivo.
 */

/** Qué parte del ticket paga a precio de efectivo, entre 0 y 1. */
export function fraccionEfectivo(
  pagadoEfectivo: number,
  totalAEfectivo: number,
): number {
  if (!(totalAEfectivo > 0) || !(pagadoEfectivo > 0)) return 0;
  return Math.min(1, pagadoEfectivo / totalAEfectivo);
}

/** El precio de una línea con esa fracción pagada a precio de efectivo. */
export function precioMixto(
  lista: number,
  efectivo: number,
  fraccion: number,
): number {
  // Un precio de efectivo más alto que el de lista sería un error de carga:
  // el pago mixto nunca cobra más que la lista.
  const ef = Math.min(efectivo, lista);
  return Math.round((lista - fraccion * (lista - ef)) * 100) / 100;
}

/**
 * La comisión de una promo cobrada en parte a lista.
 *
 * Una promo a lista comisiona sobre lo cobrado por (efectivo / lista): así la
 * base vuelve a ser el precio en efectivo. Con un precio mixto ese factor se
 * queda corto, porque lo cobrado ya está más cerca del efectivo. Este factor
 * lleva lo cobrado de vuelta al precio en efectivo, igual que en una promo
 * pagada toda con tarjeta.
 */
export function factorPromoConPagoMixto(
  factorLista: number,
  fraccion: number,
): number {
  const divisor = 1 - fraccion * (1 - factorLista);
  return divisor > 0 ? Math.min(1, factorLista / divisor) : 1;
}
