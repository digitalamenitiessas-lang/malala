"use client";

import { useState } from "react";
import { CrudForm } from "./crud-form";
import { ClienteCombobox } from "@/components/forms/cliente-combobox";
import { CurrencyField, Field } from "./field";
import { formatARS } from "@/lib/utils";
import type { Cliente, CuentaBancaria, MedioPago } from "@/lib/types";
import type { ActionResult } from "@/lib/data/_helpers";
import { hoyAr, sumarDiasYmd } from "@/lib/fecha-ar";

interface Props {
  sucursalId: string;
  /** Sugerido por el sistema; la encargada lo puede pisar. */
  codigoSugerido: string;
  /** vence_el propuesto (hoy + 30 días). */
  vencePorDefecto: string;
  mediosPago: MedioPago[];
  cuentasBanco: CuentaBancaria[];
  /** Para fiarla: la deuda necesita un cliente, no un nombre escrito. */
  clientes: Cliente[];
  /** Para cobrarla con descuento de sueldo: el cargo va a su ficha. */
  empleados: { id: string; nombre: string }[];
  action: (
    state: ActionResult | null,
    formData: FormData,
  ) => Promise<ActionResult>;
  submitLabel: string;
}

// ¿El medio de pago impacta en una cuenta de banco? (habilita elegir a cuál).
// Mismo criterio que nueva-venta-form.tsx: efectivo y cuenta corriente no van a
// bancos, el resto sí.
/** Fiada: no entra plata, queda como deuda de quien la compra. */
function esCuentaCorriente(mp: MedioPago | undefined): boolean {
  return mp?.codigo.toUpperCase() === "CC";
}

/** La paga una empleada con su sueldo: se le descuenta en la liquidación. */
function esDescuentoSueldo(mp: MedioPago | undefined): boolean {
  return mp?.codigo.toUpperCase() === "DTOSUELDO";
}

function usaCuentaBanco(mp: MedioPago | undefined): boolean {
  if (!mp) return false;
  const cod = mp.codigo.toUpperCase();
  return cod !== "EF" && cod !== "CC" && cod !== "DTOSUELDO";
}

