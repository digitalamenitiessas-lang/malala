"use client";

import { formatYmdAr, hoyAr } from "@/lib/fecha-ar";
import { useState } from "react";
import { Wallet, Plus, AlertTriangle } from "lucide-react";
import { useTransitionFeedback } from "@/components/feedback/action-feedback";
import { CurrencyInput } from "@/components/forms/currency-input";
import { LoadingButton } from "@/components/forms/field";
import { formatARS, formatDate } from "@/lib/utils";
import { registrarAnticipo, revertirAnticipo } from "@/lib/data/anticipos";
import type { Anticipo, CuentaBancaria, MedioPago } from "@/lib/types";
import { FechaInput } from "@/components/fecha-input";

interface Props {
  empleadoId: string;
  anticipos: Anticipo[];
  mediosPago: MedioPago[];
  cuentasBanco: CuentaBancaria[];
}

/**
 * Si el medio puede salir de más de una cuenta.
 *
 * El efectivo sale del cajón y la cuenta corriente no mueve plata; el resto
 * —transferencia, débito, crédito, cheque— puede salir de Galicia o de Macro.
 * Mismo criterio que usan el formulario de gastos y el de ventas.
 */
function usaCuentaBanco(mp: MedioPago | undefined): boolean {
  if (!mp) return false;
  const cod = mp.codigo.toUpperCase();
  return cod !== "EF" && cod !== "CC";
}

function fmtFecha(iso: string): string {
  return formatDate(iso);
}

