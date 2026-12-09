/**
 * Cuentas del retiro de un producto de venta para uso interno. Aparte de la
 * acción para poder testearlas sin base.
 */

export interface InsumoCosto {
  /** Unidades base (ml/g/ud) que trae un envase. */
  tamanoEnvase: number;
  precioEnvase: number;
  /** Costo por unidad base cargado a mano; si falta se deriva del envase. */
  precioUnitario: number | null;
}

/**
 * `envases` es lo que la persona retiró, contado en envases como en las
 * compras. Devuelve el delta de stock en unidad base (negativo: es una salida)
 * y el costo por unidad base que se congela en el movimiento.
 */
export function costoRetiroUsoInterno(
  insumo: InsumoCosto,
  envases: number,
): { delta: number; costoUnitario: number } {
  const tamano = insumo.tamanoEnvase > 0 ? insumo.tamanoEnvase : 1;
  const costoUnitario = insumo.precioUnitario ?? insumo.precioEnvase / tamano;
  return { delta: -(envases * tamano), costoUnitario };
}

export interface InsumoMedida {
  unidadMedida: string;
  /** Unidades base que trae un envase. */
  tamanoEnvase: number;
}

/**
 * Cuánto entra al insumo de bacha cuando un envase de reventa se pasa a la
 * bacha (ej. un Twelve de la góndola que se abre para lavar). Si los dos se
 * miden igual (ml con ml) entra lo mismo que salió; si no (el de reventa se
 * cuenta por unidad y el de bacha en ml), cada envase retirado es un envase
 * del de bacha. Devuelve unidad base del de bacha, positiva.
 */
export function cantidadParaBacha(
  venta: InsumoMedida,
  bacha: InsumoMedida,
  envases: number,
): number {
  if (venta.unidadMedida === bacha.unidadMedida && venta.tamanoEnvase > 1) {
    return envases * venta.tamanoEnvase;
  }
  const tamano = bacha.tamanoEnvase > 0 ? bacha.tamanoEnvase : 1;
  return envases * tamano;
}

/**
 * El insumo de bacha que más probablemente es el mismo producto: el único
 * cuyo nombre empieza con la misma primera palabra ("Twelve 12 Question 210ml"
 * → "Twelve (desenredante)"). Si hay cero o varios, null: que elijan.
 */
export function sugerirBacha<T extends { id: string; nombre: string }>(
  nombreVenta: string,
  bachas: T[],
): T | null {
  const palabra = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .match(/[a-z0-9]+/)?.[0] ?? "";
  const clave = palabra(nombreVenta);
  if (clave.length < 3) return null;
  const candidatos = bachas.filter((b) => palabra(b.nombre) === clave);
  return candidatos.length === 1 ? candidatos[0] : null;
}
