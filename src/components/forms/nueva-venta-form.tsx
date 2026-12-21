"use client";

import { BuscadorServicio } from "./buscador-servicio";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { X, AlertTriangle, Scissors, Package, CreditCard, Tags } from "lucide-react";
import { createIngreso } from "@/lib/data/ingresos-actions";
import { createClienteQuick } from "@/lib/data/clientes";
import { persistFlashToast, useToast } from "@/components/feedback/toast-provider";
import { LoadingButton } from "@/components/forms/field";
import type {
  Cliente,
  CuentaBancaria,
  Empleado,
  GiftCard,
  Insumo,
  MedioPago,
  MotivoDescuento,
  Promocion,
  Servicio,
  ServicioHorario,
} from "@/lib/types";
import {
  comisionMontoServicio,
  factorEfectivoSobreLista,
} from "@/lib/data/ingresos-helpers";
import { estaVigente } from "@/lib/promo-vigencia";
import { esCanjeable, estadoGiftCard, hoyAr } from "@/lib/gift-card-estado";
import { formatARS } from "@/lib/utils";
import { CurrencyInput } from "@/components/forms/currency-input";
import { ClienteCombobox } from "@/components/forms/cliente-combobox";
import { expandirLineas } from "@/lib/ventas/reparto-comision";
import { sumarDiasYmd } from "@/lib/fecha-ar";
import type { TinturaElegible } from "@/lib/ventas/tinturas";
import { FechaInput } from "@/components/fecha-input";
import {
  factorPromoConPagoMixto,
  fraccionEfectivo,
  precioMixto,
} from "@/lib/ventas/pago-mixto";

type LineaServicioForm = {
  tempId: string;
  tipo: "servicio";
  servicio_id: string;
  empleado_id: string;
  precio: number;
  precio_tipo: "lista" | "efectivo";
  /** Cuántas veces el mismo servicio en el ticket (5 cortes de una familia). */
  cantidad: number;
  comision_pct: number;
  soporta_descuento: boolean;
  /**
   * Siempre true desde que el salón fijó el criterio: la comisión se calcula
   * sobre lo que se cobró de verdad. El botón que lo cambiaba se saco porque
   * alcanzaba con olvidarse de tocarlo en una linea para que esa comisión
   * saliera distinta a todas las demas, y eso aparecia recien al liquidar.
   *
   * El campo queda porque hay ventas viejas guardadas con el otro criterio y su
   * comisión tiene que poder explicarse igual.
   */
  // Si la línea proviene de una promo: id del servicio-promo y su nombre (display).
  promo_servicio_id?: string;
  promo_nombre?: string;
  /**
   * Qué líneas son la MISMA promo agregada: cambiar de efectivo a lista
   * re-prorratea el combo entre todas ellas. No alcanza con el id de la promo,
   * porque el mismo combo puede estar dos veces en el ticket (madre e hija).
   */
  promo_grupo?: string;
  /**
   * Un servicio que hicieron dos personas y se reparte la comisión.
   *
   * No se guarda así: al enviar, la línea se parte en dos (ver expandirLineas).
   * Vive sólo en el formulario porque es una forma de cargar, no una forma de
   * guardar — la base sigue teniendo una empleada por línea.
   */
  reparto?: {
    empleado_id: string;
    /** Qué parte del 100% le toca a la empleada principal. */
    parte: number;
  };
  /**
   * La tintura que se usó, si no es la de la receta: {insumo de la receta:
   * insumo usado}. Ver lib/ventas/tinturas.
   */
  reemplazos?: Record<string, string>;
};

type LineaProductoForm = {
  tempId: string;
  tipo: "producto";
  insumo_id: string;
  cantidad: number;
  precio: number;
  // Igual que en los servicios. Solo se puede mover a "efectivo" si el producto
  // tiene cargado un precio efectivo; si no, la línea queda siempre en "lista".
  precio_tipo: "lista" | "efectivo";
  // Quién vendió el producto y con qué %. Opcional: una reventa de mostrador
  // sin vendedora asignada es normal. El % arranca en 0 y lo pone el salón,
  // porque la comisión de venta no es la misma que la de servicio.
  empleado_id: string;
  comision_pct: number;
};

type LineaForm = LineaServicioForm | LineaProductoForm;

interface Props {
  sucursalId: string;
  sucursalNombre: string;
  /** Si esta sucursal tiene el tercer medio de pago (función paga). */
  medio3Habilitado: boolean;
  clientes: Cliente[];
  servicios: Servicio[];
  empleados: Empleado[];
  mediosPago: MedioPago[];
  productos: Insumo[];
  motivosDescuento: MotivoDescuento[];
  cuentasBanco: CuentaBancaria[];
  promociones: Promocion[];
  promoHorariosById: Record<string, ServicioHorario[]>;
  /** Tarjetas canjeables. Incluye las vencidas: se avisa, no se bloquea. */
  giftCards: GiftCard[];
  /** Por servicio, las tinturas de su receta que se pueden cambiar al cobrar. */
  tinturasPorServicio: Record<string, TinturaElegible[]>;
}

/**
 * El precio del combo repartido entre sus servicios, según el peso del precio
 * de lista de cada uno. El ajuste de redondeo va en el último, para que la
 * suma dé justo el precio del combo.
 */
function preciosPromo(
  promo: Promocion,
  tipo: "lista" | "efectivo",
): { servicio_id: string; precio: number }[] {
  const total = tipo === "efectivo" ? promo.precio_efectivo : promo.precio_lista;
  const sumaLista = promo.componentes.reduce((acc, c) => acc + c.precio_lista, 0);
  let acumulado = 0;
  return promo.componentes.map((c, i) => {
    const esUltima = i === promo.componentes.length - 1;
    const proporcion = sumaLista > 0 ? c.precio_lista / sumaLista : 1 / promo.componentes.length;
    const precio = esUltima
      ? Math.round((total - acumulado) * 100) / 100
      : Math.round(total * proporcion * 100) / 100;
    acumulado += precio;
    return { servicio_id: c.servicio_id, precio };
  });
}

const newLineaServicio = (): LineaServicioForm => ({
  tempId: crypto.randomUUID(),
  tipo: "servicio",
  servicio_id: "",
  empleado_id: "",
  precio: 0,
  precio_tipo: "lista",
  cantidad: 1,
  comision_pct: 30,
  soporta_descuento: true,
});

// ¿El medio de pago impacta en una cuenta de banco? (habilita elegir a cuál).
// Efectivo (EF), Cuenta corriente (CC) y Gift card (GIFT) no van a bancos, así
// que no muestran selector de cuenta; el resto (tarjeta, transferencia, etc.) sí.
// En el canje de una gift card no entra plata: entró cuando se vendió.
/**
 * Medio de pago con el que arranca la venta.
 *
 * Antes esto era `efectivo?.id ?? mediosNormales[0]?.id ?? ""`, y ese fallback
 * al primero de la lista hizo daño real: en Centro no existe el medio "EF", así
 * que caía en el primero por orden alfabético — CHEQUE, con 4% de recargo — y
 * toda venta se facturaba 4% por encima de lo cobrado. La única venta real que
 * hay en la base salió así ($31.250 cobrados, $32.500 registrados).
 *
 * Ahora, si no hay efectivo, no se elige nada: la operadora tiene que decir con
 * qué cobró. Un recargo puede aplicarse porque alguien lo eligió, nunca porque
 * el formulario lo puso por descarte.
 */
function medioPorDefecto(
  efectivo: MedioPago | undefined,
  medios: MedioPago[],
): string {
  if (efectivo) return efectivo.id;
  const sinRecargo = medios.find((m) => (m.recargo_pct ?? 0) === 0);
  return sinRecargo?.id ?? "";
}

function usaCuentaBanco(mp: MedioPago | undefined): boolean {
  if (!mp) return false;
  const cod = mp.codigo.toUpperCase();
  return cod !== "EF" && cod !== "CC" && cod !== "GIFT";
}

/**
 * Comisión por vender un producto. Regla fija del salón, distinta de la de
 * servicios (que sale del % de cada empleada). Viene puesta en la línea y se
 * puede cambiar a mano; sin vendedora asignada no se paga nada.
 */
const COMISION_PRODUCTO_PCT = 10;

const newLineaProducto = (): LineaProductoForm => ({
  tempId: crypto.randomUUID(),
  tipo: "producto",
  insumo_id: "",
  cantidad: 1,
  precio: 0,
  precio_tipo: "lista",
  empleado_id: "",
  comision_pct: COMISION_PRODUCTO_PCT,
});

/** El precio del producto según el botón elegido, con "lista" de respaldo. */
function precioProducto(p: Insumo, tipo: "lista" | "efectivo"): number {
  if (tipo === "efectivo" && p.precio_venta_efectivo != null) {
    return p.precio_venta_efectivo;
  }
  return p.precio_venta ?? 0;
}

// El precio es unitario en los dos casos: un servicio también puede ir por
// cantidad.
function subtotalLinea(l: LineaForm): number {
  return (Number(l.precio) || 0) * (Number(l.cantidad) || 0);
}

// Las comisiones del mostrador salen de comisionMontoServicio, la MISMA
// función que usa el servidor al guardar. Antes había acá una copia de la
// fórmula y se desincronizó dos veces en dos días: el mostrador mostraba un
// número y el ticket guardaba otro, y la que quedaba pagando esa diferencia de
// confianza era la empleada.

