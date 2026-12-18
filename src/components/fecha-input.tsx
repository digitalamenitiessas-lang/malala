"use client";

import { CalendarDays } from "lucide-react";
import { useRef, useState, type ChangeEvent, type InputHTMLAttributes } from "react";

import { formatearTipeoFecha, isoATexto, textoAIso } from "@/lib/fecha-texto";
import { cn } from "@/lib/utils";

type FechaInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

/**
 * Casilla de fecha que se ve siempre como día/mes/año, en reemplazo de
 * `<input type="date">`.
 *
 * La nativa muestra el orden del idioma del navegador, no el de la página: en
 * Yerba Buena, con Chrome en inglés, el 18/12 aparecía como 12-18 (pedido del
 * 18/12/2026). Esta se escribe como dd/mm/aaaa y tiene un botón que abre el
 * calendario del navegador.
 *
 * Por dentro sigue habiendo una `<input type="date">` invisible: es la que
 * lleva `name`, `value`/`defaultValue`, `min`, `max`, `required` y `onChange`.
 * Así el formulario manda `aaaa-mm-dd` como siempre, el navegador valida lo
 * mismo que antes, y quien la usa recibe el mismo evento (`e.target.value`)
 * sin cambiar nada.
 */
export function FechaInput({
  className,
  id,
  style,
  value,
  defaultValue,
  onChange,
  disabled,
  autoFocus,
  placeholder = "dd/mm/aaaa",
  ...nativas
}: FechaInputProps) {
  const nativo = useRef<HTMLInputElement>(null);
  const controlado = value !== undefined;
  // Sin control de afuera, la fecha vive acá; con control, manda `value`.
  const [isoPropio, setIsoPropio] = useState(() => String(defaultValue ?? ""));
  // Si la página la vuelve a dibujar con otra fecha inicial (un filtro que se
  // aplicó), se toma esa.
  const [defaultPrevio, setDefaultPrevio] = useState(defaultValue);
  if (defaultValue !== defaultPrevio) {
    setDefaultPrevio(defaultValue);
    setIsoPropio(String(defaultValue ?? ""));
  }
  // Lo que se está tipeando y todavía no es una fecha completa.
  const [tipeando, setTipeando] = useState<string | null>(null);

  const isoActual = controlado ? String(value ?? "") : isoPropio;
  const texto = tipeando ?? isoATexto(isoActual);

  // Toda fecha nueva (tipeada o del calendario) pasa por la casilla nativa,
  // para que React dispare el mismo onChange que antes.
  function fijarEnNativo(iso: string) {
    const el = nativo.current;
    if (!el) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(el, iso);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function alCambiarNativo(e: ChangeEvent<HTMLInputElement>) {
    if (!controlado) setIsoPropio(e.currentTarget.value);
    setTipeando(null);
    onChange?.(e);
  }

  function alTipear(e: ChangeEvent<HTMLInputElement>) {
    const nuevo = formatearTipeoFecha(e.currentTarget.value);
    if (nuevo === "") {
      setTipeando(null);
      if (isoActual !== "") fijarEnNativo("");
      return;
    }
    const iso = textoAIso(nuevo);
    if (iso) {
      setTipeando(null);
      if (iso !== isoActual) fijarEnNativo(iso);
    } else {
      setTipeando(nuevo);
    }
  }

  function abrirCalendario() {
    const el = nativo.current;
    if (!el || disabled) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
    }
  }

  const anchoCompleto = /(^|\s)w-full(\s|$)/.test(className ?? "");

  return (
    <span className={cn("relative", anchoCompleto ? "block w-full" : "inline-block")}>
      <input
        type="text"
        id={id}
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        value={texto}
        onChange={alTipear}
        onBlur={() => setTipeando(null)}
        disabled={disabled}
        autoFocus={autoFocus}
        style={style}
        className={cn(className, "pr-9 tabular-nums")}
      />
      <button
        type="button"
        tabIndex={-1}
        onClick={abrirCalendario}
        disabled={disabled}
        aria-label="Elegir en el calendario"
        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground disabled:opacity-50"
      >
        <CalendarDays className="h-4 w-4" />
      </button>
      <input
        {...nativas}
        ref={nativo}
        type="date"
        {...(controlado ? { value } : { defaultValue })}
        onChange={alCambiarNativo}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
      />
    </span>
  );
}
