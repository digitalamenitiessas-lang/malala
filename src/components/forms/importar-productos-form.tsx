"use client";

import { useActionState, useEffect, useRef, useState, startTransition } from "react";
import Link from "next/link";
import type { ImportacionResult } from "@/lib/data/importar-productos";

interface Props {
  sucursalNombre: string;
  proveedores: { id: string; nombre: string }[];
  action: (state: ImportacionResult | null, formData: FormData) => Promise<ImportacionResult>;
}

const ars = (n: number | null) =>
  n == null ? "—" : n.toLocaleString("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 2 });

/**
 * Dos pasos con el mismo archivo: "Revisar" muestra qué va a pasar con cada
 * fila y "Cargar" lo hace. El formulario se manda a mano (no con action=) para
 * que React no lo limpie entre un paso y otro: el archivo elegido tiene que
 * seguir ahí al confirmar.
 */
export function ImportarProductosForm({ sucursalNombre, proveedores, action }: Props) {
  const [state, dispatch, pending] = useActionState(action, null);
  const formRef = useRef<HTMLFormElement>(null);
  const [archivoCambiado, setArchivoCambiado] = useState(false);
  const [cargarIgual, setCargarIgual] = useState(false);

  // Después de cargar se limpia el archivo: revisarlo otra vez lo mostraría
  // todo como "ya existe" y confirmarlo duplicaría el stock.
  useEffect(() => {
    if (state?.estado === "cargado") formRef.current?.reset();
  }, [state]);

  function enviar(confirmar: boolean) {
    const form = formRef.current;
    if (!form) return;
    const fd = new FormData(form);
    if (confirmar) fd.set("confirmar", "1");
    if (confirmar && cargarIgual) fd.set("cargar_igual", "1");
    setArchivoCambiado(false);
    setCargarIgual(false);
    startTransition(() => dispatch(fd));
  }

  const revision = state?.estado === "revision" && !archivoCambiado ? state : null;
  const nuevos = revision?.filas.filter((f) => !f.sumaA).length ?? 0;
  const sumados = revision ? revision.filas.length - nuevos : 0;
  const costoTotal = revision?.filas.reduce((s, f) => s + (f.costo ?? 0) * f.cantidad, 0) ?? 0;
  const unidades = revision?.filas.reduce((s, f) => s + f.cantidad, 0) ?? 0;

  return (
    <div className="space-y-6">
      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          enviar(false);
        }}
        className="bg-card border border-border rounded-md p-6 space-y-4"
      >
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Planilla de Excel (.xlsx)</span>
          <input
            type="file"
            name="archivo"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            required
            onChange={() => setArchivoCambiado(true)}
            className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-cream file:px-3 file:py-1.5"
          />
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">¿Dónde queda la reventa?</span>
            <select name="ubicacion" defaultValue="exhibicion" className="w-full rounded-md border border-border bg-background px-3 py-2">
              <option value="exhibicion">En exhibición (ya está a la venta)</option>
              <option value="deposito">En depósito (se repone después)</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Proveedor (opcional)</span>
            <select name="proveedor_id" defaultValue="" className="w-full rounded-md border border-border bg-background px-3 py-2">
              <option value="">Sin proveedor</option>
              {proveedores.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nombre}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          Se carga en <strong>{sucursalNombre}</strong>. Sólo suma stock y da de alta productos: si al proveedor se le
          debe la compra, cargá la factura aparte en Gastos.
        </p>
        <button
          type="submit"
          disabled={pending}
          className="bg-primary text-primary-foreground px-4 py-2 rounded-md text-sm font-medium uppercase tracking-wider disabled:opacity-50"
        >
          {pending ? "Leyendo…" : "Revisar planilla"}
        </button>
      </form>

      {state?.estado === "error" && !archivoCambiado && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          {state.mensaje}
        </div>
      )}

      {state?.estado === "cargado" && (
        <div className="rounded-md border border-emerald-600/40 bg-emerald-50 p-4 text-sm space-y-2 dark:bg-emerald-950/30">
          <p className="font-medium">
            Listo: {state.nuevos} {state.nuevos === 1 ? "producto nuevo" : "productos nuevos"}
            {state.sumados > 0 && `, ${state.sumados} con stock sumado`} · {state.unidades} unidades.
          </p>
          <p>
            <Link href="/catalogos/insumos" className="underline">
              Ver el catálogo
            </Link>{" "}
            ·{" "}
            <Link href="/stock" className="underline">
              Ver el stock
            </Link>
          </p>
        </div>
      )}

      {revision && (
        <div className="space-y-4">
          {revision.errores.length > 0 && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm space-y-2">
              <p className="font-medium text-destructive">
                Hay {revision.errores.length} {revision.errores.length === 1 ? "fila" : "filas"} para corregir en el
                Excel. No se carga nada hasta que estén todas bien: corregilas, guardá y volvé a elegir el archivo.
              </p>
              <ul className="list-disc pl-5 space-y-1">
                {revision.errores.map((e) => (
                  <li key={e.fila}>
                    Fila {e.fila}: {e.mensaje}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="bg-card border border-border rounded-md overflow-x-auto">
            <table className="w-full min-w-[48rem] text-sm">
              <thead className="bg-cream/50 text-xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="text-left font-medium px-3 py-2">Fila</th>
                  <th className="text-left font-medium px-3 py-2">Código</th>
                  <th className="text-left font-medium px-3 py-2">Producto</th>
                  <th className="text-right font-medium px-3 py-2">Cant.</th>
                  <th className="text-right font-medium px-3 py-2">Costo</th>
                  <th className="text-right font-medium px-3 py-2">Lista</th>
                  <th className="text-right font-medium px-3 py-2">Efectivo</th>
                </tr>
              </thead>
              <tbody>
                {revision.filas.map((f) => (
                  <tr key={f.fila} className="border-t border-border align-top">
                    <td className="px-3 py-2 text-muted-foreground">{f.fila}</td>
                    <td className="px-3 py-2">{f.codigo ?? "—"}</td>
                    <td className="px-3 py-2">
                      {f.nombre}
                      <div className="text-xs text-muted-foreground">
                        {f.sumaA ? `Ya existe: suma stock a “${f.sumaA}” (precios sin cambios)` : "Nuevo"}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right">{f.cantidad}</td>
                    <td className="px-3 py-2 text-right">{ars(f.costo)}</td>
                    <td className="px-3 py-2 text-right">{f.sumaA ? "—" : ars(f.precioLista)}</td>
                    <td className="px-3 py-2 text-right">{f.sumaA ? "—" : ars(f.precioEfectivo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {revision.yaCargado && (
            <label className="flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-50 p-4 text-sm dark:bg-amber-950/30">
              <input
                type="checkbox"
                checked={cargarIgual}
                onChange={(e) => setCargarIgual(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Un archivo llamado “{revision.archivo}” ya se cargó el {revision.yaCargado}. Si lo cargás otra vez, el
                stock se suma de nuevo. Tildá esto sólo si es otro pedido con el mismo nombre de archivo.
              </span>
            </label>
          )}

          <div className="flex flex-wrap items-center gap-4">
            <p className="text-sm">
              {nuevos} {nuevos === 1 ? "nuevo" : "nuevos"} · {sumados} ya {sumados === 1 ? "existente" : "existentes"} ·{" "}
              {unidades} unidades · costo {ars(costoTotal)}
            </p>
            <button
              type="button"
              disabled={
                pending ||
                revision.errores.length > 0 ||
                revision.filas.length === 0 ||
                (revision.yaCargado != null && !cargarIgual)
              }
              onClick={() => enviar(true)}
              className="bg-primary text-primary-foreground px-4 py-2 rounded-md text-sm font-medium uppercase tracking-wider disabled:opacity-50"
            >
              {pending ? "Cargando…" : `Cargar ${revision.filas.length} productos`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
