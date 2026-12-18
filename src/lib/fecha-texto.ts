/**
 * Fechas escritas a mano como dd/mm/aaaa, para la casilla de fecha propia
 * (`FechaInput`).
 *
 * La casilla nativa del navegador muestra el orden que dice el idioma del
 * navegador, no la página: en Yerba Buena, con Chrome en inglés, la factura
 * del 18/12 aparecía como 12-18 (pedido del 18/12/2026). El valor que viaja en
 * los formularios sigue siendo `aaaa-mm-dd`; esto solo traduce lo que se ve.
 */

/** Da forma a lo que se va tipeando: solo dígitos, con las barras puestas. */
export function formatearTipeoFecha(texto: string): string {
  const d = texto.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

/** "18/12/2026" → "2026-12-18". Null si no es una fecha completa que exista. */
export function textoAIso(texto: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto.trim());
  if (!m) return null;
  const dia = Number(m[1]);
  const mes = Number(m[2]);
  const anio = Number(m[3]);
  if (anio < 1900 || mes < 1 || mes > 12 || dia < 1) return null;
  // Día 0 del mes siguiente = último día de este mes.
  const diasDelMes = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  if (dia > diasDelMes) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/** "2026-12-18" → "18/12/2026". Vacío si no es una fecha aaaa-mm-dd. */
export function isoATexto(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}