export function GiftCardForm({
  sucursalId,
  codigoSugerido,
  vencePorDefecto,
  mediosPago,
  cuentasBanco,
  clientes,
  empleados,
  action,
  submitLabel,
}: Props) {
  // Arranca en un medio que tenga cuenta asignada. Antes tomaba el primero de
  // la lista sin mirar, y si ese no tenía cuenta la plata no entraba a la caja
  // sin que nadie se enterara.
  const [mpId, setMpId] = useState(
    () => (mediosPago.find((m) => m.cuenta_id) ?? mediosPago[0])?.id ?? "",
  );
  const [cuentaId, setCuentaId] = useState("");
  // De donde sale la tarjeta. Lo unico que cambia en la pantalla es si hoy se
  // cobra: "venta" si, las otras dos no, por motivos opuestos.
  const [origen, setOrigen] = useState<"venta" | "pre_sistema" | "cortesia">(
    "venta",
  );
  const cobraHoy = origen === "venta";
  // Controlado sólo para poder avisar de una fecha futura con nuestras
  // palabras; vacío sigue significando "se vende hoy".
  const [fechaVenta, setFechaVenta] = useState("");
  const [clienteCc, setClienteCc] = useState("");
  /** Empleada que la paga con su sueldo, y en qué fechas se le descuenta. */
  const [empleadoDto, setEmpleadoDto] = useState("");
  const [cuotas, setCuotas] = useState<string[]>([""]);
  // Controlados para poder decir, antes de guardar, cuanta deuda se genera.
  const [importe, setImporte] = useState(0);
  // Pack de sesiones: ver el bloque del formulario y drizzle/0069.
  const [esPack, setEsPack] = useState(false);
  const [sesiones, setSesiones] = useState(0);
  const [cobrado, setCobrado] = useState(0);
  /**
   * Que la tarjeta vaya con descuento es una decision, no un campo que quedo
   * en cero. Belen compro una de $84.000 pagando $63.000 y el descuento no
   * llego a guardarse: el sistema no tenia forma de distinguir "no pusieron
   * nada" de "se perdio lo que pusieron", y cargo el importe completo.
   */
  const [conDescuento, setConDescuento] = useState(false);
  /** Lo que de verdad se le cobra: el campo de descuento si lo usaron. */
  const aCobrar = conDescuento && cobrado > 0 ? cobrado : importe;
  const mp = mediosPago.find((m) => m.id === mpId);

  // Sin cuenta —ni la del medio ni una elegida a mano— el cobro no impacta en
  // caja. El servidor lo permite igual (no frena la venta por configuración),
  // así que el aviso tiene que estar acá, antes de guardar.
  // Un medio que por diseño no mueve plata —cuenta corriente, descuento de
  // sueldo— no lleva cuenta destino, así que pedirle una es un aviso que
  // confunde: suena a configuración incompleta cuando está bien así.
  const sinCuenta =
    cobraHoy && !!mp && mp.mueve_plata && !mp.cuenta_id && !cuentaId;

  return (
    <CrudForm
      action={action}
      redirectTo="/catalogos/gift-cards"
      submitLabel={submitLabel}
    >
      {(errors) => (
        <>
          <input type="hidden" name="sucursal_id" value={sucursalId} />

          <Field
            label="Código de la tarjeta"
            name="codigo"
            defaultValue={codigoSugerido}
            error={errors.codigo}
            hint="Escribí este mismo código en la tarjeta antes de entregarla. Si ya armaste el diseño con otro número, poné ese."
            required
            autoFocus
          />

          <CurrencyField
            label="Importe"
            name="importe"
            value={importe}
            onChange={setImporte}
            error={errors.importe}
            hint={
              origen === "pre_sistema"
                ? "El saldo que le queda a la tarjeta hoy."
                : origen === "cortesia"
                  ? "Por cuanto se regala. Es el saldo con el que arranca."
                  : "Cuánto vale la tarjeta: el saldo con el que arranca."
            }
            required
          />

          {/* Lo que vale y lo que pagan no siempre son lo mismo.
              Elu: "Venta de GIFT CARD a DUEÑOS (40% de descuento) ... al pagar
              con un dto. no coincide lo que pagan con lo que tienen a favor,
              cómo se hace en ese caso?". Antes no se podía: el importe era las
              dos cosas, y había que mentir en una de las dos puntas.
              Vacío = pagaron el importe, que es el caso de siempre. */}
          {cobraHoy && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="con_descuento"
                  checked={conDescuento}
                  onChange={(e) => setConDescuento(e.currentTarget.checked)}
                  className="h-4 w-4 rounded border-border accent-sage-500"
                />
                Paga distinto de lo que vale (descuento, o recargo por tarjeta)
              </label>
              {conDescuento && (
                <CurrencyField
                  label="Lo que paga"
                  name="cobrado"
                  value={cobrado}
                  onChange={setCobrado}
                  error={errors.cobrado}
                  hint="Lo que entra a caja: menos si va con descuento, más si paga con recargo. La tarjeta igual vale el importe de arriba."
                />
              )}
            </div>
          )}

          <div className="rounded-md border border-border bg-cream/40 p-3 space-y-2">
            <span className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              De dónde sale
            </span>
            {(
              [
                {
                  v: "venta",
                  t: "Se vende ahora",
                  d: "Alguien la compra. Entra la plata hoy.",
                },
                {
                  v: "pre_sistema",
                  t: "Se vendió antes de usar este sistema",
                  d: "La clienta trae una tarjeta vieja. Se carga para poder canjearla, pero hoy no entra plata: ya entró cuando se vendió.",
                },
                {
                  v: "cortesia",
                  t: "Cortesía del salón",
                  d: "La regala el salón. No entra plata hoy ni después: cuando la canjeen, el servicio factura y la chica cobra su comisión, pero ese monto lo pone el negocio.",
                },
              ] as const
            ).map((o) => (
              <label key={o.v} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="origen"
                  value={o.v}
                  checked={origen === o.v}
                  onChange={() => setOrigen(o.v)}
                  className="mt-0.5 h-4 w-4 border-border accent-sage-500"
                />
                <span>
                  {o.t}
                  <span className="block text-xs text-muted-foreground">
                    {o.d}
                  </span>
                </span>
              </label>
            ))}
            {/* La fecha vale para los tres casos, no solo para las viejas.
                Una tarjeta o un pack que se vendio hace unos dias y se carga
                recien hoy cobró ese dia: con la fecha de hoy, la plata entra
                en la caja equivocada.

                Para una venta normal va plegada detras de "+ Es de otro dia",
                COPIANDO LITERALMENTE el patron y el texto del formulario de
                ventas. Antes era un campo suelto titulado "Cuándo se vendió
                (opcional)" debajo de las tres opciones de origen, cada una con
                su parrafo: estaba, pero nadie lo encontraba. Elu la buscó y
                escribió "necesito cargar dos GC que anulé el sábado, no me da
                opción de poner que es de otro día, como al cargar servicios".
                Pedia el nombre que ya conoce de ventas. Dos pantallas que
                hacen lo mismo tienen que llamarlo igual.

                En pre_sistema queda siempre visible: ahi la fecha es el punto
                de la opcion, no una excepcion. */}
            {origen === "pre_sistema" && (
              <div className="space-y-1.5">
                <label
                  htmlFor="fecha_venta"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Cuándo se vendió (opcional)
                </label>
                <input
                  id="fecha_venta"
                  name="fecha_venta"
                  type="date"
                  max={hoyAr()}
                  value={fechaVenta}
                  onChange={(e) => setFechaVenta(e.currentTarget.value)}
                  className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
                {/* El navegador ya frena la fecha futura, pero lo hace con un
                    globito suyo que dice "el valor debe ser menor o igual a
                    2026-10-07". Elu se quedó trabada mirando eso y conclusión:
                    "no me deja avanzar por los importes me parece". Decirlo
                    nosotros, abajo del campo y en castellano, es la diferencia
                    entre arreglarlo sola y escribir por WhatsApp. */}
                {fechaVenta > hoyAr() ? (
                  <p className="text-xs text-danger">
                    Esa fecha todavía no llegó. Poné el día en que se vendió de
                    verdad, o dejalo vacío si se vende hoy. ¿No la confundiste
                    con el vencimiento, que va más abajo?
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    El día en que se vendió de verdad, para saber de cuándo
                    viene.
                  </p>
                )}
              </div>
            )}

            {origen === "venta" &&
              (!fechaVenta ? (
                <button
                  type="button"
                  onClick={() => setFechaVenta(sumarDiasYmd(hoyAr(), -1))}
                  className="text-[11px] text-muted-foreground hover:text-ink underline underline-offset-2 self-start"
                >
                  + Es de otro día
                </button>
              ) : (
                <div className="rounded-md border border-warning/40 bg-warning/10 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      Gift card de otro día
                    </span>
                    <button
                      type="button"
                      onClick={() => setFechaVenta("")}
                      className="text-[11px] text-muted-foreground hover:text-destructive"
                    >
                      Es de hoy
                    </button>
                  </div>
                  <input
                    id="fecha_venta"
                    name="fecha_venta"
                    type="date"
                    value={fechaVenta}
                    max={hoyAr()}
                    min={sumarDiasYmd(hoyAr(), -60)}
                    onChange={(e) => setFechaVenta(e.currentTarget.value)}
                    className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                  <p className="text-[10px] text-brown-700">
                    La plata va a entrar en la caja de ese día, no en la de hoy.
                  </p>
                </div>
              ))}
          </div>

          {/* Si hoy no entra plata no hay medio de pago ni cuenta que elegir:
              ni la tarjeta vieja ni la cortesia se cobran. */}
          {cobraHoy && (
            <>
            <div className="space-y-1.5">
              <label
                htmlFor="mp_id"
                className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
              >
                Cómo la pagó
              </label>
              {mediosPago.length === 0 ? (
                <p className="text-xs text-destructive">
                  Esta sucursal no tiene medios de pago cargados. Cargalos en
                  Catálogos → Medios de pago.
                </p>
              ) : (
                <select
                  id="mp_id"
                  name="mp_id"
                  value={mpId}
                  onChange={(e) => setMpId(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {mediosPago.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nombre}
                    </option>
                  ))}
                </select>
              )}
              {errors.mp_id && (
                <p className="text-xs text-destructive">
                  {errors.mp_id.join(", ")}
                </p>
              )}
              {sinCuenta && (
                <div className="rounded-md border border-warning/40 bg-warning/10 p-3">
                  <p className="text-xs font-medium text-brown-900">
                    {mp?.nombre} no tiene cuenta asignada
                  </p>
                  <p className="mt-1 text-xs text-brown-700">
                    La gift card se va a emitir igual, pero{" "}
                    <strong>esos pesos no van a aparecer en la caja del día</strong>.
                    Asignale una cuenta en Catálogos → Medios de pago, o elegí otro
                    medio.
                  </p>
                </div>
              )}
            </div>

            {/* Fiada: hay que decir a quién. Un nombre escrito a mano alcanza
                para encontrar la tarjeta después, pero no para cargarle la
                deuda a nadie: la cuenta corriente es de un cliente. */}
            {esCuentaCorriente(mp) && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  A la cuenta de quién
                </label>
                <ClienteCombobox
                  clientes={clientes}
                  value={clienteCc}
                  onChange={setClienteCc}
                />
                <input
                  type="hidden"
                  name="compradora_cliente_id"
                  value={clienteCc}
                />
                {/* Decir el número de la deuda ANTES de guardar.
                    Belén compró una de $84.000 con descuento, pagando
                    $63.000, y el descuento no llegó a guardarse: se le cargaron
                    los $84.000 y recién apareció en su cuenta corriente.
                    "Debería haberse tomado el monto de $63.000". El formulario
                    nunca le mostró cuánta deuda iba a generar. */}
                {aCobrar > 0 && (
                  <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-brown-700">
                    Le va a quedar debiendo{" "}
                    <strong>{formatARS(aCobrar)}</strong>
                    {cobrado > 0 && cobrado !== importe && (
                      <> — la tarjeta vale {formatARS(importe)}</>
                    )}
                    . No entra plata ahora: la paga después desde su ficha.
                  </p>
                )}
                {aCobrar <= 0 && (
                  <p className="text-xs text-muted-foreground">
                    No entra plata ahora: queda como deuda suya y la paga
                    después desde su ficha.
                  </p>
                )}
              </div>
            )}

            {/* La paga una empleada con su sueldo. No toca la caja ni la
                cuenta corriente: se le crea un descuento por cuota y la
                liquidación de esa semana se lo cobra sola. Lo pidieron así
                para no tener que acordarse de descontarlo a mano, porque las
                encargadas se turnan los sábados. */}
            {esDescuentoSueldo(mp) && (
              <div className="space-y-1.5">
                <label
                  htmlFor="compradora_empleado_id"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  A qué empleada se le descuenta
                </label>
                <select
                  id="compradora_empleado_id"
                  name="compradora_empleado_id"
                  value={empleadoDto}
                  onChange={(e) => setEmpleadoDto(e.target.value)}
                  className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="">— Elegí —</option>
                  {empleados.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.nombre}
                    </option>
                  ))}
                </select>

                <label className="block pt-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  En cuántas cuotas
                </label>
                {cuotas.map((f, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-16 shrink-0 text-xs text-muted-foreground">
                      Cuota {i + 1}
                    </span>
                    <input
                      type="date"
                      value={f}
                      onChange={(e) => {
                        const next = [...cuotas];
                        next[i] = e.currentTarget.value;
                        setCuotas(next);
                      }}
                      className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                    <span className="w-28 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                      {aCobrar > 0
                        ? formatARS(Math.round(aCobrar / cuotas.length))
                        : ""}
                    </span>
                    {cuotas.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setCuotas(cuotas.filter((_, j) => j !== i))}
                        className="shrink-0 rounded-md border border-border px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground hover:bg-cream"
                      >
                        Quitar
                      </button>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setCuotas([...cuotas, ""])}
                  className="rounded-md border border-border px-3 py-1.5 text-xs uppercase tracking-wider transition-colors hover:bg-cream"
                >
                  Agregar cuota
                </button>
                <input
                  type="hidden"
                  name="cuotas_fechas"
                  value={cuotas.filter(Boolean).join(",")}
                />
                <p className="text-xs text-muted-foreground">
                  No entra plata ahora. Se le descuenta del sueldo en la
                  liquidación de cada una de esas fechas. Si dejás las fechas
                  vacías, se le descuenta todo en la liquidación de esta semana.
                </p>
              </div>
            )}

            {usaCuentaBanco(mp) && cuentasBanco.length > 0 ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="mp_cuenta_id"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Cuenta
                </label>
                <select
                  id="mp_cuenta_id"
                  name="mp_cuenta_id"
                  value={cuentaId}
                  onChange={(e) => setCuentaId(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="">— Cuenta por defecto del medio —</option>
                  {cuentasBanco.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nombre}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            </>
          )}

          <Field
            label="Vence el"
            name="vence_el"
            type="date"
            defaultValue={vencePorDefecto}
            error={errors.vence_el}
            hint="30 días es lo habitual. Vacío = sin vencimiento."
          />

          {/* Pack de sesiones.
              Un pack es una cantidad de sesiones, no un monto. Mientras la
              tarjeta guardaba sólo plata, cada sesión se cobraba descontando a
              mano hasta el precio de sesión, y si no quedaba exacto el saldo se
              desfasaba: de 14 canjes contra packs, 4 dieron el monto correcto.
              Con esto cargado, el sistema frena el canje que no sea de una
              sesión justa. */}
          <div className="space-y-1.5 rounded-md border border-dashed border-border bg-cream/30 p-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={esPack}
                onChange={(e) => {
                  setEsPack(e.currentTarget.checked);
                  if (!e.currentTarget.checked) setSesiones(0);
                }}
                className="h-4 w-4 rounded border-border accent-sage-500"
              />
              <span className="font-medium">Es un pack de sesiones</span>
            </label>
            {esPack ? (
              <>
                <label
                  htmlFor="sesiones"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Cuántas sesiones incluye
                </label>
                <input
                  id="sesiones"
                  name="sesiones"
                  type="number"
                  min="1"
                  step="1"
                  value={sesiones || ""}
                  onChange={(e) => setSesiones(Number(e.currentTarget.value) || 0)}
                  required={esPack}
                  className="w-full rounded-md border border-border bg-card px-3 py-2 text-right text-sm tabular-nums"
                />
                {errors.sesiones && (
                  <p className="text-xs text-destructive">
                    {errors.sesiones.join(", ")}
                  </p>
                )}
                {/* El precio de sesión no se pide: sale de dividir el importe,
                    así no puede quedar un pack que no sabe cuánto vale una. */}
                {sesiones > 0 && importe > 0 ? (
                  <p className="text-[11px] tabular-nums text-sage-800">
                    Cada sesión va a valer{" "}
                    <strong>{formatARS(importe / sesiones)}</strong>. Al canjear,
                    el ticket tiene que quedar en ese monto exacto o el sistema
                    te va a frenar.
                  </p>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    El precio de cada sesión sale de dividir el importe. Un pack
                    de 4 por $120.000 son $30.000 por sesión; un 4x3 de $60.000
                    en 4 sesiones son $15.000, con la gratis ya adentro.
                  </p>
                )}
              </>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Dejalo sin marcar para una gift card común, que se canjea por
                cualquier monto hasta agotar el saldo.
              </p>
            )}
          </div>

          <Field
            label="Quién la compra"
            name="compradora"
            error={errors.compradora}
          />

          <Field
            label="Para quién es"
            name="beneficiaria"
            error={errors.beneficiaria}
            hint="Ayuda a encontrarla después, cuando la vengan a canjear."
          />

          <Field
            label="Observación"
            name="observacion"
            error={errors.observacion}
          />
        </>
      )}
    </CrudForm>
  );
}
