"use client";

import { useState } from "react";
import { AlertTriangle, Clock, Plus } from "lucide-react";
import { FechaInput } from "@/components/fecha-input";
import { useTransitionFeedback } from "@/components/feedback/action-feedback";
import { CurrencyInput } from "@/components/forms/currency-input";
import { LoadingButton } from "@/components/forms/field";
import { eliminarHorasExtra, registrarHorasExtra } from "@/lib/data/horas-extra";
import { formatYmdAr, hoyAr } from "@/lib/fecha-ar";
import { formatARS } from "@/lib/utils";
import type { HorasExtra } from "@/lib/types";

interface Props {
  empleadoId: string;
  /** El de la ficha: se propone y se puede cambiar. */
  valorHora: number;
  horasExtra: HorasExtra[];
  /** Falso si ya no es de sueldo fijo ni mixto: queda el historial, sin cargar nuevas. */
  puedeCargar: boolean;
}

const LABEL =
  "block text-xs font-medium uppercase tracking-wider text-muted-foreground";
const INPUT =
  "w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

/**
 * Horas extra anotadas el día que se hacen, para que no dependan de que
 * alguien se acuerde al liquidar. No mueven plata: las suma la liquidación.
 */
export function HorasExtraPanel({
  empleadoId,
  valorHora,
  horasExtra,
  puedeCargar,
}: Props) {
  const { pending, run } = useTransitionFeedback();
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [fecha, setFecha] = useState("");
  const [horas, setHoras] = useState("");
  const [valor, setValor] = useState(valorHora);
  const [motivo, setMotivo] = useState("");

  const pendientes = horasExtra.filter((h) => !h.liquidacion_id);
  const totalPendiente = pendientes.reduce(
    (sum, h) => sum + h.horas * h.valor_hora,
    0,
  );
  const horasPendientes = pendientes.reduce((sum, h) => sum + h.horas, 0);
  const montoNuevo = (Number(horas) || 0) * valor;

  function reset() {
    setAbierto(false);
    setFecha(hoyAr());
    setHoras("");
    setValor(valorHora);
    setMotivo("");
    setError(null);
  }

  function handleRegistrar() {
    setError(null);
    const fd = new FormData();
    fd.set("empleado_id", empleadoId);
    fd.set("fecha", fecha);
    fd.set("horas", horas);
    fd.set("valor_hora", String(valor));
    fd.set("motivo", motivo);
    run(
      async () => {
        const res = await registrarHorasExtra(fd);
        if (!res.ok) setError(Object.values(res.errors).flat().join(", "));
        return res;
      },
      {
        refreshOnSuccess: true,
        successMessage: "Horas extra cargadas",
        onSuccess: () => reset(),
      },
    );
  }

  return (
    <section className="space-y-4 border-t border-border pt-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock
            className="h-5 w-5 stroke-[1.5]"
            style={{ color: "var(--sage-700)" }}
          />
          <h2 className="font-display text-xl tracking-[0.15em] uppercase">
            Horas extra
          </h2>
        </div>
        {!abierto && puedeCargar && (
          <button
            type="button"
            onClick={() => {
              reset();
              setAbierto(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-sage-700 px-3 py-1.5 text-xs font-medium uppercase tracking-wider text-white transition-colors hover:bg-sage-900"
          >
            <Plus className="h-3.5 w-3.5 stroke-[1.5]" />
            Cargar horas extra
          </button>
        )}
      </div>

      <div className="rounded-md border border-border bg-card p-5">
        <p className={LABEL}>Pendiente de pagar</p>
        <p className="mt-1 font-display text-2xl tabular-nums">
          {formatARS(totalPendiente)}
          {horasPendientes > 0 && (
            <span className="ml-2 font-sans text-sm text-muted-foreground">
              {fmtHoras(horasPendientes)}
            </span>
          )}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Se suman solas en la próxima liquidación. Cargarlas no saca plata de la
          caja: sale cuando se paga la liquidación.
        </p>
      </div>

      {abierto && (
        <div className="space-y-3 rounded-md border border-border bg-cream/40 p-4">
          <p className="text-xs uppercase tracking-widest text-muted-foreground">
            Nuevas horas extra (no toca la caja)
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label htmlFor="horas-extra-fecha" className={LABEL}>
                Qué día
              </label>
              <FechaInput
                id="horas-extra-fecha"
                value={fecha}
                max={hoyAr()}
                onChange={(e) => setFecha(e.currentTarget.value)}
                className={INPUT}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="horas-extra-horas" className={LABEL}>
                Cuántas horas
              </label>
              <input
                id="horas-extra-horas"
                type="number"
                min="0"
                max="24"
                step="0.5"
                value={horas}
                onChange={(e) => setHoras(e.target.value)}
                placeholder="Ej. 2"
                className={`${INPUT} text-right tabular-nums`}
              />
            </div>
            <div className="space-y-1.5">
              <label className={LABEL}>Valor de la hora</label>
              <CurrencyInput
                value={valor}
                onChange={setValor}
                min={0}
                className={`${INPUT} text-right tabular-nums`}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="horas-extra-motivo" className={LABEL}>
              Por qué
            </label>
            <input
              id="horas-extra-motivo"
              type="text"
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              maxLength={120}
              placeholder="Ej. Se quedó a cerrar, cubrió a una compañera"
              className={INPUT}
            />
          </div>
          {montoNuevo > 0 && (
            <p className="text-sm tabular-nums">
              {fmtHoras(Number(horas))} × {formatARS(valor)} ={" "}
              <span className="font-medium">{formatARS(montoNuevo)}</span>
            </p>
          )}
          {error && <ErrorTexto texto={error} />}
          <div className="flex items-center gap-2 pt-1">
            <LoadingButton
              type="button"
              onClick={handleRegistrar}
              pending={pending}
              pendingLabel="Guardando..."
              className="rounded-md bg-primary px-4 py-2 text-xs font-medium uppercase tracking-wider text-primary-foreground transition-colors hover:bg-brown-700"
            >
              Guardar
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

      {error && !abierto && <ErrorTexto texto={error} />}

      <div className="space-y-2">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">
          Historial
        </p>
        {horasExtra.length === 0 ? (
          <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            Todavía no hay horas extra cargadas.
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border bg-card">
            {horasExtra.map((h) => {
              const liquidada = !!h.liquidacion_id;
              return (
                <li
                  key={h.id}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                          liquidada
                            ? "bg-sage-100 text-sage-800"
                            : "bg-warning/10 text-brown-700"
                        }`}
                      >
                        {liquidada ? "Liquidada" : "Pendiente"}
                      </span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {formatYmdAr(h.fecha)} · {fmtHoras(h.horas)} ×{" "}
                        {formatARS(h.valor_hora)}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-sm">{h.motivo}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="font-medium tabular-nums">
                      {formatARS(h.horas * h.valor_hora)}
                    </span>
                    {!liquidada && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          if (confirmando !== h.id) {
                            setConfirmando(h.id);
                            return;
                          }
                          setConfirmando(null);
                          setError(null);
                          run(
                            async () => {
                              const res = await eliminarHorasExtra(h.id);
                              if (!res.ok) {
                                setError(
                                  Object.values(res.errors).flat().join(", "),
                                );
                              }
                              return res;
                            },
                            {
                              refreshOnSuccess: true,
                              successMessage: "Horas extra eliminadas",
                            },
                          );
                        }}
                        onBlur={() => setConfirmando(null)}
                        className={`rounded-md border px-2 py-1 text-[10px] font-medium uppercase tracking-wider transition-colors ${
                          confirmando === h.id
                            ? "border-danger text-danger"
                            : "border-border text-muted-foreground hover:bg-cream"
                        }`}
                      >
                        {confirmando === h.id ? "¿Seguro?" : "Eliminar"}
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

/** "2,5 h" */
function fmtHoras(h: number): string {
  return `${h.toLocaleString("es-AR", { maximumFractionDigits: 2 })} h`;
}

function ErrorTexto({ texto }: { texto: string }) {
  return (
    <p className="inline-flex items-center gap-1 text-xs text-destructive">
      <AlertTriangle className="h-3.5 w-3.5 stroke-[1.5]" />
      {texto}
    </p>
  );
}