export function NuevaVentaForm({
  sucursalId,
  sucursalNombre,
  medio3Habilitado,
  clientes,
  servicios,
  empleados,
  mediosPago,
  productos,
  motivosDescuento,
  cuentasBanco,
  promociones,
  promoHorariosById,
  giftCards,
  tinturasPorServicio,
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Un id por venta, el mismo en cada reintento: si la misma venta llega dos
  // veces al servidor, la segunda no se carga. Ver createIngreso.
  const [envioId] = useState(() => crypto.randomUUID());
  const guardadaRef = useRef(false);
  const { notifySuccess, notifyError } = useToast();

  // Header
  const [clientesList, setClientesList] = useState<Cliente[]>(clientes);
  const [clienteId, setClienteId] = useState("");
  const [observacion, setObservacion] = useState("");

  // Satisfacción del cliente (la marca quien registra la venta).
  const [clienteSatisfecho, setClienteSatisfecho] = useState(true);
  const [satisfaccionNota, setSatisfaccionNota] = useState("");

  // Modal nuevo cliente
  const [showNewCliente, setShowNewCliente] = useState(false);
  const [newClienteNombre, setNewClienteNombre] = useState("");
  const [newClienteTel, setNewClienteTel] = useState("");
  const [newClienteSaving, setNewClienteSaving] = useState(false);
  const [newClienteError, setNewClienteError] = useState<string | null>(null);
  const newClienteNombreRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (showNewCliente) {
      setTimeout(() => newClienteNombreRef.current?.focus(), 50);
    }
  }, [showNewCliente]);

  async function handleCreateCliente() {
    setNewClienteError(null);
    const nombre = newClienteNombre.trim();
    if (!nombre) {
      setNewClienteError("Nombre requerido");
      return;
    }
    setNewClienteSaving(true);
    try {
      const res = await createClienteQuick({
        nombre,
        telefono: newClienteTel.trim() || undefined,
      });
      if (!res.ok) {
        const message =
          Object.values(res.errors).flat().join(", ") || "Error al crear";
        setNewClienteError(message);
        notifyError(message);
        return;
      }
      setClientesList((prev) =>
        [...prev, res.cliente].sort((a, b) => a.nombre.localeCompare(b.nombre)),
      );
      setClienteId(res.cliente.id);
      // Un cliente recién creado no tiene CC: si había un medio en CC, lo reseteamos.
      if (medioCc) {
        if (mp1Id === medioCc.id) {
          setMp1Id(medioPorDefecto(efectivo, mediosNormales));
        }
        if (mp2Id === medioCc.id) {
          setMp2Id("");
          quitarMedio3();
        }
        if (mp3Id === medioCc.id) quitarMedio3();
      }
      setShowNewCliente(false);
      setNewClienteNombre("");
      setNewClienteTel("");
      notifySuccess("Cliente creado");
    } catch (e) {
      const message = e instanceof Error ? e.message : "Error inesperado";
      setNewClienteError(message);
      notifyError(message);
    } finally {
      setNewClienteSaving(false);
    }
  }

  // Líneas
  const [lineas, setLineas] = useState<LineaForm[]>([newLineaServicio()]);

  // Descuento
  const [descTipo, setDescTipo] = useState<"pct" | "monto">("pct");
  const [descValor, setDescValor] = useState(0);
  const [descMotivoId, setDescMotivoId] = useState("");

  // Cuenta corriente: el medio con código "CC" es especial (genera deuda, no
  // entra a bancos) y solo se ofrece si el cliente elegido tiene CC habilitada.
  const medioCc = mediosPago.find((m) => m.codigo === "CC");
  const mediosNormales = mediosPago.filter((m) => m.codigo !== "CC");

  // Pagos
  const efectivo = mediosNormales.find((m) => m.codigo === "EF");
  const [mp1Id, setMp1Id] = useState(
    medioPorDefecto(efectivo, mediosNormales),
  );
  const [valor1, setValor1] = useState<number>(0);
  const [mp1CuentaId, setMp1CuentaId] = useState("");
  const [mp2Id, setMp2Id] = useState("");
  const [valor2, setValor2] = useState<number>(0);
  const [mp2CuentaId, setMp2CuentaId] = useState("");
  // Medio 3: sólo aparece con un Medio 2 elegido y se lleva el resto. Caso
  // real de YB: dos gift cards y lo que faltaba por transferencia.
  const [mp3Id, setMp3Id] = useState("");
  const [valor3, setValor3] = useState<number>(0);
  const [mp3CuentaId, setMp3CuentaId] = useState("");
  /**
   * Pago mixto: lo del Medio 1 (efectivo o transferencia) se cobra a precio de
   * efectivo y lo del Medio 2 (tarjeta) a precio de lista. Ver
   * lib/ventas/pago-mixto.
   */
  const [pagoMixto, setPagoMixto] = useState(false);

  // Qué tarjeta se canjea en cada tramo, cuando el medio es GIFT.
  // Cotización del día, la carga quien cobra. El salón la toma del tipo de
  // cambio venta de su banco y cambia todos los días, así que no se guarda
  // configurada en ningún lado: se escribe en el momento y queda en la venta.
  /** Dia de la venta cuando no es hoy. Vacio = ahora. */
  const [fechaVenta, setFechaVenta] = useState("");
  const [cotizacion, setCotizacion] = useState(0);
  /** Lo que entregó la clienta en esa moneda. */
  const [moneda, setMoneda] = useState(0);
  const [giftCard1Id, setGiftCard1Id] = useState("");
  const [giftCard2Id, setGiftCard2Id] = useState("");
  const [giftCard3Id, setGiftCard3Id] = useState("");

  /** Sin Medio 2 no hay Medio 3: se va con todo lo suyo. */
  function quitarMedio3() {
    setMp3Id("");
    setValor3(0);
    setMp3CuentaId("");
    setGiftCard3Id("");
  }

  // Resultado server
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [warnings, setWarnings] = useState<string[]>([]);

  // ----- Cálculos derivados -----
  //
  // Sobre las líneas YA partidas: una línea con reparto son dos a la hora de
  // calcular plata, y de acá en más nadie se tiene que acordar de eso.
  //
  // Con pago mixto el precio de cada línea no es ni el de lista ni el de
  // efectivo: sale de cuánto se paga en efectivo. Se calcula acá y las líneas
  // guardadas no se tocan, así al quitar el pago mixto vuelven a lo que eran.
  const preciosRef = new Map<string, { lista: number; efectivo: number }>();
  {
    // Las promos reparten su precio entre los servicios del combo; se toman los
    // dos repartos, el de lista y el de efectivo, igual que al cambiar el botón.
    const repartos = new Map<
      string,
      {
        lista: { servicio_id: string; precio: number }[];
        efectivo: { servicio_id: string; precio: number }[];
      }
    >();
    for (const l of lineas) {
      if (l.tipo === "producto") {
        const p = productos.find((x) => x.id === l.insumo_id);
        if (p && p.precio_venta != null) {
          preciosRef.set(l.tempId, {
            lista: precioProducto(p, "lista"),
            efectivo: precioProducto(p, "efectivo"),
          });
        }
        continue;
      }
      if (l.promo_servicio_id) {
        const promo = promociones.find((p) => p.id === l.promo_servicio_id);
        if (!promo) continue;
        const clave = `${l.promo_servicio_id}|${l.promo_grupo ?? ""}`;
        let r = repartos.get(clave);
        if (!r) {
          r = {
            lista: preciosPromo(promo, "lista"),
            efectivo: preciosPromo(promo, "efectivo"),
          };
          repartos.set(clave, r);
        }
        const i = r.lista.findIndex((p) => p.servicio_id === l.servicio_id);
        const j = r.efectivo.findIndex((p) => p.servicio_id === l.servicio_id);
        if (i < 0 || j < 0) continue;
        const [pl] = r.lista.splice(i, 1);
        const [pe] = r.efectivo.splice(j, 1);
        preciosRef.set(l.tempId, { lista: pl.precio, efectivo: pe.precio });
        continue;
      }
      const s = servicios.find((x) => x.id === l.servicio_id);
      if (s) {
        preciosRef.set(l.tempId, {
          lista: s.precio_lista,
          efectivo: s.precio_efectivo > 0 ? s.precio_efectivo : s.precio_lista,
        });
      }
    }
  }
  const refDe = (l: LineaForm) =>
    preciosRef.get(l.tempId) ?? {
      lista: Number(l.precio) || 0,
      efectivo: Number(l.precio) || 0,
    };
  const sumaA = (tipo: "lista" | "efectivo") =>
    lineas.reduce((acc, l) => {
      const r = refDe(l);
      const unit = tipo === "lista" ? r.lista : Math.min(r.efectivo, r.lista);
      return acc + unit * (Number(l.cantidad) || 0);
    }, 0);
  const totalAListaRef = sumaA("lista");
  const totalAEfectivoRef = sumaA("efectivo");
  // Sólo tiene sentido ofrecerlo si algo del ticket es más barato en efectivo.
  const hayPrecioEfectivo = totalAListaRef - totalAEfectivoRef > 0.5;
  // Lo que pagaría todo en efectivo, ya con el descuento del ticket.
  const totalEfectivoNeto = Math.max(
    0,
    descTipo === "pct"
      ? totalAEfectivoRef * (1 - (Number(descValor) || 0) / 100)
      : totalAEfectivoRef - (Number(descValor) || 0),
  );
  const fraccionMixta = pagoMixto
    ? fraccionEfectivo(Number(valor1) || 0, totalEfectivoNeto)
    : 0;
  const lineasVista: LineaForm[] = pagoMixto
    ? lineas.map((l) => {
        const r = refDe(l);
        return {
          ...l,
          precio_tipo: "lista",
          precio: precioMixto(r.lista, r.efectivo, fraccionMixta),
        } as LineaForm;
      })
    : lineas;
  const lineasCalc = expandirLineas(lineasVista);
  const subtotal = lineasCalc.reduce((acc, l) => acc + subtotalLinea(l), 0);
  const descMonto =
    descTipo === "pct"
      ? subtotal * (Number(descValor) / 100)
      : Number(descValor) || 0;
  const total = Math.max(0, subtotal - descMonto); // neto de servicios/productos (antes de recargo)

  // Hay motivos donde el descuento lo pone el local y no le baja la comisión a
  // la empleada (publicidad, canje). El servidor ya lo aplica; acá hay que
  // repetirlo o el mostrador muestra la comisión en cero mientras cargan una
  // venta sin cargo y el número real recién aparece al guardar.
  const motivoIgnoraDesc =
    descMonto > 0 &&
    !!motivosDescuento.find((m) => m.id === descMotivoId)
      ?.comision_ignora_descuento;
  const descMontoComision = motivoIgnoraDesc ? 0 : descMonto;

  const comisionDe = (l: LineaForm) => {
    const comun = {
      comisionPct: Number(l.comision_pct) || 0,
      soportaDescuento: true,
      subtotal,
      descuentoMonto: descMontoComision,
    };
    if (l.tipo === "producto") {
      const p = productos.find((x) => x.id === l.insumo_id);
      const unitario = p?.precio_venta_efectivo;
      return comisionMontoServicio({
        ...comun,
        precioCobrado: subtotalLinea(l),
        // El precio de catálogo es unitario; el producto se vende por cantidad.
        precioEfectivoServicio:
          unitario != null ? unitario * (Number(l.cantidad) || 0) : undefined,
        esDePromo: false,
      });
    }
    const s = servicios.find((x) => x.id === l.servicio_id);
    const cant = Number(l.cantidad) || 0;
    const promo =
      l.promo_servicio_id && l.precio_tipo === "lista"
        ? promociones.find((p) => p.id === l.promo_servicio_id)
        : undefined;
    return comisionMontoServicio({
      ...comun,
      precioCobrado: (Number(l.precio) || 0) * cant,
      precioEfectivoServicio:
        s?.precio_efectivo != null ? s.precio_efectivo * cant : undefined,
      esDePromo: !!l.promo_servicio_id,
      factorPromoLista: promo
        ? factorPromoConPagoMixto(
            factorEfectivoSobreLista(promo.precio_efectivo, promo.precio_lista),
            fraccionMixta,
          )
        : undefined,
      soportaDescuento: l.soporta_descuento,
    });
  };
  const totalComisiones = lineasCalc.reduce((acc, l) => acc + comisionDe(l), 0);

  /** Lo que cobra cada una en una línea repartida, para mostrarlo en la línea. */
  const partesDe = (l: LineaForm): { a: number; b: number } | null => {
    if (l.tipo !== "servicio" || !l.reparto?.empleado_id) return null;
    const [a, b] = expandirLineas([l]);
    return { a: comisionDe(a), b: comisionDe(b) };
  };
  const paraElLocal = total - totalComisiones;

  // Cliente seleccionado y si admite cuenta corriente.
  const clienteSel = clientesList.find((c) => c.id === clienteId);
  const clienteTieneCc =
    !!medioCc && !!clienteSel?.cuenta_corriente_habilitada;
  // saldo_cc negativo = plata que la clienta dejó a cuenta.
  const saldoAFavorCliente =
    clienteTieneCc && clienteSel && clienteSel.saldo_cc < -0.01
      ? -clienteSel.saldo_cc
      : 0;
  const mp1EsCc = !!medioCc && mp1Id === medioCc.id;
  const mp2EsCc = !!medioCc && mp2Id === medioCc.id;
  const mp3EsCc = !!medioCc && mp3Id === medioCc.id;
  const usaCc = mp1EsCc || mp2EsCc || mp3EsCc;
  const montoFiado =
    (mp1EsCc ? Number(valor1) || 0 : 0) +
    (mp2EsCc ? Number(valor2) || 0 : 0) +
    (mp3EsCc ? Number(valor3) || 0 : 0);

  // Gift card: el medio "GIFT" tampoco cobra plata, descuenta el saldo de una
  // tarjeta ya vendida. Hay que decir cuál.
  const medioGift = mediosPago.find((m) => m.codigo === "GIFT");
  const mp1EsGift = !!medioGift && mp1Id === medioGift.id;
  const mp2EsGift = !!medioGift && mp2Id === medioGift.id;
  const mp3EsGift = !!medioGift && mp3Id === medioGift.id;
  const giftCard1 = giftCards.find((g) => g.id === giftCard1Id);
  const giftCard2 = giftCards.find((g) => g.id === giftCard2Id);
  const giftCard3 = giftCards.find((g) => g.id === giftCard3Id);

  // Recargo automático por medio de pago (ej. tarjeta de crédito).
  const mp1 = mediosPago.find((m) => m.id === mp1Id);
  const mp2 = mp2Id ? mediosPago.find((m) => m.id === mp2Id) : undefined;
  const mp3 = mp3Id ? mediosPago.find((m) => m.id === mp3Id) : undefined;
  // Cobro en moneda extranjera. Lo que se guarda siempre son PESOS: la caja,
  // las comisiones y los reportes son en pesos y no tiene sentido mezclarlos.
  // Lo que cambia es de dónde sale ese número — acá de dólares por cotización
  // en vez de tipearlo a mano, que es como lo venían haciendo con la
  // calculadora y sin que quedara registrado a qué cambio.
  const mp1Moneda = mp1 && mp1.moneda !== "ARS" ? mp1.moneda : null;
  const mp2Moneda = mp2 && mp2.moneda !== "ARS" ? mp2.moneda : null;
  const usaMonedaExtranjera = !!mp1Moneda || !!mp2Moneda;

  const recargo1 = (Number(valor1) || 0) * ((mp1?.recargo_pct ?? 0) / 100);
  const recargo2 = mp2 ? (Number(valor2) || 0) * ((mp2.recargo_pct ?? 0) / 100) : 0;
  const recargo3 = mp3 ? (Number(valor3) || 0) * ((mp3.recargo_pct ?? 0) / 100) : 0;
  const recargoTotal = recargo1 + recargo2 + recargo3;
  const totalACobrar = total + recargoTotal;

  const pagado =
    (Number(valor1) || 0) + (Number(valor2) || 0) + (mp3Id ? Number(valor3) || 0 : 0);
  const diff = total - pagado;
  const pagosOk = Math.abs(diff) < 0.01;

  // Medios sin cuenta asignada: la venta se registra pero la plata no impacta
  // en la caja del día, y hasta ahora eso pasaba en silencio. Fiado (CC) y gift
  // card quedan afuera: esos NO tienen que mover plata, es su comportamiento
  // correcto.
  const sinCuenta = [
    { mp: mp1, esCc: mp1EsCc, esGift: mp1EsGift, override: mp1CuentaId, monto: Number(valor1) || 0 },
    { mp: mp2, esCc: mp2EsCc, esGift: mp2EsGift, override: mp2CuentaId, monto: Number(valor2) || 0 },
    { mp: mp3, esCc: mp3EsCc, esGift: mp3EsGift, override: mp3CuentaId, monto: Number(valor3) || 0 },
  ]
    .filter((p) => p.mp && !p.esCc && !p.esGift && !p.mp.cuenta_id && !p.override && p.monto > 0)
    .map((p) => p.mp!.nombre);

  // Gift card: hay que haber elegido cuál, y no se puede cobrar más de lo que
  // le queda. La base lo frena igual con el UPDATE condicional, pero ahí ya se
  // perdió la carga entera; acá se ve antes de apretar Guardar.
  const giftFalta =
    (mp1EsGift && !giftCard1Id) ||
    (mp2EsGift && !giftCard2Id) ||
    (mp3EsGift && !giftCard3Id);
  // Por medio, en orden: el primero que no alcanza es el que se avisa al guardar.
  const giftCortas = [
    { g: giftCard1, monto: Number(valor1) || 0, medio: 1 },
    { g: giftCard2, monto: Number(valor2) || 0, medio: 2 },
    { g: giftCard3, monto: Number(valor3) || 0, medio: 3 },
  ].filter(
    (t): t is { g: GiftCard; monto: number; medio: number } =>
      !!t.g && t.monto > t.g.saldo + 0.005,
  );
  const giftSinSaldo = giftCortas.length > 0;
  const giftOk = !giftFalta && !giftSinSaldo;

  // El servidor ya lo exige, pero descubrirlo recién al apretar Guardar obliga
  // a volver a subir el formulario con la clienta esperando.
  const motivoFalta = descMonto > 0 && !descMotivoId;

  // Aviso (no bloquea): descuento manual + línea a precio efectivo = 20% + otro descuento.
  const hayLineaEfectivo = lineasVista.some((l) => l.precio_tipo === "efectivo");
  const avisoDobleDescuento = descMonto > 0 && hayLineaEfectivo;

  // Advertencia (no bloquea): promos en el carrito fuera de franja o vencidas.
  const promosEnCarrito = Array.from(
    new Set(
      lineas
        .filter(
          (l): l is LineaServicioForm =>
            l.tipo === "servicio" && !!l.promo_servicio_id,
        )
        .map((l) => l.promo_servicio_id as string),
    ),
  );
  const avisosPromo = promosEnCarrito
    .map((promoId) => {
      const promo = promociones.find((p) => p.id === promoId);
      if (!promo) return null;
      const { vigente, motivo } = estaVigente(
        promo,
        promoHorariosById[promoId] ?? [],
      );
      return vigente ? null : { nombre: promo.nombre, motivo: motivo ?? "" };
    })
    .filter((x): x is { nombre: string; motivo: string } => x !== null);

  // Comisiones por empleado en este ticket
  const comisionPorEmpleado = lineasCalc.reduce<
    Map<string, { nombre: string; total: number; lineas: number }>
  >((acc, l) => {
    if (!l.empleado_id) return acc;
    const emp = empleados.find((e) => e.id === l.empleado_id);
    if (!emp) return acc;
    const com = comisionDe(l);
    const cur = acc.get(emp.id) ?? { nombre: emp.nombre, total: 0, lineas: 0 };
    cur.total += com;
    cur.lineas += 1;
    acc.set(emp.id, cur);
    return acc;
  }, new Map());
  const repartoEmpleados = Array.from(comisionPorEmpleado.values()).sort(
    (a, b) => b.total - a.total,
  );

  // Cuando no hay mp2, valor1 = total automáticamente; con mp2 y sin mp3, el 2
  // se lleva el resto.
  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      if (!mp2Id) {
        setValor1(total);
        setValor2(0);
      } else if (!mp3Id) {
        setValor2(Math.max(0, total - (Number(valor1) || 0)));
      }
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [mp2Id, mp3Id, total, valor1]);

  // Con mp3, el resto se lo lleva el 3. Effect aparte porque es el único que
  // sigue a valor2: en el de arriba, seguirlo pisaría el importe que propone
  // la gift card del Medio 2 cuando no cubre todo.
  useEffect(() => {
    if (!mp2Id || !mp3Id) return;
    const timeoutId = window.setTimeout(() => {
      setValor3(
        Math.max(0, total - (Number(valor1) || 0) - (Number(valor2) || 0)),
      );
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [mp2Id, mp3Id, total, valor1, valor2]);

  // ----- Pago mixto y saldo a favor -----
  const medioTarjeta =
    mediosNormales.find((m) => m.codigo === "TARJ") ??
    mediosNormales.find((m) => /cr[eé]dito/i.test(m.nombre));

  function activarPagoMixto() {
    if (!medioTarjeta) return;
    // El Medio 1 es lo que paga a precio de efectivo: no puede ser la tarjeta,
    // ni la cuenta corriente o una gift card.
    if (mp1Id === medioTarjeta.id || mp1EsCc || mp1EsGift || !mp1Id) {
      setMp1Id(medioPorDefecto(efectivo, mediosNormales));
      setGiftCard1Id("");
    }
    setMp2Id(medioTarjeta.id);
    setGiftCard2Id("");
    quitarMedio3();
    setValor1(0);
    setPagoMixto(true);
  }

  function quitarPagoMixto() {
    setPagoMixto(false);
    setMp2Id("");
    setValor2(0);
    setGiftCard2Id("");
  }

  /**
   * Pone la plata a favor como Medio 1 (CC) y el resto en efectivo.
   *
   * YB, 21/12: "No me está dejando usar esa $ a favor que tiene cuando viene a
   * realizarse el servicio". Se podía, eligiendo CC al final de la lista, pero
   * el aviso solo lo decía en palabras y nadie lo encontró.
   */
  function usarSaldoAFavor() {
    if (!medioCc) return;
    setPagoMixto(false);
    quitarMedio3();
    setMp1Id(medioCc.id);
    setGiftCard1Id("");
    const usar = Math.min(saldoAFavorCliente, total);
    if (usar >= total - 0.005) {
      setMp2Id("");
      setValor2(0);
      setValor1(total);
      return;
    }
    setMp2Id(medioPorDefecto(efectivo, mediosNormales));
    setGiftCard2Id("");
    setValor1(usar);
    setValor2(total - usar);
  }

  // ----- Helpers de líneas -----
  function updateLinea(idx: number, patch: Partial<LineaForm>) {
    setLineas((prev) =>
      prev.map((l, i) => (i === idx ? ({ ...l, ...patch } as LineaForm) : l)),
    );
  }

  function handleServicioChange(idx: number, servicioId: string) {
    const l = lineas[idx];
    if (l.tipo !== "servicio") return;
    const s = servicios.find((x) => x.id === servicioId);
    if (!s) {
      updateLinea(idx, { servicio_id: "" });
      return;
    }
    const empleado = empleados.find((e) => e.id === l.empleado_id);
    updateLinea(idx, {
      servicio_id: servicioId,
      // Otro servicio, otra receta: la tintura elegida ya no corresponde.
      reemplazos: undefined,
      precio: l.precio_tipo === "efectivo" ? s.precio_efectivo : s.precio_lista,
      // La comisión la define solo el % del empleado (el servicio ya no aporta %).
      comision_pct: empleado?.porcentaje_default ?? 0,
    });
  }

  function handlePrecioTipoChange(idx: number, tipo: "lista" | "efectivo") {
    const l = lineas[idx];
    if (l.tipo !== "servicio") return;
    if (l.promo_servicio_id) {
      handlePrecioTipoPromo(l, tipo);
      return;
    }
    const s = servicios.find((x) => x.id === l.servicio_id);
    updateLinea(idx, {
      precio_tipo: tipo,
      precio: s ? (tipo === "efectivo" ? s.precio_efectivo : s.precio_lista) : l.precio,
    });
  }

  function handleEmpleadoChange(idx: number, empleadoId: string) {
    const l = lineas[idx];
    if (l.tipo !== "servicio") return;
    const e = empleados.find((x) => x.id === empleadoId);
    updateLinea(idx, {
      empleado_id: empleadoId,
      comision_pct: e?.porcentaje_default ?? l.comision_pct,
    });
  }

  function handleProductoChange(idx: number, insumoId: string) {
    const l = lineas[idx];
    if (l.tipo !== "producto") return;
    const p = productos.find((x) => x.id === insumoId);
    if (!p) {
      updateLinea(idx, { insumo_id: "" });
      return;
    }
    // Si el producto elegido no tiene precio efectivo, la línea vuelve a lista:
    // si no, quedaría marcada en "efectivo" cobrando el precio de lista.
    const tipo =
      l.precio_tipo === "efectivo" && p.precio_venta_efectivo != null
        ? "efectivo"
        : "lista";
    updateLinea(idx, {
      insumo_id: insumoId,
      precio_tipo: tipo,
      precio: precioProducto(p, tipo),
    });
  }

  function handlePrecioTipoProducto(idx: number, tipo: "lista" | "efectivo") {
    const l = lineas[idx];
    if (l.tipo !== "producto") return;
    const p = productos.find((x) => x.id === l.insumo_id);
    updateLinea(idx, {
      precio_tipo: tipo,
      precio: p ? precioProducto(p, tipo) : l.precio,
    });
  }

  function addLineaServicio() {
    setLineas((prev) => [...prev, newLineaServicio()]);
  }

  function addLineaProducto() {
    setLineas((prev) => [...prev, newLineaProducto()]);
  }

  /**
   * Una promo con tarjeta de crédito se cobra a precio de lista.
   *
   * Las líneas de promo tenían el precio de efectivo clavado y no había forma
   * de cambiarlo: "Cliente se hizo manos y pies semi > puse agregar promoción.
   * Quiere pagar con crédito. Precio es $50.000", y el ticket daba $40.000.
   * Se cambia el combo entero, no una línea: si no, la mitad quedaría a un
   * precio y la mitad al otro.
   */
  function handlePrecioTipoPromo(l: LineaServicioForm, tipo: "lista" | "efectivo") {
    const promo = promociones.find((p) => p.id === l.promo_servicio_id);
    if (!promo) return;
    const mismoCombo = (x: LineaForm): x is LineaServicioForm =>
      x.tipo === "servicio" &&
      x.promo_servicio_id === l.promo_servicio_id &&
      x.promo_grupo === l.promo_grupo;
    const precios = preciosPromo(promo, tipo);
    setLineas((prev) => {
      // Cada línea toma el precio de su componente; sin repetir, por si el
      // combo trae dos veces el mismo servicio.
      const pendientes = [...precios];
      return prev.map((x) => {
        if (!mismoCombo(x)) return x;
        const i = pendientes.findIndex((p) => p.servicio_id === x.servicio_id);
        if (i < 0) return { ...x, precio_tipo: tipo };
        const [p] = pendientes.splice(i, 1);
        return { ...x, precio_tipo: tipo, precio: p.precio };
      });
    });
  }

  // Agrega una promo: la explota en una línea de servicio por componente, con el
  // precio combo prorrateado (ver preciosPromo).
  function addPromo(promoId: string) {
    const promo = promociones.find((p) => p.id === promoId);
    if (!promo || promo.componentes.length === 0) return;
    const grupo = crypto.randomUUID();
    const nuevas: LineaServicioForm[] = preciosPromo(promo, "efectivo").map(
      ({ servicio_id, precio }) => ({
        tempId: crypto.randomUUID(),
        tipo: "servicio",
        servicio_id,
        empleado_id: "",
        precio,
        precio_tipo: "efectivo",
        cantidad: 1,
        comision_pct: 0, // la define el % del empleado al asignarlo a la línea
        soporta_descuento: true,
        promo_servicio_id: promo.id,
        promo_nombre: promo.nombre,
        promo_grupo: grupo,
      }),
    );
    setLineas((prev) => {
      // Si la única línea es una de servicio vacía inicial, la reemplazamos.
      const base =
        prev.length === 1 &&
        prev[0].tipo === "servicio" &&
        !prev[0].servicio_id
          ? []
          : prev;
      return [...base, ...nuevas];
    });
  }

  function removeLinea(idx: number) {
    setLineas((prev) => {
      if (prev.length <= 1) return prev;
      /**
       * De una promo se puede sacar un servicio suelto.
       *
       * Antes, tocar la cruz en cualquier parte de un combo lo sacaba entero:
       * la idea era que nadie se quedara con un servicio al precio rebajado del
       * combo sin haberlo comprado. Pero el salón deja usar los servicios de un
       * combo en días distintos —se vende como gift card y la clienta viene
       * cuando puede— y así no había forma de cargar media visita: "no me deja
       * rellenar solo 1 o eliminar 1".
       *
       * La línea que queda conserva SU parte del combo, que es el precio
       * correcto a cobrar hoy, y la comisión sale de esa parte. Las dos visitas
       * juntas suman el precio del combo, ni más ni menos.
       *
       * La protección vieja tampoco protegía: una línea de servicio normal
       * acepta cualquier precio, así que el servicio suelto a precio de combo
       * se podía cargar igual, a mano.
       */
      const next = prev.filter((_, i) => i !== idx);
      // Nunca dejar el ticket sin líneas.
      return next.length > 0 ? next : [newLineaServicio()];
    });
  }

  // Si un medio estaba en CC y el cliente ya no admite cuenta corriente, lo
  // reseteamos para no dejar una venta fiada a un cliente sin CC.
  function resetCcSiNoCorresponde(nuevoClienteId: string) {
    if (!medioCc) return;
    const nuevo = clientesList.find((c) => c.id === nuevoClienteId);
    if (nuevo?.cuenta_corriente_habilitada) return;
    if (mp1Id === medioCc.id) {
      setMp1Id(medioPorDefecto(efectivo, mediosNormales));
    }
    if (mp2Id === medioCc.id) {
      setMp2Id("");
      quitarMedio3();
    }
    if (mp3Id === medioCc.id) quitarMedio3();
  }

  function handleClienteChange(nuevoId: string) {
    setClienteId(nuevoId);
    resetCcSiNoCorresponde(nuevoId);
  }

  // ----- Submit -----
  function handleSubmit(formData: FormData) {
    // Ya se guardó y se está yendo a la venta: un segundo clic en ese hueco
    // —el botón vuelve a estar habilitado— la cargaba de nuevo. El servidor
    // también lo frena por envio_id; esto evita siquiera mandarla.
    if (pending || guardadaRef.current) return;
    setErrors({});
    setWarnings([]);

    // Los mismos controles que deshabilitan el botón Guardar, repetidos acá.
    //
    // No es redundante: un botón deshabilitado NO impide que el formulario se
    // envíe con la tecla Enter, y este formulario tiene una docena de campos
    // donde apretarla es natural. Por ese agujero la venta llegaba al servidor
    // sin gift card elegida, sin motivo de descuento o con la diferencia sin
    // cerrar, y la respuesta era un error escueto después de haber cargado
    // todo — que es como se perdió media tarde en el mostrador.
    if (!mp1Id) {
      setErrors({ mp1_id: ["Elegí con qué se cobra"] });
      notifyError("Elegí con qué se cobra");
      return;
    }
    // Cuál de los dos medios, y no "una gift card" a secas. El mensaje se
    // colgaba siempre del medio 1, así que cuando la que faltaba era la del
    // medio 2 el error aparecía al lado de una tarjeta YA elegida. Reportado
    // tal cual desde el mostrador: "me salta el error de que ponga la gc pero
    // si la estoy poniendo".
    if (mp1EsGift && !giftCard1Id) {
      setErrors({ gift_card_1_id: ["Elegí cuál"] });
      notifyError("Falta elegir la gift card del Medio 1");
      return;
    }
    if (mp2EsGift && !giftCard2Id) {
      setErrors({ gift_card_2_id: ["Elegí cuál"] });
      notifyError("Falta elegir la gift card del Medio 2");
      return;
    }
    if (mp3EsGift && !giftCard3Id) {
      setErrors({ gift_card_3_id: ["Elegí cuál"] });
      notifyError("Falta elegir la gift card del Medio 3");
      return;
    }
    if (giftSinSaldo) {
      // Con el saldo y lo que se le quiere cobrar: sin los dos números, quien
      // está en el mostrador no sabe cuánto tiene que mover al otro medio.
      const corta = giftCortas[0];
      notifyError(
        `A la gift card ${corta.g.codigo} le quedan ${formatARS(corta.g.saldo)} y en el Medio ${corta.medio} le estás cobrando ${formatARS(corta.monto)}`,
      );
      return;
    }
    if (motivoFalta) {
      setErrors({ descuento_motivo_id: ["Elegí un motivo para el descuento"] });
      notifyError("Elegí el motivo del descuento");
      return;
    }
    if (!pagosOk) {
      notifyError(
        `Lo cobrado no coincide con el total: ${formatARS(Math.abs(diff))} de diferencia`,
      );
      return;
    }

    // Validación cliente-side mínima
    const lineaInvalida = lineas.some((l) => {
      if (l.tipo === "servicio") return !l.servicio_id || !l.empleado_id;
      return !l.insumo_id || !(Number(l.cantidad) > 0);
    });
    // Un reparto a medio llenar guardaría el servicio entero a nombre de la
    // primera, que es justo lo que se quiso evitar al abrirlo.
    const repartoIncompleto = lineas.find(
      (l) => l.tipo === "servicio" && l.reparto && !l.reparto.empleado_id,
    );
    if (repartoIncompleto) {
      notifyError("Elegí con quién se reparte la comisión, o cerrá el reparto");
      return;
    }
    const repartoMismaPersona = lineas.find(
      (l) =>
        l.tipo === "servicio" &&
        l.reparto?.empleado_id &&
        l.reparto.empleado_id === l.empleado_id,
    );
    if (repartoMismaPersona) {
      notifyError("El reparto tiene dos veces a la misma persona");
      return;
    }
    if (lineaInvalida) {
      setErrors({
        lineas: [
          "Revisá las líneas: los servicios necesitan servicio + empleado y los productos necesitan producto + cantidad > 0",
        ],
      });
      notifyError("Revisá las líneas antes de guardar");
      return;
    }

    formData.set("sucursal_id", sucursalId);
    formData.set("cliente_id", clienteId);
    formData.set(
      "lineas",
      JSON.stringify(
        lineasCalc.map((l) => {
          if (l.tipo === "producto") {
            return {
              tipo: "producto" as const,
              insumo_id: l.insumo_id,
              cantidad: Number(l.cantidad) || 0,
              precio_efectivo: Number(l.precio) || 0,
              empleado_id: l.empleado_id || undefined,
              comision_pct: Number(l.comision_pct) || 0,
            };
          }
          return {
            tipo: "servicio" as const,
            servicio_id: l.servicio_id,
            empleado_id: l.empleado_id,
            precio_efectivo: Number(l.precio) || 0,
            cantidad: Number(l.cantidad) || 1,
            comision_pct: Number(l.comision_pct) || 0,
            soporta_descuento: l.soporta_descuento,
            promo_servicio_id: l.promo_servicio_id,
            precio_tipo: l.precio_tipo,
            reemplazos: l.reemplazos,
          };
        }),
      ),
    );
    formData.set("descuento_tipo", descTipo);
    formData.set("descuento_valor", String(Number(descValor) || 0));
    formData.set("descuento_motivo_id", descMonto > 0 ? descMotivoId : "");
    formData.set("mp1_id", mp1Id);
    formData.set("valor1", String(Number(valor1) || 0));
    formData.set(
      "mp1_cuenta_id",
      usaCuentaBanco(mp1) ? mp1CuentaId : "",
    );
    formData.set("gift_card_1_id", mp1EsGift ? giftCard1Id : "");
    if (mp2Id) {
      formData.set("mp2_id", mp2Id);
      formData.set("valor2", String(Number(valor2) || 0));
      formData.set(
        "mp2_cuenta_id",
        usaCuentaBanco(mp2) ? mp2CuentaId : "",
      );
      formData.set("gift_card_2_id", mp2EsGift ? giftCard2Id : "");
      if (mp3Id) {
        formData.set("mp3_id", mp3Id);
        formData.set("valor3", String(Number(valor3) || 0));
        formData.set(
          "mp3_cuenta_id",
          usaCuentaBanco(mp3) ? mp3CuentaId : "",
        );
        formData.set("gift_card_3_id", mp3EsGift ? giftCard3Id : "");
      }
    }
    formData.set("fecha", fechaVenta);
    formData.set("cotizacion", usaMonedaExtranjera ? String(cotizacion) : "");
    formData.set("fraccion_efectivo", pagoMixto ? String(fraccionMixta) : "");
    formData.set("observacion", observacion);
    formData.set("cliente_satisfecho", clienteSatisfecho ? "true" : "false");
    formData.set(
      "satisfaccion_nota",
      !clienteSatisfecho ? satisfaccionNota : "",
    );

    formData.set("envio_id", envioId);

    startTransition(async () => {
      const result = await createIngreso(formData);
      if (!result.ok) {
        setErrors(result.errors);
        notifyError("No se pudo guardar la venta");
        return;
      }
      guardadaRef.current = true;
      if (result.warnings) {
        setWarnings(result.warnings);
        setTimeout(() => {
          if (result.ingresoId) {
            persistFlashToast({
              type: "success",
              message: "Venta guardada con advertencias",
            });
            router.push(`/ventas/${result.ingresoId}`);
          }
        }, 1500);
        return;
      }
      if (result.ingresoId) {
        persistFlashToast({
          type: "success",
          message: "Venta guardada",
        });
        router.push(`/ventas/${result.ingresoId}`);
      }
    });
  }

  const empleadosActivos = empleados.filter((e) => e.activo);
  const serviciosActivos = servicios.filter((s) => s.activo);

  const nServicios = lineas.filter((l) => l.tipo === "servicio").length;
  const nProductos = lineas.filter((l) => l.tipo === "producto").length;

  return (
    <>
    <form
      // onSubmit y no action={handleSubmit}, a propósito.
      //
      // React resetea los campos del formulario cuando la función de `action`
      // termina. Como acá todo está controlado por estado, después de un error
      // el estado seguía diciendo "gift card" pero el <select> del DOM volvía a
      // su primera opción: la pantalla mostraba "EF — Efectivo" con el selector
      // de gift card abajo, y la tarjeta elegida en blanco. O sea que al error
      // se le sumaba perder lo cargado.
      //
      // El `action` no aportaba nada más: ningún campo tiene `name`, así que el
      // FormData que arma React llega vacío y lo completa handleSubmit entero
      // desde el estado.
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit(new FormData());
      }}
      // Enter no guarda la venta. En un formulario de una sola línea es cómodo;
      // acá, con una docena de campos donde se tabula y se tipean números, es
      // un disparo accidental que registra una venta a medio cargar. Guardar es
      // una decisión y se toma apretando el botón.
      //
      // Sólo se frena el Enter que viene de un <input>: los <textarea>, los
      // botones y los combos que ya lo manejaron (defaultPrevented) siguen
      // funcionando igual.
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.defaultPrevented) return;
        const el = e.target as HTMLElement;
        if (el.tagName === "INPUT" && (el as HTMLInputElement).type !== "submit") {
          e.preventDefault();
        }
      }}
      className="space-y-8"
    >
      {/* Header: cliente + sucursal info */}
      <section className="bg-card border border-border rounded-md p-5 space-y-4">
        <h2 className="text-xs uppercase tracking-widest text-muted-foreground">
          Datos del ticket
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5 sm:col-span-2">
            <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Cliente
            </label>
            <div className="flex gap-2">
              <ClienteCombobox
                clientes={clientesList}
                value={clienteId}
                onChange={handleClienteChange}
              />
              <button
                type="button"
                onClick={() => setShowNewCliente(true)}
                className="px-3 py-2 border border-border rounded-md text-xs uppercase tracking-wider hover:bg-cream transition-colors whitespace-nowrap"
              >
                + Nuevo
              </button>
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Sucursal
            </label>
            <div className="px-3 py-2 border border-border rounded-md bg-cream/40 text-sm">
              {sucursalNombre}
            </div>
          </div>
        </div>

        {/* Día de la venta. Arranca vacío = hoy, que es el 99% de las veces.
            Está para cargar un día que quedó sin registrar: si esas ventas se
            cargan con la fecha de hoy, se ensucian dos días en vez de
            arreglar uno. */}
        {!fechaVenta ? (
          <button
            type="button"
            onClick={() => setFechaVenta(sumarDiasYmd(hoyAr(), -1))}
            className="text-[11px] text-muted-foreground hover:text-ink underline underline-offset-2"
          >
            + Es de otro día
          </button>
        ) : (
          <div className="rounded-md border border-warning/40 bg-warning/10 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Venta de otro día
              </span>
              <button
                type="button"
                onClick={() => setFechaVenta("")}
                className="text-[11px] text-muted-foreground hover:text-destructive"
              >
                Es de hoy
              </button>
            </div>
            <FechaInput
              value={fechaVenta}
              max={hoyAr()}
              min={sumarDiasYmd(hoyAr(), -60)}
              onChange={(e) => setFechaVenta(e.target.value)}
              className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <p className="text-[10px] text-brown-700">
              La venta va a entrar en la caja de ese día, no en la de hoy. Esa
              caja tiene que estar abierta y sin cerrar.
            </p>
          </div>
        )}
      </section>

      {/* Líneas */}
      <section className="space-y-3">
        <div className="flex items-end justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-xs uppercase tracking-widest text-muted-foreground">
              Líneas del ticket
            </h2>
            {nServicios > 0 && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-sage-100 text-sage-800">
                <Scissors className="h-3 w-3 stroke-[1.5]" />
                {nServicios} servicio{nServicios !== 1 ? "s" : ""}
              </span>
            )}
            {nProductos > 0 && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-warning/10 text-brown-700">
                <Package className="h-3 w-3 stroke-[1.5]" />
                {nProductos} producto{nProductos !== 1 ? "s" : ""}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {promociones.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) addPromo(e.target.value);
                  e.currentTarget.value = "";
                }}
                title="Agregar una promoción (se explota en sus servicios)"
                className="inline-flex items-center rounded-md border border-sage-700 bg-sage-50 px-3 py-1.5 text-xs font-medium uppercase tracking-wider text-sage-700 hover:bg-sage-100 transition-colors"
              >
                <option value="">+ Agregar promo</option>
                {promociones.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nombre} · {formatARS(p.precio_efectivo)}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={addLineaServicio}
              className="inline-flex items-center gap-1.5 rounded-md bg-sage-700 px-3 py-1.5 text-xs font-medium uppercase tracking-wider text-white hover:bg-sage-900 transition-colors"
            >
              <Scissors className="h-3.5 w-3.5 stroke-[1.5]" />
              Agregar servicio
            </button>
            <button
              type="button"
              onClick={addLineaProducto}
              disabled={productos.length === 0}
              title={
                productos.length === 0
                  ? "No hay productos cargados como vendibles en stock"
                  : undefined
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-sage-700 px-3 py-1.5 text-xs font-medium uppercase tracking-wider text-sage-700 hover:bg-sage-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Package className="h-3.5 w-3.5 stroke-[1.5]" />
              Agregar producto
            </button>
          </div>
        </div>

        <div className="space-y-2">
          {lineasVista.map((l, idx) => (
            <div
              key={l.tempId}
              className={`bg-card border border-border rounded-md p-3 border-l-4 ${
                l.tipo === "servicio"
                  ? "border-l-sage-700"
                  : "border-l-amber-500"
              }`}
            >
              {l.tipo === "servicio" ? (
                <LineaServicioRow
                  linea={l}
                  servicios={serviciosActivos}
                  empleados={empleadosActivos}
                  comision={comisionDe(l)}
                  promoNombre={l.promo_nombre}
                  promo={promociones.find((p) => p.id === l.promo_servicio_id)}
                  locked={!!l.promo_servicio_id}
                  pagoMixto={pagoMixto}
                  onServicio={(id) => handleServicioChange(idx, id)}
                  onEmpleado={(id) => handleEmpleadoChange(idx, id)}
                  onPrecio={(v) => updateLinea(idx, { precio: v })}
                  onCantidad={(v) => updateLinea(idx, { cantidad: v })}
                  onPrecioTipo={(t) => handlePrecioTipoChange(idx, t)}
                  onComisionPct={(v) => updateLinea(idx, { comision_pct: v })}
                  onReparto={(r) => updateLinea(idx, { reparto: r })}
                  tinturas={tinturasPorServicio[l.servicio_id]}
                  onTintura={(recetaId, usadoId) =>
                    updateLinea(idx, {
                      reemplazos: { ...l.reemplazos, [recetaId]: usadoId },
                    })
                  }
                  partes={partesDe(l)}
                  onRemove={() => removeLinea(idx)}
                  removable={lineas.length > 1 || !!l.promo_servicio_id}
                />
              ) : (
                <LineaProductoRow
                  linea={l}
                  productos={productos}
                  pagoMixto={pagoMixto}
                  onProducto={(id) => handleProductoChange(idx, id)}
                  onCantidad={(v) => updateLinea(idx, { cantidad: v })}
                  onPrecio={(v) => updateLinea(idx, { precio: v })}
                  onPrecioTipo={(t) => handlePrecioTipoProducto(idx, t)}
                  empleados={empleadosActivos}
                  onEmpleado={(id) => updateLinea(idx, { empleado_id: id })}
                  onComisionPct={(v) => updateLinea(idx, { comision_pct: v })}
                  onRemove={() => removeLinea(idx)}
                  removable={lineas.length > 1}
                />
              )}
            </div>
          ))}
        </div>

        {errors.lineas && (
          <p className="text-xs text-destructive">{errors.lineas.join(", ")}</p>
        )}
      </section>

      {/* Resumen + descuento + pagos en grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Descuento */}
        <section className="bg-card border border-border rounded-md p-5 space-y-4">
          <h2 className="text-xs uppercase tracking-widest text-muted-foreground">
            Descuento
          </h2>
          {/* El motivo va PRIMERO y no último: es lo que la recepción sabe
              antes de tocar nada ("es un pack", "es descuento de familia"), y
              cada motivo define si el descuento se carga en pesos o en
              porcentaje. Antes el motivo recién aparecía después de tipear el
              valor, así que no podía ayudar: para cobrar una sesión de pack
              había que traducir "$10.000 menos" a "25%" de cabeza. */}
          {motivosDescuento.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No hay motivos cargados. Pedí a un administrador que los cree en
              Catálogos → Motivos de descuento.
            </p>
          ) : (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Motivo
              </label>
              <select
                value={descMotivoId}
                onChange={(e) => {
                  const id = e.target.value;
                  setDescMotivoId(id);
                  const preferido = motivosDescuento.find(
                    (m) => m.id === id,
                  )?.descuento_tipo_default;
                  // Se limpia el valor al cambiar de tipo: 10000 escrito como
                  // pesos no significa lo mismo leído como porcentaje.
                  if (preferido && preferido !== descTipo) {
                    setDescTipo(preferido);
                    setDescValor(0);
                  }
                }}
                className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">— Sin descuento —</option>
                {motivosDescuento.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nombre}
                  </option>
                ))}
              </select>
              {errors.descuento_motivo_id && (
                <p className="text-xs text-destructive">
                  {errors.descuento_motivo_id.join(", ")}
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Tipo
              </label>
              <select
                value={descTipo}
                onChange={(e) => {
                  setDescTipo(e.target.value as "pct" | "monto");
                  setDescValor(0);
                }}
                className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm"
              >
                <option value="pct">Porcentaje (%)</option>
                <option value="monto">Monto ($)</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Valor
              </label>
              {descTipo === "monto" ? (
                <CurrencyInput
                  value={descValor}
                  onChange={setDescValor}
                  min={0}
                  className="w-full px-3 py-2 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              ) : (
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={descValor}
                  onChange={(e) => setDescValor(Number(e.target.value))}
                  className="w-full px-3 py-2 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              )}
            </div>
          </div>
          {errors.descuento_valor && (
            <p className="text-xs text-destructive">
              {errors.descuento_valor.join(", ")}
            </p>
          )}
          {descMonto > 0 && (
            <p className="text-xs text-muted-foreground tabular-nums">
              Descuento aplicado: {formatARS(descMonto)}
              {descTipo === "monto" && subtotal > 0
                ? ` · ${((descMonto / subtotal) * 100).toFixed(1)}% del ticket`
                : ""}
              {" · queda en "}
              <strong className="text-foreground">{formatARS(total)}</strong>
            </p>
          )}
          {descMonto > 0 && !descMotivoId && (
            <p className="text-xs text-destructive">
              Elegí el motivo del descuento arriba.
            </p>
          )}
        </section>

        {/* Resumen / totales con reparto */}
        <section className="bg-cream/40 border border-border rounded-md p-5 space-y-3 text-sm">
          <h2 className="text-xs uppercase tracking-widest text-muted-foreground">
            Resumen y reparto
          </h2>

          <div className="space-y-1.5">
            <div className="flex justify-between tabular-nums">
              <span>Subtotal</span>
              <span>{formatARS(subtotal)}</span>
            </div>
            {descMonto > 0 && (
              <div className="flex justify-between tabular-nums text-muted-foreground">
                <span>Descuento</span>
                <span>− {formatARS(descMonto)}</span>
              </div>
            )}
            <div className="flex justify-between font-display text-2xl pt-2 border-t border-border tabular-nums">
              <span>Total</span>
              <span>{formatARS(total)}</span>
            </div>
          </div>

          {/* Reparto: empleados + local */}
          <div className="pt-3 border-t border-border space-y-1.5">
            <p className="text-xs uppercase tracking-wider text-muted-foreground mb-1">
              Reparto del ticket
            </p>

            {repartoEmpleados.length === 0 ? (
              <p className="text-xs text-muted-foreground italic">
                Asigná empleados a las líneas para ver el reparto.
              </p>
            ) : (
              repartoEmpleados.map((r) => (
                <div
                  key={r.nombre}
                  className="flex justify-between items-center tabular-nums text-sm"
                >
                  <span>
                    {r.nombre}
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      · {r.lineas} línea{r.lineas !== 1 ? "s" : ""}
                    </span>
                  </span>
                  <span style={{ color: "var(--sage-700)" }}>
                    {formatARS(r.total)}
                  </span>
                </div>
              ))
            )}

            <div
              className="flex justify-between items-center pt-2 mt-2 border-t border-border tabular-nums"
              style={{ borderTopStyle: "dashed" }}
            >
              <span className="text-xs uppercase tracking-wider font-medium">
                Para el local
              </span>
              <span
                className="font-display text-xl"
                style={{
                  color:
                    paraElLocal >= 0 ? "var(--ink)" : "var(--danger)",
                }}
              >
                {formatARS(paraElLocal)}
              </span>
            </div>

            {total > 0 && repartoEmpleados.length > 0 && (
              <p className="text-[10px] text-muted-foreground tabular-nums pt-1">
                Equipo {((totalComisiones / total) * 100).toFixed(0)}% · Local{" "}
                {((paraElLocal / total) * 100).toFixed(0)}%
              </p>
            )}
          </div>
        </section>
      </div>

      {/* Aviso: doble descuento (no bloquea) */}
      {avisoDobleDescuento && (
        <div
          className="border rounded-md p-4 flex items-start gap-3"
          style={{
            backgroundColor: "rgb(201 169 97 / 0.08)",
            borderColor: "var(--warning)",
          }}
        >
          <AlertTriangle
            className="h-5 w-5 stroke-[1.5] shrink-0"
            style={{ color: "var(--warning)" }}
          />
          <div className="space-y-0.5 text-sm">
            <p className="font-medium" style={{ color: "var(--warning)" }}>
              Cuidado: estás acumulando descuentos
            </p>
            <p className="text-xs text-muted-foreground">
              Hay líneas a precio <strong>Efectivo</strong> (que ya incluye el
              descuento del 20%) y además aplicaste un descuento manual. Revisá
              que no estés sumando los dos descuentos. Si el cliente tiene el
              descuento manual, las líneas deberían ir a precio de{" "}
              <strong>Lista</strong>.
            </p>
          </div>
        </div>
      )}

      {/* Aviso: promo fuera de franja / vencida (no bloquea) */}
      {avisosPromo.length > 0 && (
        <div
          className="border rounded-md p-4 flex items-start gap-3"
          style={{
            backgroundColor: "rgb(201 169 97 / 0.08)",
            borderColor: "var(--warning)",
          }}
        >
          <AlertTriangle
            className="h-5 w-5 stroke-[1.5] shrink-0"
            style={{ color: "var(--warning)" }}
          />
          <div className="space-y-0.5 text-sm">
            <p className="font-medium" style={{ color: "var(--warning)" }}>
              Promo fuera de vigencia
            </p>
            <ul className="text-xs text-muted-foreground list-disc pl-4 space-y-0.5">
              {avisosPromo.map((a) => (
                <li key={a.nombre}>
                  <strong>{a.nombre}</strong>: {a.motivo}. Podés vender igual.
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Pagos */}
      <section className="bg-card border border-border rounded-md p-5 space-y-4">
        <h2 className="text-xs uppercase tracking-widest text-muted-foreground">
          Medios de pago
        </h2>

        {/* La plata a favor no se descuenta sola: se cobra con el medio "CC",
            que genera el cargo que la consume. Si no se avisa acá, nadie se
            entera de que estaba. */}
        {sinCuenta.length > 0 && (
          <div className="rounded-md border border-warning/40 bg-warning/10 p-3">
            <p className="text-xs font-medium text-brown-900">
              {sinCuenta.join(" y ")}{" "}
              {sinCuenta.length > 1 ? "no tienen" : "no tiene"} cuenta asignada
            </p>
            <p className="mt-1 text-xs text-brown-700">
              La venta se va a guardar, pero{" "}
              <strong>esa plata no va a aparecer en la caja del día</strong>.
              Asignale una cuenta en Catálogos → Medios de pago.
            </p>
          </div>
        )}

        {saldoAFavorCliente > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sage-300 bg-sage-50 px-3 py-2 text-xs text-sage-900">
            <p>
              <strong>{clienteSel?.nombre}</strong> tiene{" "}
              <strong className="tabular-nums">
                {formatARS(saldoAFavorCliente)}
              </strong>{" "}
              a favor.{" "}
              {usaCc
                ? "Se usa con la parte cobrada con CC."
                : "Se usa cobrando esa parte con CC."}
            </p>
            {!usaCc && total > 0 && (
              <button
                type="button"
                onClick={usarSaldoAFavor}
                className="rounded-md bg-ink px-3 py-1.5 text-xs font-medium uppercase tracking-wider text-white hover:bg-ink/90"
              >
                Usar saldo a favor
              </button>
            )}
          </div>
        )}

        {/* Pago mixto: parte a precio de efectivo y parte a precio de lista.
            Pedido por YB el 21/12: antes había que hacer la cuenta a mano. */}
        {pagoMixto ? (
          <div className="space-y-1 rounded-md border border-sage-300 bg-sage-50 px-3 py-2 text-xs text-sage-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>
                <strong>Pago mixto.</strong> En <strong>Valor 1</strong> poné lo
                que paga en efectivo o transferencia: esa parte va a precio de
                efectivo. El resto va en el <strong>Medio 2</strong>, a precio
                de lista.
              </p>
              <button
                type="button"
                onClick={quitarPagoMixto}
                className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-ink"
              >
                Quitar pago mixto
              </button>
            </div>
            {(Number(valor1) || 0) > 0 && (
              <p className="tabular-nums">
                {formatARS(Number(valor1) || 0)} a precio de efectivo +{" "}
                {formatARS(Number(valor2) || 0)} a precio de lista ={" "}
                <strong>{formatARS(total)}</strong>
              </p>
            )}
            {(Number(valor1) || 0) > totalEfectivoNeto + 0.5 && (
              <p className="text-destructive">
                Con {formatARS(totalEfectivoNeto)} en efectivo ya paga todo: no
                hace falta pago mixto.
              </p>
            )}
          </div>
        ) : (
          hayPrecioEfectivo &&
          medioTarjeta &&
          !usaCc &&
          total > 0 && (
            <button
              type="button"
              onClick={activarPagoMixto}
              className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-ink"
            >
              + Paga una parte en efectivo y otra con tarjeta
            </button>
          )
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Medio 1
            </label>
            <select
              value={mp1Id}
              onChange={(e) => {
                setMp1Id(e.target.value);
                // Si deja de ser gift card, la tarjeta elegida no aplica más.
                if (!medioGift || e.target.value !== medioGift.id) setGiftCard1Id("");
              }}
              className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm"
              required
            >
              {/* Sólo cuando no se pudo elegir uno seguro por defecto: obliga a
                  decidir en vez de aplicar un recargo por descarte. */}
              {!mp1Id && <option value="">— Elegí cómo cobrás —</option>}
              {mediosNormales.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.codigo} — {m.nombre}
                  {m.recargo_pct > 0 ? ` (+${m.recargo_pct}%)` : ""}
                </option>
              ))}
              {clienteTieneCc && medioCc && (
                <option value={medioCc.id}>CC — Cuenta corriente</option>
              )}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Valor 1
            </label>
            <CurrencyInput
              value={valor1}
              min={0}
              onChange={(v) => {
                setValor1(v);
                if (mp2Id && !mp3Id) setValor2(Math.max(0, total - v));
              }}
              className="w-full px-3 py-2 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {recargo1 > 0 && (
              <p className="text-[10px] text-warning tabular-nums">
                + recargo {mp1?.recargo_pct}% = {formatARS(valor1 + recargo1)} a cobrar
              </p>
            )}
            {/* En moneda extranjera el campo de arriba sigue siendo pesos —es
                lo que se guarda— y acá abajo se escribe lo que la clienta
                entregó. Al revés seria peor: el importe en dolares cambiaria
                de valor solo si alguien toca la cotizacion despues. */}
            {mp1Moneda && (
              <p className="text-[10px] text-muted-foreground tabular-nums">
                {valor1 > 0 && cotizacion > 0
                  ? `= ${(valor1 / cotizacion).toFixed(2)} ${mp1Moneda} a $${cotizacion}`
                  : `Poné los ${mp1Moneda} abajo y se calculan los pesos.`}
              </p>
            )}
          </div>
        </div>

        {/* Conversión. Vive fuera de los medios porque la cotización es una
            sola para el ticket: nadie paga con dólares a dos cambios distintos
            en la misma venta. */}
        {usaMonedaExtranjera && (
          <div className="rounded-md border border-border bg-cream/30 p-3 space-y-2">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
              Cobro en {mp1Moneda ?? mp2Moneda}
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
              <div className="space-y-1">
                <label className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                  Cuántos {mp1Moneda ?? mp2Moneda}
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={moneda > 0 ? moneda : ""}
                  onChange={(e) => {
                    const v = Number(e.target.value) || 0;
                    setMoneda(v);
                    const pesos = Math.round(v * cotizacion);
                    if (cotizacion > 0) {
                      if (mp1Moneda) {
                        setValor1(pesos);
                        if (mp2Id && !mp3Id) setValor2(Math.max(0, total - pesos));
                      } else setValor2(pesos);
                    }
                  }}
                  className="w-full px-3 py-2 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                  Cotización
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={cotizacion > 0 ? cotizacion : ""}
                  onChange={(e) => {
                    const c = Number(e.target.value) || 0;
                    setCotizacion(c);
                    const pesos = Math.round(moneda * c);
                    if (moneda > 0) {
                      if (mp1Moneda) {
                        setValor1(pesos);
                        if (mp2Id && !mp3Id) setValor2(Math.max(0, total - pesos));
                      } else setValor2(pesos);
                    }
                  }}
                  className="w-full px-3 py-2 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <p className="text-sm tabular-nums pb-2">
                = <strong>{formatARS(Math.round(moneda * cotizacion))}</strong>
              </p>
            </div>
            <p className="text-[10px] text-muted-foreground">
              Se guarda el importe en pesos y queda anotada la cotización que
              usaste, para poder explicarlo después.
            </p>
          </div>
        )}

        {usaCuentaBanco(mp1) && (
          <BancoSelector
            cuentas={cuentasBanco}
            value={mp1CuentaId}
            onChange={setMp1CuentaId}
            label="Cuenta de cobro (Medio 1)"
          />
        )}

        {mp1EsGift && (
          <GiftCardSelector
            label="Gift card (Medio 1)"
            giftCards={giftCards}
            value={giftCard1Id}
            error={errors.gift_card_1_id}
            clienteNombre={clienteSel?.nombre}
            onChange={(id) => {
              setGiftCard1Id(id);
              // Se propone lo máximo que cubre la tarjeta: si no alcanza para
              // todo, el resto queda para el medio 2.
              const g = giftCards.find((x) => x.id === id);
              if (g) {
                const aplica = Math.min(g.saldo, total);
                setValor1(aplica);
                if (mp2Id && !mp3Id) setValor2(Math.max(0, total - aplica));
              }
            }}
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Medio 2 (opcional)
            </label>
            <select
              value={mp2Id}
              onChange={(e) => {
                const v = e.target.value;
                setMp2Id(v);
                if (!medioGift || v !== medioGift.id) setGiftCard2Id("");
                if (!v) {
                  setPagoMixto(false);
                  setValor1(total);
                  setValor2(0);
                  quitarMedio3();
                } else if (!mp3Id) {
                  setValor2(Math.max(0, total - (Number(valor1) || 0)));
                }
              }}
              className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm"
            >
              <option value="">— Ninguno —</option>
              {/* El mismo medio dos veces no tiene sentido, salvo gift card:
                  son dos tarjetas distintas, cada una con su saldo. YB tenía
                  una clienta pagando con dos y no podía cargar la venta. */}
              {mediosNormales
                .filter((m) => m.id !== mp1Id || (mp1EsGift && m.codigo === "GIFT"))
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.codigo} — {m.nombre}
                  </option>
                ))}
              {clienteTieneCc && medioCc && !mp1EsCc && (
                <option value={medioCc.id}>CC — Cuenta corriente</option>
              )}
            </select>
          </div>
          {mp2Id && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Valor 2
              </label>
              <CurrencyInput
                value={valor2}
                min={0}
                disabled={pagoMixto}
                onChange={(v) => {
                  setValor2(v);
                  // Con Medio 3, la diferencia la absorbe el 3 (ver el effect).
                  if (!mp3Id) setValor1(Math.max(0, total - v));
                }}
                className="w-full px-3 py-2 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
              {recargo2 > 0 && (
                <p className="text-[10px] text-warning tabular-nums">
                  + recargo {mp2?.recargo_pct}% = {formatARS(valor2 + recargo2)} a cobrar
                </p>
              )}
            </div>
          )}
        </div>

        {mp2Id && usaCuentaBanco(mp2) && (
          <BancoSelector
            cuentas={cuentasBanco}
            value={mp2CuentaId}
            onChange={setMp2CuentaId}
            label="Cuenta de cobro (Medio 2)"
          />
        )}

        {mp2EsGift && (
          <GiftCardSelector
            label="Gift card (Medio 2)"
            giftCards={giftCards.filter((g) => g.id !== giftCard1Id && g.id !== giftCard3Id)}
            clienteNombre={clienteSel?.nombre}
            value={giftCard2Id}
            error={errors.gift_card_2_id}
            onChange={(id) => {
              setGiftCard2Id(id);
              const g = giftCards.find((x) => x.id === id);
              if (g) {
                const aplica = Math.min(g.saldo, Math.max(0, total - (Number(valor1) || 0)));
                setValor2(aplica);
              }
            }}
          />
        )}

        {/* Medio 3: sólo con un Medio 2 elegido, y se lleva lo que falte.
            Lo pidió YB el 03/11/2026: dos gift cards y el resto por
            transferencia no entraban en dos medios y partían la venta en dos.
            Es función paga: sólo aparece si la sucursal lo tiene prendido
            (sucursales.medio3_habilitado, ver drizzle/0075).
            Moneda extranjera no se ofrece acá: la cotización es una por
            ticket y la conversión de arriba completa el Medio 1 o el 2. */}
        {medio3Habilitado && mp2Id && !pagoMixto && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Medio 3 (opcional)
                </label>
                <select
                  value={mp3Id}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) {
                      quitarMedio3();
                      // Sin Medio 3 vuelve a cerrar el 2.
                      setValor2(Math.max(0, total - (Number(valor1) || 0)));
                      return;
                    }
                    setMp3Id(v);
                    if (!medioGift || v !== medioGift.id) setGiftCard3Id("");
                  }}
                  className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm"
                >
                  <option value="">— Ninguno —</option>
                  {/* Como en el Medio 2: el mismo medio dos veces no, salvo
                      gift card, que son tarjetas distintas. */}
                  {mediosNormales
                    .filter(
                      (m) =>
                        m.moneda === "ARS" &&
                        (m.codigo === "GIFT" || (m.id !== mp1Id && m.id !== mp2Id)),
                    )
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.codigo} — {m.nombre}
                      </option>
                    ))}
                  {clienteTieneCc && medioCc && !mp1EsCc && !mp2EsCc && (
                    <option value={medioCc.id}>CC — Cuenta corriente</option>
                  )}
                </select>
                {errors.mp3_id && (
                  <p className="text-xs text-destructive">{errors.mp3_id.join(", ")}</p>
                )}
              </div>
              {mp3Id && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Valor 3
                  </label>
                  <CurrencyInput
                    value={valor3}
                    min={0}
                    onChange={(v) => {
                      setValor3(v);
                      setValor2(Math.max(0, total - (Number(valor1) || 0) - v));
                    }}
                    className="w-full px-3 py-2 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                  {recargo3 > 0 && (
                    <p className="text-[10px] text-warning tabular-nums">
                      + recargo {mp3?.recargo_pct}% = {formatARS(valor3 + recargo3)} a cobrar
                    </p>
                  )}
                </div>
              )}
            </div>

            {mp3Id && usaCuentaBanco(mp3) && (
              <BancoSelector
                cuentas={cuentasBanco}
                value={mp3CuentaId}
                onChange={setMp3CuentaId}
                label="Cuenta de cobro (Medio 3)"
              />
            )}

            {mp3EsGift && (
              <GiftCardSelector
                label="Gift card (Medio 3)"
                giftCards={giftCards.filter(
                  (g) => g.id !== giftCard1Id && g.id !== giftCard2Id,
                )}
                clienteNombre={clienteSel?.nombre}
                value={giftCard3Id}
                error={errors.gift_card_3_id}
                onChange={(id) => {
                  setGiftCard3Id(id);
                  const g = giftCards.find((x) => x.id === id);
                  if (g) {
                    // Si la tarjeta no cubre el resto, lo que falta vuelve al
                    // Medio 2, igual que al escribir el Valor 3 a mano.
                    const resto = Math.max(
                      0,
                      total - (Number(valor1) || 0) - (Number(valor2) || 0),
                    );
                    const aplica = Math.min(g.saldo, resto);
                    setValor3(aplica);
                    setValor2(Math.max(0, total - (Number(valor1) || 0) - aplica));
                  }
                }}
              />
            )}
          </>
        )}

        <div className="flex items-center justify-between pt-3 border-t border-border text-sm tabular-nums">
          <span className="text-muted-foreground">Pagado · Total · Diferencia</span>
          <span>
            {formatARS(pagado)} · {formatARS(total)} ·{" "}
            <span
              style={{
                color: pagosOk
                  ? "var(--sage-700)"
                  : "var(--danger)",
              }}
            >
              {formatARS(diff)}
            </span>
          </span>
        </div>
        {recargoTotal > 0 && (
          <div className="flex items-center justify-between text-sm tabular-nums">
            <span className="text-warning uppercase tracking-wider text-xs">
              Recargo · Total a cobrar
            </span>
            <span className="text-warning">
              + {formatARS(recargoTotal)} ·{" "}
              <span className="font-display text-lg text-foreground">
                {formatARS(totalACobrar)}
              </span>
            </span>
          </div>
        )}
        {errors.valor1 && (
          <p className="text-xs text-destructive">{errors.valor1.join(", ")}</p>
        )}

        {usaCc && montoFiado > 0 && (
          <div
            className="border rounded-md p-3 flex items-start gap-2.5 text-sm"
            style={{
              backgroundColor: "rgb(201 169 97 / 0.08)",
              borderColor: "var(--warning)",
            }}
          >
            <CreditCard
              className="h-4 w-4 stroke-[1.5] shrink-0 mt-0.5"
              style={{ color: "var(--warning)" }}
            />
            {saldoAFavorCliente > 0 ? (
              <p className="text-xs">
                Se descuentan{" "}
                <strong className="tabular-nums">
                  {formatARS(Math.min(montoFiado, saldoAFavorCliente))}
                </strong>{" "}
                del saldo a favor de{" "}
                <strong>{clienteSel?.nombre ?? "el cliente"}</strong>
                {montoFiado > saldoAFavorCliente + 0.005 ? (
                  <>
                    {" "}y quedan{" "}
                    <strong className="tabular-nums">
                      {formatARS(montoFiado - saldoAFavorCliente)}
                    </strong>{" "}
                    de deuda en su cuenta corriente.
                  </>
                ) : (
                  "."
                )}
              </p>
            ) : (
              <p className="text-xs">
                Se generará una deuda de{" "}
                <strong className="tabular-nums">{formatARS(montoFiado)}</strong> en
                la cuenta corriente de{" "}
                <strong>{clienteSel?.nombre ?? "el cliente"}</strong>. Esta parte no
                entra a bancos hasta que se salde.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Observación */}
      <section className="space-y-1.5">
        <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Observación
        </label>
        <textarea
          value={observacion}
          onChange={(e) => setObservacion(e.target.value)}
          rows={2}
          className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        />
      </section>

      {/* Satisfacción del cliente */}
      <section className="bg-card border border-border rounded-md p-5 space-y-3">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={clienteSatisfecho}
            onChange={(e) => setClienteSatisfecho(e.target.checked)}
            className="h-4 w-4 rounded border-border accent-sage-500"
          />
          <span>El cliente quedó satisfecho</span>
        </label>
        {!clienteSatisfecho && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Motivo (opcional)
            </label>
            <textarea
              value={satisfaccionNota}
              onChange={(e) => setSatisfaccionNota(e.target.value)}
              rows={2}
              placeholder="Ej. disconforme con el color; hubo que repasar y se usó más insumo…"
              className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
        )}
      </section>

      {/* Warnings de stock */}
      {warnings.length > 0 && (
        <div
          className="border rounded-md p-4 flex items-start gap-3"
          style={{
            backgroundColor: "rgb(201 169 97 / 0.08)",
            borderColor: "var(--warning)",
          }}
        >
          <AlertTriangle
            className="h-5 w-5 stroke-[1.5] shrink-0"
            style={{ color: "var(--warning)" }}
          />
          <div className="space-y-1 text-sm">
            <p className="font-medium" style={{ color: "var(--warning)" }}>
              Venta guardada con advertencias de stock
            </p>
            <ul className="text-xs text-muted-foreground list-disc pl-4 space-y-0.5">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground pt-1">
              Redirigiendo al detalle…
            </p>
          </div>
        </div>
      )}

      {/* Errores globales / cualquier error no mostrado inline */}
      {Object.keys(errors).length > 0 && (
        <div className="bg-destructive/10 border border-destructive rounded-md p-4 text-sm text-destructive space-y-1">
          <p className="font-medium">No se pudo guardar la venta:</p>
          <ul className="list-disc pl-4 space-y-0.5">
            {Object.entries(errors).flatMap(([campo, msgs]) =>
              (msgs ?? []).map((m, i) => (
                <li key={`${campo}-${i}`}>{m}</li>
              )),
            )}
          </ul>
        </div>
      )}

      {/* Acciones */}
      <div className="flex items-center gap-3 pt-2">
        <LoadingButton
          type="submit"
          pending={pending}
          pendingLabel="Guardando..."
          disabled={
            !pagosOk ||
            !giftOk ||
            motivoFalta ||
            !mp1Id ||
            lineas.length === 0 ||
            pending
          }
          className="rounded-md bg-primary px-6 py-2.5 text-sm font-medium uppercase tracking-wider text-primary-foreground transition-colors hover:bg-brown-700 disabled:cursor-not-allowed"
        >
          Guardar venta
        </LoadingButton>
        {!pending && !pagosOk && (
          <span className="text-xs text-destructive">
            La suma de pagos no coincide con el total ({formatARS(diff)} de
            diferencia).
          </span>
        )}
        {!pending && pagosOk && giftFalta && (
          <span className="text-xs text-destructive">
            Elegí qué gift card se está canjeando.
          </span>
        )}
        {!pending && pagosOk && !giftFalta && giftSinSaldo && (
          <span className="text-xs text-destructive">
            La gift card no tiene saldo suficiente para ese monto.
          </span>
        )}
        <Link
          href="/ventas"
          className="px-4 py-2.5 rounded-md text-sm font-medium border border-border hover:bg-cream transition-colors"
        >
          Cancelar
        </Link>
      </div>
    </form>

    {showNewCliente && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        onClick={() => !newClienteSaving && setShowNewCliente(false)}
      >
        <div
          className="bg-card border border-border rounded-md shadow-lg w-full max-w-md p-6 space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between">
            <h3 className="font-display text-lg tracking-[0.15em] uppercase">
              Nuevo cliente
            </h3>
            <button
              type="button"
              onClick={() => setShowNewCliente(false)}
              disabled={newClienteSaving}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4 stroke-[1.5]" />
            </button>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Nombre *
              </label>
              <input
                ref={newClienteNombreRef}
                type="text"
                value={newClienteNombre}
                onChange={(e) => setNewClienteNombre(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleCreateCliente();
                  }
                }}
                className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Teléfono
              </label>
              <input
                type="tel"
                value={newClienteTel}
                onChange={(e) => setNewClienteTel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleCreateCliente();
                  }
                }}
                className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>

          {newClienteError && (
            <p className="text-xs text-destructive">{newClienteError}</p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowNewCliente(false)}
              disabled={newClienteSaving}
              className="px-4 py-2 rounded-md text-sm font-medium border border-border hover:bg-cream transition-colors"
            >
              Cancelar
            </button>
            <LoadingButton
              type="button"
              onClick={handleCreateCliente}
              pending={newClienteSaving}
              pendingLabel="Guardando..."
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium uppercase tracking-wider text-primary-foreground transition-colors hover:bg-brown-700"
            >
              Crear
            </LoadingButton>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

function LineaServicioRow({
  linea,
  servicios,
  empleados,
  comision,
  promoNombre,
  promo,
  locked,
  pagoMixto = false,
  onServicio,
  onEmpleado,
  onPrecio,
  onCantidad,
  onPrecioTipo,
  onComisionPct,
  onReparto,
  tinturas,
  onTintura,
  partes,
  onRemove,
  removable,
}: {
  linea: LineaServicioForm;
  servicios: Servicio[];
  empleados: Empleado[];
  comision: number;
  promoNombre?: string;
  /** La promo de la línea, para ofrecer su precio de lista y de efectivo. */
  promo?: Promocion;
  locked: boolean;
  /** Con pago mixto el precio lo calcula la venta: no se edita la línea. */
  pagoMixto?: boolean;
  onServicio: (id: string) => void;
  onEmpleado: (id: string) => void;
  onPrecio: (v: number) => void;
  onCantidad: (v: number) => void;
  onPrecioTipo: (t: "lista" | "efectivo") => void;
  onComisionPct: (v: number) => void;
  onReparto: (r: LineaServicioForm["reparto"]) => void;
  /** Las tinturas de la receta que se pueden cambiar. */
  tinturas?: TinturaElegible[];
  onTintura: (insumoRecetaId: string, insumoUsadoId: string) => void;
  /** Comisión de cada una, ya calculada por el padre sobre la línea partida. */
  partes: { a: number; b: number } | null;
  onRemove: () => void;
  removable: boolean;
}) {
  const servicio = servicios.find((s) => s.id === linea.servicio_id);
  return (
    <div className="space-y-2">
      {promoNombre && (
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-ink text-white">
          <Tags className="h-3 w-3 stroke-[1.5]" />
          Promo · {promoNombre}
        </span>
      )}
      <div className="grid grid-cols-12 gap-2 items-start">
        <div className="col-span-12 sm:col-span-2 flex items-center">
          <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold uppercase tracking-wider px-2 py-1 rounded bg-sage-100 text-sage-800 ring-1 ring-inset ring-sage-700/30">
            <Scissors className="h-3.5 w-3.5 stroke-[1.5]" />
            Servicio
          </span>
        </div>
        <div className="col-span-12 sm:col-span-3">
          {locked ? (
            <div className="w-full px-2 py-1.5 border border-border rounded-md bg-cream/40 text-sm truncate">
              {servicio?.nombre ?? "Servicio de promo"}
            </div>
          ) : (
            /* Buscar tipeando, no leer 133 renglones ordenados por rubro.
               Pedido así por el salón mirando este mismo desplegable. */
            <BuscadorServicio
              servicios={servicios}
              value={linea.servicio_id}
              onChange={onServicio}
            />
          )}
        </div>
        <div className="col-span-12 sm:col-span-2">
          <select
            value={linea.empleado_id}
            onChange={(e) => onEmpleado(e.target.value)}
            className="w-full px-2 py-1.5 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">— Empleado —</option>
            {empleados.map((e) => (
              <option key={e.id} value={e.id}>
                {e.nombre}
              </option>
            ))}
          </select>
        </div>
        {/* Cantidad: una madre con cinco hijas son cinco cortes iguales, y
            cargarlos como cinco líneas es perder tiempo en el mostrador. En las
            líneas de promo no se toca: la promo define qué incluye. */}
        <div className="col-span-3 sm:col-span-1">
          {locked ? (
            <div className="w-full px-2 py-1.5 text-center tabular-nums border border-border rounded-md bg-cream/40 text-sm">
              1
            </div>
          ) : (
            <input
              type="number"
              min="1"
              step="1"
              value={linea.cantidad}
              onChange={(e) => onCantidad(Math.max(1, Number(e.target.value) || 1))}
              aria-label="Cantidad"
              title="Cuántas veces este mismo servicio"
              className="w-full px-2 py-1.5 text-center tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          )}
        </div>
        <div className="col-span-6 sm:col-span-2">
          {locked || pagoMixto ? (
            <div
              className="w-full px-2 py-1.5 text-right tabular-nums border border-border rounded-md bg-cream/40 text-sm"
              title={
                pagoMixto
                  ? "Pago mixto: el precio sale de cuánto paga en efectivo"
                  : "El precio lo define la promo"
              }
            >
              {formatARS(linea.precio)}
            </div>
          ) : (
            <>
              <CurrencyInput
                value={linea.precio}
                onChange={onPrecio}
                min={0}
                className="w-full px-2 py-1.5 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
              {/* Con cantidad 1 el precio ES el subtotal y repetirlo es ruido;
                  con más de uno hay que ver cuánto suma la línea. */}
              {linea.cantidad > 1 && (
                <p className="mt-0.5 text-right text-[10px] text-muted-foreground tabular-nums">
                  × {linea.cantidad} = {formatARS(linea.precio * linea.cantidad)}
                </p>
              )}
            </>
          )}
        </div>
        <div className="col-span-5 sm:col-span-1 text-right tabular-nums text-sm self-center">
          <span
            style={{
              color: comision > 0 ? "var(--sage-700)" : "var(--muted-foreground)",
              fontWeight: comision > 0 ? 500 : 400,
            }}
          >
            {formatARS(comision)}
          </span>
          {/* El porcentaje se edita acá mismo. Arranca en el de la ficha, que
              es el caso normal, pero hay excepciones por línea: "cómo ingreso
              una venta de Valen que en vez del 30% es del 40% porque es
              clienta de ella". Antes sólo se podía en los productos, y en un
              servicio había que guardar la venta y corregirla después. */}
          {linea.servicio_id && linea.empleado_id && (
            <div className="mt-0.5 flex items-center justify-end gap-1">
              <input
                type="number"
                step="0.5"
                min="0"
                max="100"
                value={linea.comision_pct}
                onChange={(e) => onComisionPct(Number(e.target.value) || 0)}
                aria-label="Porcentaje de comisión"
                className="w-12 rounded-md border border-border bg-card px-1 py-0.5 text-right text-[11px] tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <span className="text-[10px] text-muted-foreground">%</span>
            </div>
          )}
          {linea.servicio_id && !linea.empleado_id && (
            <p className="text-[10px] text-muted-foreground">
              {linea.comision_pct || 0}%
            </p>
          )}
        </div>
        <div className="col-span-1 self-center text-center">
          <button
            type="button"
            onClick={onRemove}
            disabled={!removable}
            className="text-muted-foreground hover:text-destructive disabled:opacity-30 transition-colors"
            title="Quitar línea"
          >
            <X className="h-4 w-4 stroke-[1.5]" />
          </button>
        </div>
      </div>

      {/* La tintura que se usó. Arranca en la de la receta; si fue otra del
          mismo grupo (Igora en un color L'Oréal), se descuenta esa. */}
      {tinturas && tinturas.length > 0 && (
        <div className="grid grid-cols-12 gap-2">
          <div className="col-span-12 sm:col-start-3 sm:col-span-9 flex flex-wrap items-center gap-x-4 gap-y-2">
            {tinturas.map((t) => (
              <label key={t.insumo_receta_id} className="flex items-center gap-2">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                  Tintura usada
                </span>
                <select
                  value={linea.reemplazos?.[t.insumo_receta_id] ?? t.insumo_receta_id}
                  onChange={(e) => onTintura(t.insumo_receta_id, e.target.value)}
                  className="px-2 py-1 border border-border rounded-md bg-card text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {t.opciones.map((o, i) => (
                    <option key={o.id} value={o.id}>
                      {o.nombre}
                      {i === 0 ? " (receta)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </div>
      )}

      {/* En líneas de promo el precio es fijo (lo define la promo). */}
      {locked && (
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground sm:pl-[16.67%]">
          Precio fijo por promo · prorrateado del precio combo
        </p>
      )}

      {/* En una promo, lista o efectivo cambia el combo entero: los precios
          que se muestran son los del combo, no los de esta línea. */}
      {locked && promo && !pagoMixto && (
        <div className="grid grid-cols-12 gap-2">
          <div className="col-span-12 sm:col-start-3 sm:col-span-6 flex items-center gap-2">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground whitespace-nowrap">
              Precio combo
            </span>
            <div className="inline-flex rounded-md border border-border overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => onPrecioTipo("lista")}
                className={`px-2.5 py-1 transition-colors ${
                  linea.precio_tipo === "lista"
                    ? "bg-ink text-white"
                    : "bg-card hover:bg-cream"
                }`}
              >
                Lista · {formatARS(promo.precio_lista)}
              </button>
              <button
                type="button"
                onClick={() => onPrecioTipo("efectivo")}
                className={`px-2.5 py-1 border-l border-border transition-colors ${
                  linea.precio_tipo === "efectivo"
                    ? "bg-ink text-white"
                    : "bg-card hover:bg-cream"
                }`}
              >
                Efectivo · {formatARS(promo.precio_efectivo)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Controles de precio y comisión por descuento */}
      {linea.servicio_id && !locked && !pagoMixto && (
        <div className="grid grid-cols-12 gap-2">
          <div className="col-span-12 sm:col-start-3 sm:col-span-4 flex items-center gap-2">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground whitespace-nowrap">
              Precio
            </span>
            <div className="inline-flex rounded-md border border-border overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => onPrecioTipo("lista")}
                className={`px-2.5 py-1 transition-colors ${
                  linea.precio_tipo === "lista"
                    ? "bg-ink text-white"
                    : "bg-card hover:bg-cream"
                }`}
              >
                Lista
                {servicio ? ` · ${formatARS(servicio.precio_lista)}` : ""}
              </button>
              <button
                type="button"
                onClick={() => onPrecioTipo("efectivo")}
                className={`px-2.5 py-1 border-l border-border transition-colors ${
                  linea.precio_tipo === "efectivo"
                    ? "bg-ink text-white"
                    : "bg-card hover:bg-cream"
                }`}
              >
                Efectivo
                {servicio ? ` · ${formatARS(servicio.precio_efectivo)}` : ""}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reparto de comisión entre dos personas.
          No se ofrece en las líneas de promo: ahí el precio lo fija la promo y
          la línea no se puede partir sin romperlo. */}
      {!locked && linea.servicio_id && (
        <div className="pl-1">
          {!linea.reparto ? (
            <button
              type="button"
              onClick={() => onReparto({ empleado_id: "", parte: 50 })}
              className="text-[11px] text-muted-foreground hover:text-ink underline underline-offset-2"
            >
              + Lo hicieron dos
            </button>
          ) : (
            <div className="rounded-md border border-border bg-cream/30 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Comisión repartida
                </span>
                <button
                  type="button"
                  onClick={() => onReparto(undefined)}
                  className="text-[11px] text-muted-foreground hover:text-destructive"
                >
                  Quitar
                </button>
              </div>
              <div className="grid grid-cols-12 gap-2 items-center">
                <select
                  value={linea.reparto.empleado_id}
                  onChange={(e) =>
                    onReparto({ ...linea.reparto!, empleado_id: e.target.value })
                  }
                  className="col-span-7 px-2 py-1.5 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="">— Con quién —</option>
                  {empleados
                    .filter((e) => e.id !== linea.empleado_id)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.nombre}
                      </option>
                    ))}
                </select>
                <div className="col-span-5 flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={linea.reparto.parte}
                    onChange={(e) =>
                      onReparto({
                        ...linea.reparto!,
                        parte: Math.min(99, Math.max(1, Number(e.target.value) || 0)),
                      })
                    }
                    className="w-16 px-2 py-1.5 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                  <span className="text-[11px] text-muted-foreground">
                    / {100 - linea.reparto.parte}
                  </span>
                </div>
              </div>
              {/* Los dos números, siempre. Es lo único que deja ver de un
                  vistazo que el reparto no cambió la comisión total. */}
              {partes && (
                <p className="text-[11px] tabular-nums text-muted-foreground">
                  {empleados.find((e) => e.id === linea.empleado_id)?.nombre ??
                    "Primera"}{" "}
                  <span style={{ color: "var(--sage-700)" }}>
                    {formatARS(partes.a)}
                  </span>
                  {" · "}
                  {empleados.find((e) => e.id === linea.reparto!.empleado_id)
                    ?.nombre ?? "Segunda"}{" "}
                  <span style={{ color: "var(--sage-700)" }}>
                    {formatARS(partes.b)}
                  </span>
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BancoSelector({
  cuentas,
  value,
  onChange,
  label,
}: {
  cuentas: CuentaBancaria[];
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </label>
      {cuentas.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No hay cuentas bancarias cargadas. Cargá Macro / Galicia en Catálogos →
          Cuentas bancarias.
        </p>
      ) : (
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">— Cuenta por defecto del medio —</option>
          {cuentas.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nombre}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/**
 * Qué gift card se está canjeando.
 *
 * Muestra TAMBIÉN las que no se pueden usar, deshabilitadas y con el motivo al
 * lado ("ya canjeada", "anulada"). Una lista vacía y una tarjeta falsa se ven
 * igual desde el mostrador; el motivo visible le dice a la recepcionista qué
 * pasó y le evita el papelón de decirle a la clienta "no existe" cuando en
 * realidad ya la usó.
 *
 * Las vencidas SÍ se pueden elegir: el salón hace excepciones con la fecha.
 * Aparecen con el aviso de que el canje va a quedar registrado fuera de término.
 */
function GiftCardSelector({
  label,
  giftCards,
  value,
  error,
  clienteNombre,
  onChange,
}: {
  label: string;
  giftCards: GiftCard[];
  value: string;
  error?: string[];
  /** Cliente del ticket: sus tarjetas van primero. */
  clienteNombre?: string;
  onChange: (v: string) => void;
}) {
  const hoy = hoyAr();
  const elegida = giftCards.find((g) => g.id === value);
  const chequeo = elegida ? esCanjeable(elegida, hoy) : undefined;

  // Son sesenta tarjetas y la mayoría están vencidas desde mayo. Ordenadas por
  // fecha de emisión, la del pack de una clienta queda sepultada en el medio de
  // la lista y hay que cazarla a ojo, en el mostrador. Se ordena por lo que se
  // busca: primero las de la clienta del ticket, después las que están en
  // fecha, y al final las vencidas (que se siguen pudiendo elegir).
  const normaliza = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .trim();
  const cliente = clienteNombre ? normaliza(clienteNombre) : "";
  const esDelCliente = (g: GiftCard) => {
    if (!cliente) return false;
    const quien = `${g.beneficiaria ?? ""} ${g.compradora ?? ""}`;
    return normaliza(quien).includes(cliente);
  };
  const ordenadas = [...giftCards].sort((a, b) => {
    const da = esDelCliente(a) ? 0 : 1;
    const db = esDelCliente(b) ? 0 : 1;
    if (da !== db) return da - db;
    const va = estadoGiftCard(a, hoy) === "vencida" ? 1 : 0;
    const vb = estadoGiftCard(b, hoy) === "vencida" ? 1 : 0;
    return va - vb;
  });

  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </label>
      {giftCards.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No hay gift cards emitidas en esta sucursal. Se emiten en Catálogos →
          Gift cards.
        </p>
      ) : (
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full px-3 py-2 border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">— Elegí la tarjeta —</option>
          {ordenadas.map((g) => {
            const estado = estadoGiftCard(g, hoy);
            const usable = esCanjeable(g, hoy).canjeable;
            const quien = g.beneficiaria ? ` · ${g.beneficiaria}` : "";
            const detalle = usable
              ? `saldo ${formatARS(g.saldo)}${estado === "vencida" ? " · VENCIDA" : ""}`
              : estado === "canjeada"
                ? "ya canjeada"
                : "anulada";
            return (
              <option key={g.id} value={g.id} disabled={!usable}>
                {g.codigo}{quien} · {detalle}
              </option>
            );
          })}
        </select>
      )}
      {chequeo?.advertencia && (
        <p className="text-[10px] text-warning">{chequeo.advertencia}</p>
      )}
      {elegida && (
        <p className="text-[10px] text-muted-foreground tabular-nums">
          Le quedan {formatARS(elegida.saldo)}
          {elegida.origen === "pre_sistema" &&
            " · se vendió antes del sistema: su venta ya se contó como facturación"}
          {/* Lo contrario de la anterior, y por eso no puede decir lo mismo:
              esta plata no entró nunca y no va a entrar. */}
          {elegida.origen === "cortesia" &&
            " · cortesía del salón: no se cobró al emitirla, la absorbe el negocio"}
        </p>
      )}
      {error && <p className="text-xs text-destructive">{error.join(", ")}</p>}
    </div>
  );
}

function LineaProductoRow({
  linea,
  productos,
  empleados,
  onProducto,
  onCantidad,
  onPrecio,
  onPrecioTipo,
  onEmpleado,
  onComisionPct,
  onRemove,
  removable,
  pagoMixto = false,
}: {
  linea: LineaProductoForm;
  /** Con pago mixto el precio lo calcula la venta: no se edita la línea. */
  pagoMixto?: boolean;
  productos: Insumo[];
  empleados: Empleado[];
  onProducto: (id: string) => void;
  onCantidad: (v: number) => void;
  onPrecio: (v: number) => void;
  onPrecioTipo: (tipo: "lista" | "efectivo") => void;
  onEmpleado: (id: string) => void;
  onComisionPct: (v: number) => void;
  onRemove: () => void;
  removable: boolean;
}) {
  const subtotal = subtotalLinea(linea);
  const producto = productos.find((p) => p.id === linea.insumo_id);
  // El botón solo aparece si el producto tiene los dos precios cargados.
  const dosPrecios =
    producto?.precio_venta != null && producto.precio_venta_efectivo != null;
  return (
    <div className="space-y-2">
    <div className="grid grid-cols-12 gap-2 items-start">
      <div className="col-span-12 sm:col-span-2 flex items-center">
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold uppercase tracking-wider px-2 py-1 rounded bg-warning/10 text-brown-700 ring-1 ring-inset ring-warning/40">
          <Package className="h-3.5 w-3.5 stroke-[1.5]" />
          Producto
        </span>
      </div>
      <div className="col-span-12 sm:col-span-4">
        {/* Buscador en vez de lista: son cientos de productos (joyas con
            código) y Centro pidió el 19/12 "un buscador así no estamos tanto
            tiempo buscando". */}
        <BuscadorServicio
          servicios={productos.map((p) => ({
            id: p.id,
            nombre:
              p.nombre +
              (p.precio_venta != null ? ` · ${formatARS(p.precio_venta)}` : "") +
              (p.precio_venta_efectivo != null
                ? ` / ${formatARS(p.precio_venta_efectivo)} ef.`
                : ""),
          }))}
          value={linea.insumo_id}
          onChange={onProducto}
          placeholder="— Producto —"
          cosa="producto"
        />
      </div>
      <div className="col-span-4 sm:col-span-2">
        <input
          type="number"
          step="1"
          min="1"
          value={linea.cantidad}
          onChange={(e) => onCantidad(Number(e.target.value))}
          className="w-full px-2 py-1.5 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <p className="text-[10px] text-muted-foreground text-right mt-0.5">
          Cantidad
        </p>
      </div>
      <div className="col-span-7 sm:col-span-2">
        <CurrencyInput
          value={linea.precio}
          onChange={onPrecio}
          min={0}
          disabled={pagoMixto}
          className="w-full px-2 py-1.5 text-right tabular-nums border border-border rounded-md bg-card text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <p className="text-[10px] text-muted-foreground text-right mt-0.5">
          Precio unitario
        </p>
      </div>
      <div className="col-span-12 sm:col-span-1 text-right tabular-nums text-sm self-center">
        <span className="font-medium">{formatARS(subtotal)}</span>
        <p className="text-[10px] text-muted-foreground">Subtotal</p>
      </div>
      <div className="col-span-12 sm:col-span-1 self-center text-center">
        <button
          type="button"
          onClick={onRemove}
          disabled={!removable}
          className="text-muted-foreground hover:text-destructive disabled:opacity-30 transition-colors"
          title="Quitar línea"
        >
          <X className="h-4 w-4 stroke-[1.5]" />
        </button>
      </div>
    </div>

      {linea.insumo_id && (
        <div className="grid grid-cols-12 gap-2">
          {dosPrecios && producto && !pagoMixto && (
            <div className="col-span-12 sm:col-start-3 sm:col-span-4 flex items-center gap-2">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                Precio
              </span>
              <div className="inline-flex rounded-md border border-border overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => onPrecioTipo("lista")}
                  className={`px-2.5 py-1 transition-colors ${
                    linea.precio_tipo === "lista"
                      ? "bg-ink text-white"
                      : "bg-card hover:bg-cream"
                  }`}
                >
                  Lista · {formatARS(producto.precio_venta!)}
                </button>
                <button
                  type="button"
                  onClick={() => onPrecioTipo("efectivo")}
                  className={`px-2.5 py-1 border-l border-border transition-colors ${
                    linea.precio_tipo === "efectivo"
                      ? "bg-ink text-white"
                      : "bg-card hover:bg-cream"
                  }`}
                >
                  Efectivo · {formatARS(producto.precio_venta_efectivo!)}
                </button>
              </div>
            </div>
          )}

          {/* Quién lo vendió. Es opcional: sin empleada la venta se registra
              igual y la comisión no existe, que es lo que pasaba siempre. */}
          <div
            className={`col-span-12 flex items-center gap-2 ${
              dosPrecios && !pagoMixto
                ? "sm:col-span-5"
                : "sm:col-start-3 sm:col-span-9"
            }`}
          >
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground whitespace-nowrap">
              Vendió
            </span>
            <select
              value={linea.empleado_id}
              onChange={(e) => onEmpleado(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-border bg-card px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">— Sin comisión —</option>
              {empleados.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.nombre}
                </option>
              ))}
            </select>
            {linea.empleado_id && (
              <div className="flex items-center gap-1 whitespace-nowrap">
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  value={linea.comision_pct}
                  onChange={(e) => onComisionPct(Number(e.target.value))}
                  className="w-16 rounded-md border border-border bg-card px-2 py-1 text-right tabular-nums text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                />
                <span className="text-[10px] text-muted-foreground">
                  % comisión
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