export function AnticiposPanel({
  empleadoId,
  anticipos,
  mediosPago,
  cuentasBanco,
}: Props) {
  const { pending, run } = useTransitionFeedback();
  // Dos toques: revertir devuelve plata a la caja, no sale de un clic al pasar.
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [monto, setMonto] = useState(0);
  // Efectivo por defecto, no el primero de la lista: en Centro el primero es
  // "autoconsumo", que no tiene cuenta y no saca plata de ningún lado.
  const [mpId, setMpId] = useState(
    (mediosPago.find((m) => m.codigo === "EF") ?? mediosPago[0])?.id ?? "",
  );
  // Cuenta elegida. Vacio = la del medio por defecto.
  const [mpCuentaId, setMpCuentaId] = useState("");
  const [observacion, setObservacion] = useState("");
  /**
   * Dia en que se le dio la plata. Vacio es hoy.
   *
   * La fecha decide en que liquidacion se descuenta: sin esto, corregir un
   * anticipo al dia siguiente lo movia de semana.
   */
  const [fecha, setFecha] = useState("");
  /**
   * Dia en que se le descuenta, si se acordo para mas adelante.
   *
   * "Carolina pide $250.000... despues pide que sea recien el 24/10". La plata
   * sale hoy igual; lo que se corre es el descuento. Pasa todo el tiempo.
   */
  const [fechaDescuento, setFechaDescuento] = useState("");

  const pendientes = anticipos.filter((anticipo) => !anticipo.liquidacion_id);
  const totalPendiente = pendientes.reduce(
    (sum, anticipo) => sum + anticipo.monto,
    0,
  );

  function reset() {
    setAbierto(false);
    setMonto(0);
    setObservacion("");
    // Sin esto, la cuenta del anticipo anterior queda elegida y el siguiente
    // sale de ahí sin que nadie la haya vuelto a mirar.
    setMpCuentaId("");
    setError(null);
  }

  function handleRegistrar() {
    setError(null);
    if (monto <= 0) {
      setError("El monto debe ser mayor a 0");
      return;
    }
    if (!mpId) {
      setError("Elegi un medio de pago");
      return;
    }

    const fd = new FormData();
    fd.set("empleado_id", empleadoId);
    fd.set("monto", String(monto));
    fd.set("mp_id", mpId);
    if (mpCuentaId) fd.set("mp_cuenta_id", mpCuentaId);
    fd.set("observacion", observacion);
    if (fecha) fd.set("fecha", fecha);
    if (fechaDescuento) fd.set("fecha_descuento", fechaDescuento);

    run(
      async () => {
        const res = await registrarAnticipo(fd);
        if (!res.ok) {
          setError(Object.values(res.errors).flat().join(", "));
        }
        return res;
      },
      {
        refreshOnSuccess: true,
        successMessage: "Anticipo registrado",
        onSuccess: () => reset(),
      },
    );
  }

  return (
    <section className="space-y-4 border-t border-border pt-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Wallet className="h-5 w-5 stroke-[1.5]" style={{ color: "var(--sage-700)" }} />
          <h2 className="font-display text-xl tracking-[0.15em] uppercase">
            Anticipos
          </h2>
        </div>
        {!abierto && (
          <button
            type="button"
            onClick={() => {
              reset();
              setAbierto(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-sage-700 px-3 py-1.5 text-xs font-medium uppercase tracking-wider text-white transition-colors hover:bg-sage-900"
          >
            <Plus className="h-3.5 w-3.5 stroke-[1.5]" />
            Registrar anticipo
          </button>
        )}
      </div>

      <div className="rounded-md border border-border bg-card p-5">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Pendiente de descontar
        </p>
        <p className="mt-1 font-display text-2xl tabular-nums">
          {formatARS(totalPendiente)}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Se descuenta automaticamente en la proxima liquidacion del periodo.
        </p>
      </div>

      {abierto && (
        <div className="space-y-3 rounded-md border border-border bg-cream/40 p-4">
          <p className="text-xs uppercase tracking-widest text-muted-foreground">
            Nuevo anticipo (sale de caja)
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Monto
              </label>
              <CurrencyInput
                value={monto}
                onChange={setMonto}
                min={0}
                className="w-full rounded-md border border-border bg-card px-3 py-2 text-right text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Medio de pago
              </label>
              <select
                value={mpId}
                onChange={(e) => {
                  setMpId(e.target.value);
                  // Al cambiar de medio la cuenta elegida ya no aplica: si se
                  // pasa a efectivo, dejarla pegada sacaría la plata del banco.
                  setMpCuentaId("");
                }}
                className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm"
              >
                {mediosPago.map((medio) => (
                  <option key={medio.id} value={medio.id}>
                    {medio.codigo} - {medio.nombre}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* De qué cuenta sale. "Transferencia" apunta a Galicia, pero el salón
              también transfiere desde Macro: sin esto, todo anticipo por
              transferencia descontaba de Galicia y los dos saldos quedaban mal.
              Pedido tal cual: "me podrían habilitar poder elegir Galicia o Macro
              en modo de pago transferencia cuando cargo un anticipo". */}
          {usaCuentaBanco(mediosPago.find((m) => m.id === mpId)) && (
            <div className="space-y-1.5">
              <label
                htmlFor="anticipo-cuenta"
                className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
              >
                De qué cuenta sale
              </label>
              {cuentasBanco.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No hay cuentas cargadas en esta sucursal.
                </p>
              ) : (
                <select
                  id="anticipo-cuenta"
                  value={mpCuentaId}
                  onChange={(e) => setMpCuentaId(e.target.value)}
                  className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm"
                >
                  <option value="">— Cuenta por defecto del medio —</option>
                  {cuentasBanco.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nombre}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {/* La fecha decide en qué liquidación se descuenta.
              Un anticipo que se corrige al día siguiente —revertir y volver a
              cargar— caía en el período siguiente: "se pagaron pero se le
              empieza a descontar en la semana del 24, ese es el problema". */}
          <div className="space-y-1.5">
            <label
              htmlFor="anticipo-fecha"
              className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
            >
              Cuándo se lo diste (opcional)
            </label>
            <FechaInput
              id="anticipo-fecha"
              value={fecha}
              max={hoyAr()}
              onChange={(e) => setFecha(e.currentTarget.value)}
              className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              Dejalo vacío si es de hoy.
            </p>
          </div>
          {/* La plata sale cuando se la das; el descuento puede ser despues.
              Son dos cosas distintas y hasta ahora habia una sola fecha
              haciendo las dos. */}
          <div className="space-y-1.5">
            <label
              htmlFor="anticipo-fecha-descuento"
              className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
            >
              Cuándo se le descuenta (opcional)
            </label>
            <FechaInput
              id="anticipo-fecha-descuento"
              value={fechaDescuento}
              onChange={(e) => setFechaDescuento(e.currentTarget.value)}
              className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              Dejalo vacío para descontarlo en la liquidación de esta semana. Si
              acordaron descontarlo más adelante, poné ese día: la plata sale
              igual hoy.
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Observacion (opcional)
            </label>
            <input
              type="text"
              value={observacion}
              onChange={(e) => setObservacion(e.target.value)}
              className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              placeholder="Ej. Adelanto quincena"
            />
          </div>
          {error && (
            <p className="inline-flex items-center gap-1 text-xs text-destructive">
              <AlertTriangle className="h-3.5 w-3.5 stroke-[1.5]" />
              {error}
            </p>
          )}
          <div className="flex items-center gap-2 pt-1">
            <LoadingButton
              type="button"
              onClick={handleRegistrar}
              pending={pending}
              pendingLabel="Guardando..."
              className="rounded-md bg-primary px-4 py-2 text-xs font-medium uppercase tracking-wider text-primary-foreground transition-colors hover:bg-brown-700"
            >
              Registrar anticipo
            </LoadingButton>
            <button
              type="button"
              onClick={reset}
              className="rounded-md border border-border px-4 py-2 text-xs font-medium uppercase tracking-wider transition-colors hover:bg-cream"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {error && !abierto && (
        <p className="inline-flex items-center gap-1 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 stroke-[1.5]" />
          {error}
        </p>
      )}

      <div className="space-y-2">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">
          Historial
        </p>
        {anticipos.length === 0 ? (
          <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            Todavia no hay anticipos registrados.
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border bg-card">
            {anticipos.map((anticipo) => {
              const descontado = !!anticipo.liquidacion_id;
              return (
                <li
                  key={anticipo.id}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                          descontado
                            ? "bg-sage-100 text-sage-800"
                            : "bg-warning/10 text-brown-700"
                        }`}
                      >
                        {descontado ? "Descontado" : "Pendiente"}
                      </span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {fmtFecha(anticipo.fecha)}
                      </span>
                    </div>
                    {anticipo.observacion && (
                      <p className="mt-0.5 truncate text-sm">{anticipo.observacion}</p>
                    )}
                    {/* Decirlo acá: un anticipo que no aparece en la
                        liquidación de esta semana porque se acordó para más
                        adelante tiene que poder explicarse sin abrir nada. */}
                    {anticipo.fecha_descuento && !descontado && (
                      <p className="mt-0.5 text-[11px] text-brown-700">
                        Se descuenta el{" "}
                        {formatYmdAr(anticipo.fecha_descuento)}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="font-medium tabular-nums">
                      {formatARS(anticipo.monto)}
                    </span>
                    {/* Uno ya descontado no se revierte desde acá: esa plata se
                        compensó contra un sueldo pagado, y sacarla dejaría esa
                        liquidación sin explicación. */}
                    {!descontado && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          if (confirmando !== anticipo.id) {
                            setConfirmando(anticipo.id);
                            return;
                          }
                          setConfirmando(null);
                          run(
                            async () => {
                              const res = await revertirAnticipo(anticipo.id);
                              if (!res.ok) {
                                setError(
                                  Object.values(res.errors).flat().join(", "),
                                );
                              }
                              return res;
                            },
                            {
                              refreshOnSuccess: true,
                              successMessage: "Anticipo revertido",
                            },
                          );
                        }}
                        onBlur={() => setConfirmando(null)}
                        className={`rounded-md border px-2 py-1 text-[10px] font-medium uppercase tracking-wider transition-colors ${
                          confirmando === anticipo.id
                            ? "border-danger text-danger"
                            : "border-border text-muted-foreground hover:bg-cream"
                        }`}
                      >
                        {confirmando === anticipo.id ? "¿Seguro?" : "Revertir"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
