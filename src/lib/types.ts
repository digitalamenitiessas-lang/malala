/**
 * Tipos de dominio MALALA. Espejados al schema Drizzle de Fase 1 (Â§6 del prompt inicial).
 * Cuando migremos a Drizzle, estos tipos se reemplazan por InferSelectModel sin cambiar la forma.
 */

import type { UbicacionStock } from "./stock-ubicacion";

export type ID = string;

export type Rol = "superadmin" | "admin" | "encargada" | "empleado";
export type TipoComision = "porcentaje" | "mixto" | "sueldo_fijo";
export type UnidadMedida = "ud" | "ml" | "g" | "aplicacion";
export type InsumoTipo = "bacha" | "venta";
import type { TurnoEstado } from "./turno-estado";
export type { TurnoEstado };
export type TurnoCanal = "web" | "recepcion";
export type TurnoEventoTipo =
  | "creado"
  | "pendiente"
  | "confirmado"
  | "reprogramado"
  | "cancelado"
  | "ausente"
  | "completado"
  | "en_curso";
export type TipoMovimientoStock =
  | "compra"
  | "venta"
  | "ajuste_manual"
  | "transferencia_entrada"
  | "transferencia_salida"
  | "uso_interno"
  | "reposicion";

export interface Sucursal {
  id: ID;
  nombre: string;
  activo: boolean;
  slug?: string;
  direccion?: string;
  telefono?: string;
  horario_resumen?: string;
  rating?: number;
  reviews?: number;
  mapa_url?: string;
  descripcion_corta?: string;
  /** Si la venta ofrece "Medio 3". Ver drizzle/0075. */
  medio3_habilitado?: boolean;
  /** Si se ven conteo, reporte y lista para comprar. Ver drizzle/0077. */
  control_stock_habilitado?: boolean;
}

export interface Usuario {
  id: ID;
  email: string;
  nombre: string;
  rol: Rol;
  sucursal_default_id: ID;
  empleado_id?: ID;
  sucursal_ids_permitidas?: ID[];
  activo: boolean;
}

export interface Empleado {
  id: ID;
  nombre: string;
  activo: boolean;
  sucursal_principal_id: ID;
  tipo_comision: TipoComision;
  porcentaje_default: number; // 0-100
  sueldo_basico_semanal: number; // legacy, ya no se usa en el cálculo
  valor_hora: number;
  viatico_por_dia: number;
  /** Lo que cobra el sábado, si es distinto. Cero = cobra lo mismo. */
  viatico_sabado: number;
  horas_por_semana: number;
  dias_trabajo: number[]; // 0=domingo … 6=sábado
  /** Días en que le corresponde viático (0=domingo). Aparte de dias_trabajo. */
  dias_viatico: number[];
  observacion?: string;
}

export interface Cliente {
  id: ID;
  nombre: string;
  telefono?: string;
  telefono_e164?: string;
  email?: string;
  observacion?: string;
  activo: boolean;
  saldo_cc: number;
  cuenta_corriente_habilitada: boolean;
  // Ficha técnica — perfil fijo (estilo historia clínica).
  tipo_cabello?: string;
  salud_cabello?: string;
  alergias?: string;
  color_actual?: string;
  observaciones_tecnicas?: string;
}

/** Registro fechado de la ficha técnica (fórmula de color, servicio, notas). */
export interface FichaRegistro {
  id: ID;
  cliente_id: ID;
  fecha: string; // ISO
  servicio_id?: ID;
  servicio_nombre?: string;
  formula?: string;
  notas?: string;
  empleado_id?: ID;
  empleado_nombre?: string;
  usuario_id: ID;
  creado_en: string; // ISO
}

export type TipoMovimientoCc = "cargo" | "pago";

export interface MovimientoCc {
  id: ID;
  cliente_id: ID;
  fecha: string; // ISO
  tipo: TipoMovimientoCc;
  monto: number; // siempre positivo; el tipo define el signo sobre el saldo
  sucursal_id?: ID;
  mp_id?: ID;
  ref_tipo?: string;
  ref_id?: ID;
  descripcion?: string;
  usuario_id: ID;
  creado_en: string; // ISO
  /**
   * Qué se hizo, cuando el cargo es una venta fiada: la clienta pide el detalle
   * para acordarse de qué está debiendo, y "Venta fiada" no se lo dice.
   */
  venta_lineas?: { nombre: string; cantidad: number; empleada?: string }[];
}

export interface Proveedor {
  id: ID;
  nombre: string;
  telefono?: string;
  cuit?: string;
  deuda_pendiente: number;
}

export interface Servicio {
  id: ID;
  rubro: string;
  nombre: string;
  // Código de la planilla del salón ("PEL100"). Puede no estar: Centro se cargó
  // sin códigos.
  codigo?: string;
  precio_lista: number;
  precio_efectivo: number;
  comision_default_pct: number; // 0-100
  activo: boolean;
  // Si es false, el servicio se cobra en caja pero no se muestra en la reserva
  // pública ni genera turnos (precios internos por largo de pelo). Default true.
  visible_reserva?: boolean;
  duracion_min?: number;
  descripcion_corta?: string;
  destacado_pct?: number;
  es_promo?: boolean;
  vence_el?: string; // YYYY-MM-DD, vencimiento opcional (solo promos)
  // Solo promos: nombres de los servicios que combina (para mostrar en la reserva).
  promo_componentes?: string[];
  promo_primer_servicio_id?: ID;
}

export interface PromocionComponente {
  servicio_id: ID;
  nombre: string;
  precio_lista: number;
  comision_default_pct: number;
  orden: number;
}

/** Una promo es un Servicio (es_promo=true) más sus servicios componentes. */
export interface Promocion extends Servicio {
  componentes: PromocionComponente[];
}

export interface HorarioSucursal {
  id: ID;
  sucursal_id: ID;
  dia_semana: number; // 0 domingo ... 6 sÃ¡bado
  apertura: string; // HH:mm
  cierre: string; // HH:mm
}

export interface ServicioHorario {
  id: ID;
  servicio_id: ID;
  dia_semana: number; // 0 domingo ... 6 sabado
  apertura: string; // HH:mm
  cierre: string; // HH:mm
}

export interface ProfesionalHorario {
  id: ID;
  empleado_id: ID;
  sucursal_id: ID;
  dia_semana: number; // 0 domingo ... 6 sabado
  apertura: string; // HH:mm
  cierre: string; // HH:mm
}

export interface ProfesionalServicio {
  id: ID;
  empleado_id: ID;
  sucursal_id: ID;
  servicio_id: ID;
}

export interface ProfesionalAgenda {
  id: ID;
  empleado_id: ID;
  sucursal_id: ID;
  especialidad: string;
  avatar_url: string;
  color: string;
  bio?: string;
  prioridad: number;
  activo_publico: boolean;
}

/**
 * Lo MÍNIMO que hace falta para calcular disponibilidad: qué franja está tomada,
 * de qué profesional y en qué sede.
 *
 * Existe por seguridad, no por prolijidad. La home es pública y le pasa este
 * snapshot a un componente cliente, así que todo lo que entre acá se serializa
 * al HTML de cualquier visitante anónimo. Un `Turno` completo lleva
 * `token_acceso` —el magic link para cancelar y reprogramar—, teléfono, email y
 * observaciones de la clienta. Nada de eso puede salir a la calle.
 */
export type TurnoOcupacion = Pick<
  Turno,
  | "sucursal_id"
  | "profesional_id"
  | "fecha_turno"
  | "hora"
  | "duracion_min"
  | "estado"
>;

/**
 * Un turno tal como lo necesitan las vistas de la agenda (diaria, semanal,
 * mensual), que son componentes cliente.
 *
 * Igual que TurnoOcupacion, existe por seguridad. Las tres vistas recibían el
 * `TurnoDetalle` completo —que extiende `Turno` y le cuelga el `Empleado`
 * entero—, así que al navegador de cualquiera que abriera la agenda le viajaban
 * el `token_acceso` de cada clienta (el link para cancelar y reprogramar su
 * turno), su teléfono y su mail, más el `valor_hora`, el `porcentaje_default` y
 * el `viatico_por_dia` de las empleadas. En vista mensual, seis semanas de eso
 * de una sola vez, y el rol empleado lo recibía igual.
 *
 * Lo que queda es lo que las vistas realmente pintan, más lo que necesita el
 * resumen al pasar el mouse: quién es, qué se hace y quién la atiende.
 */
export interface TurnoAgenda {
  id: ID;
  fecha_turno: string;
  hora: string;
  duracion_min: number;
  estado: TurnoEstado;
  profesional_id: ID;
  cliente_nombre: string;
  servicio_nombre?: string;
  servicio_precio?: number;
  canal: TurnoCanal;
  profesional_nombre?: string;
  profesional_color?: string;
  observacion?: string;
}

export interface Turno {
  id: ID;
  sucursal_id: ID;
  servicio_id: ID;
  profesional_id: ID;
  cliente_id: ID;
  cliente_nombre: string;
  cliente_telefono: string;
  cliente_telefono_e164: string;
  cliente_email?: string;
  fecha_turno: string; // YYYY-MM-DD
  hora: string; // HH:mm
  duracion_min: number;
  estado: TurnoEstado;
  canal: TurnoCanal;
  observacion?: string;
  creado_en: string; // ISO
  creado_por_usuario_id?: ID;
  actualizado_en?: string;
  actualizado_por_usuario_id?: ID;
  origen: "publico" | "interno";
  sin_preferencia: boolean;
  token_acceso: string;
  token_expira_en: string;
  confirmacion_enviada_en?: string;
  recordatorio_2h_enviado_en?: string;
}

export interface TurnoEvento {
  id: ID;
  turno_id: ID;
  tipo: TurnoEventoTipo;
  actor_usuario_id?: ID;
  fecha: string; // ISO
  detalle?: string;
}

export interface Insumo {
  id: ID;
  sucursal_id: ID;
  nombre: string;
  // Código de la planilla del salón ("INS001", "VPC100"). Ver Servicio.codigo.
  codigo?: string;
  proveedor_ids?: ID[];
  unidad_medida: UnidadMedida;
  tamano_envase: number;
  precio_envase: number;
  precio_unitario: number | null; // null si no se pudo calcular
  rinde?: number;
  umbral_stock_bajo: number;
  activo: boolean;
  // Bacha (recetas / uso interno) o venta (venta directa). Ver InsumoTipo.
  tipo: InsumoTipo;
  // Legacy sincronizado: vendible === (tipo === "venta").
  vendible: boolean;
  precio_venta?: number;
  // Segundo precio, el que se cobra pagando en efectivo/transferencia. Opcional:
  // si no está, el producto tiene un precio solo y la venta no ofrece el botón.
  precio_venta_efectivo?: number;
  // Los del mismo grupo se pueden elegir al cobrar en lugar del de la receta
  // ("Color L'Oréal": Majirel, Igora Royal…). Sin grupo, no se reemplaza.
  grupo_reemplazo?: string;
}

/**
 * Un bloque de numeración del catálogo de insumos y cuál sigue.
 *
 * Los insumos no tienen rubro, así que el bloque hace de rubro: el salón numera
 * INS100 para L'Oréal, INS300 para Bonacure, INS500 para Olaplex, VPC100 para
 * los productos de reventa. Lo que sigue después de INS859 no sirve para dar de
 * alta una tintura de la línea 100.
 */
export interface BloqueCodigoInsumo {
  /** Etiqueta del bloque, como "INS1xx". */
  bloque: string;
  /** "bacha" o "venta": el tipo que predomina en el bloque. */
  tipo: InsumoTipo;
  /** El mayor código usado en el bloque. */
  ultimo: string;
  /** El siguiente libre, salteando los que ya existen en la sucursal. */
  siguiente: string;
  /** Un par de nombres del bloque, para reconocer de qué familia es. */
  ejemplos: string[];
  /** Cuántos insumos hay en el bloque. */
  cantidad: number;
}

export interface Receta {
  id: ID;
  sucursal_id: ID;
  servicio_id: ID;
  insumo_id: ID;
  cantidad: number;
  // false = propuesta que el salón todavía tiene que confirmar. Cuenta igual
  // para el costo; sólo se muestra distinto.
  confirmada?: boolean;
}

export interface MedioPago {
  id: ID;
  sucursal_id: ID;
  codigo: string;
  nombre: string;
  activo: boolean;
  cuenta_id?: ID;
  recargo_pct: number; // 0-100, recargo automático al cobrar con este medio
  /**
   * Moneda en la que se cobra con este medio. "ARS" en todos menos USD.
   *
   * Cuando no es ARS, la caja pide el importe en esa moneda y la cotización, y
   * lo que se guarda son PESOS al cambio del momento. Ver drizzle/0055.
   */
  moneda: string;
  /**
   * Si cobrar con este medio hace entrar plata. False en Gift card, Cuenta
   * corriente y las cortesias: la venta se registra y la comision se paga,
   * pero no entra un peso. Un medio asi no lleva cuenta destino.
   */
  mueve_plata: boolean;
}

export type TipoCuenta = "banco" | "efectivo";
export type TipoMovBancario =
  | "ingreso"
  | "egreso"
  | "transferencia_entrada"
  | "transferencia_salida"
  | "ajuste"
  | "impuesto";

export type ImpuestoBase = "credito" | "debito" | "ambos";

export interface CuentaImpuesto {
  id: ID;
  cuenta_id: ID;
  nombre: string;
  alicuota_pct: number;
  base: ImpuestoBase;
  activo: boolean;
}

export interface CuentaBancaria {
  id: ID;
  sucursal_id: ID;
  nombre: string;
  tipo: TipoCuenta;
  activo: boolean;
  observacion?: string;
}

export interface MovimientoBancario {
  id: ID;
  cuenta_id: ID;
  fecha: string; // ISO
  tipo: TipoMovBancario;
  monto: number;
  sucursal_id?: ID;
  ref_tipo?: string;
  ref_id?: ID;
  descripcion?: string;
  usuario_id: ID;
}

export interface RubroGasto {
  /** Grupo 1 a 6. Del 1 al 5 es operativo; el 6 va bajo la línea. */
  grupo?: number;
  id: ID;
  rubro: string;
  subrubro?: string;
  activo: boolean;
}

export interface MotivoDescuento {
  id: ID;
  nombre: string;
  activo: boolean;
  /** El descuento lo pone el local: no le baja la comisión a la empleada. */
  comision_ignora_descuento: boolean;
  /** Cómo se carga este descuento: en pesos o en porcentaje. */
  descuento_tipo_default?: "pct" | "monto";
}

export interface StockSucursal {
  id: ID;
  insumo_id: ID;
  sucursal_id: ID;
  /** Total: depósito + exhibición. */
  cantidad: number;
  /** Parte en depósito (reventa); exhibido = cantidad - cantidad_deposito. */
  cantidad_deposito: number;
}

export interface MovimientoStock {
  id: ID;
  insumo_id: ID;
  sucursal_id: ID;
  tipo: TipoMovimientoStock;
  cantidad: number; // positivo entrada, negativo salida
  motivo?: string;
  ref_tipo?: string;
  ref_id?: ID;
  usuario_id: ID;
  fecha: string; // ISO
  /** Costo por unidad base congelado al momento (sólo uso_interno). */
  costo_unitario?: number;
  /** Empleada que retiró el producto (sólo uso_interno). */
  empleado_id?: ID;
  /** De qué lugar entró o salió (reventa). Ausente en los anteriores a 0071. */
  ubicacion?: UbicacionStock;
}

export interface Ingreso {
  id: ID;
  fecha: string; // ISO
  sucursal_id: ID;
  cliente_id?: ID;
  subtotal: number;
  descuento_pct: number;
  descuento_monto: number;
  descuento_motivo_id?: ID;
  total: number;
  mp1_id: ID;
  valor1: number;
  mp1_cuenta_id?: ID;
  mp2_id?: ID;
  valor2?: number;
  mp2_cuenta_id?: ID;
  mp3_id?: ID;
  valor3?: number;
  mp3_cuenta_id?: ID;
  observacion?: string;
  usuario_id: ID;
  anulado: boolean;
  // Satisfacción del cliente, marcada por quien registra la venta.
  // undefined = sin dato, true = satisfecho, false = no satisfecho.
  cliente_satisfecho?: boolean;
  satisfaccion_nota?: string; // motivo (opcional, sobre todo si no satisfecho)
}

export interface IngresoLinea {
  id: ID;
  ingreso_id: ID;
  servicio_id?: ID;
  insumo_id?: ID;
  empleado_id?: ID;
  precio_efectivo: number;
  cantidad: number;
  subtotal: number;
  comision_pct: number;
  comision_monto: number;
  // Sobre qué precio se calculó comision_monto: true = sobre lo cobrado, false
  // = sobre el precio de lista. Sin esto, el ticket no puede explicar el número.
  soporta_descuento: boolean;
  promo_servicio_id?: ID;
  // {insumo de la receta: insumo que se usó}, solo los que cambiaron.
  reemplazos?: Record<ID, ID>;
}

export interface Egreso {
  id: ID;
  fecha: string;
  sucursal_id: ID;
  rubro_id: ID;
  insumo_id?: ID;
  proveedor_id?: ID;
  cantidad?: number;
  valor: number;
  /** Vacío mientras el gasto está a pagar: se elige al marcarlo pagado. */
  mp_id?: ID;
  mp1_cuenta_id?: ID;
  mp2_id?: ID;
  valor2?: number;
  mp2_cuenta_id?: ID;
  observacion?: string;
  /** Número de factura o remito del proveedor. Ver drizzle/0068. */
  comprobante?: string;
  pagado: boolean;
  /**
   * Lo que ya estaba pagado con pagos a cuenta al marcarla pagada: esa parte no
   * salió de la caja. Ver drizzle/0079.
   */
  cubierto_a_cuenta?: number;
  anulado: boolean;
  usuario_id: ID;
}

export interface CierreCaja {
  id: ID;
  sucursal_id: ID;
  fecha: string;
  saldo_inicial_ef: number;
  saldo_banco: number;
  billetes: Record<string, number>;
  ingresos_ef: number;
  egresos_ef: number;
  ingresos_banc: number;
  egresos_banc: number;
  cobros_tc: number;
  cobros_td: number;
  vouchers: number;
  giftcards: number;
  autoconsumos: number;
  cheques: number;
  aportes: number;
  ingresos_cc: number;
  anticipos: number;
  observacion?: string;
  cerrado_por: ID;
  fecha_cierre: string;
}

export interface AperturaCaja {
  id: ID;
  sucursal_id: ID;
  fecha: string;
  abierto_por: ID;
  fecha_apertura: string;
  observacion?: string;
}

export interface AperturaCuentaLinea {
  id: ID;
  apertura_id: ID;
  cuenta_id: ID;
  saldo_esperado: number;
  saldo_declarado: number;
}

export interface CierreCuentaLinea {
  id: ID;
  cierre_id: ID;
  cuenta_id: ID;
  saldo_esperado: number;
  saldo_contado: number;
}

export type LiquidacionEstado = "pendiente" | "pagada" | "anulada";

export interface Liquidacion {
  id: ID;
  sucursal_id: ID;
  empleado_id: ID;
  periodo_desde: string; // YYYY-MM-DD
  periodo_hasta: string; // YYYY-MM-DD
  total_servicios: number;
  dias_trabajados: number;
  total_comision: number;
  horas_trabajadas: number;
  valor_hora: number; // snapshot del valor hora al liquidar
  sueldo_horas: number;
  /** Monto fijo del período, arriba de la comisión y de las horas. */
  sueldo_basico: number; // horas_trabajadas * valor_hora
  viatico_por_dia: number; // snapshot del viatico diario al liquidar
  dias_viatico: number;
  total_viatico: number;
  total_anticipos: number; // anticipos descontados
  /** Cursos, productos: lo que se le cobra sin que haya salido de la caja. */
  total_descuentos: number;
  /** Horas extra anotadas por día. Aparte de sueldo_horas, que es su jornada. */
  total_horas_extra: number;
  total_pagar: number; // comisión + horas + horas extra + básico + viáticos − anticipos − descuentos + arrastre
  /** Lo que se entregó. Sin valor = se pagó el total. */
  total_pagado?: number;
  /**
   * Lo que quedó pendiente de antes por pagar redondeado y entró acá.
   * Positivo: el salón le debía. Negativo: ella debía.
   */
  arrastre: number;
  estado: LiquidacionEstado;
  mp_id?: ID;
  fecha_pago?: string; // ISO
  observacion?: string;
  egreso_id?: ID;
  usuario_id: ID;
  creado_en: string; // ISO
}

export interface Anticipo {
  id: ID;
  empleado_id: ID;
  sucursal_id: ID;
  fecha: string; // ISO — cuando se le dio la plata
  /** Dia en que se descuenta, si se acordo para mas adelante. YYYY-MM-DD. */
  fecha_descuento?: string;
  monto: number;
  mp_id?: ID;
  egreso_id?: ID;
  liquidacion_id?: ID; // null mientras está pendiente de descontar
  observacion?: string;
  usuario_id: ID;
  creado_en: string; // ISO
}

export interface LiquidacionLinea {
  id: ID;
  liquidacion_id: ID;
  ingreso_linea_id?: ID;
  ingreso_id?: ID;
  fecha: string; // YYYY-MM-DD
  servicio_nombre: string;
  precio: number;
  comision_pct: number;
  comision_monto: number;
}

export interface PushSubscription {
  id: ID;
  user_id: ID;
  empleado_id: ID;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent?: string;
  activo: boolean;
  created_at: string;
  updated_at: string;
  last_seen_at?: string;
}

export interface PushNotificationQueueItem {
  id: ID;
  subscription_id: ID;
  titulo: string;
  cuerpo: string;
  url: string;
  tipo: string;
  created_at: string;
  delivered_at?: string;
}

export interface AccessScope {
  rol: Rol;
  sucursalIdsPermitidas: ID[];
  empleadoId?: ID;
  esAdmin: boolean;
  puedeVerGlobal: boolean;
  puedeAdministrarTurnos: boolean;
  puedeVerStock: boolean;
  puedeGestionarStock: boolean;
  puedeVerReportes: boolean;
  puedeVerCaja: boolean;
  puedeVerCatalogos: boolean;
  puedeCargarVentas: boolean;
}


// ---------------------------------------------------------------------------
// Gift cards
// ---------------------------------------------------------------------------
// Vender una gift card no es facturar: es cobrar por adelantado un servicio que
// todavía no se prestó. Por eso la emisión no genera un Ingreso — genera una
// tarjeta con saldo, y la facturación aparece recién cuando se canjea.

/** Lo único que se guarda en la columna `estado`. Ver GiftCardEstadoVista. */
export type GiftCardEstado = "activa" | "anulada";

/**
 * El estado que ve la usuaria. "canjeada" y "vencida" NO se guardan: se deducen
 * del saldo y de la fecha cada vez que se lee. Guardarlas obligaría a mantener
 * sincronizada una columna con dos números que ya están ahí, y el vencimiento
 * además no es terminal (el salón hace excepciones).
 */
export type GiftCardEstadoVista = GiftCardEstado | "canjeada" | "vencida";

export type GiftCardOrigen = "venta" | "pre_sistema" | "cortesia";

export interface GiftCard {
  id: ID;
  sucursal_id: ID;
  codigo: string;
  importe: number;
  /**
   * Lo que realmente pagaron, cuando no fue el importe (gift card con
   * descuento). Sin valor = se pagó el importe.
   */
  cobrado?: number;
  /** Lo que queda por usar. Baja en cada canje; puede quedar a mitad de camino. */
  saldo: number;
  estado: GiftCardEstado;
  fecha_emision: string; // ISO
  vence_el?: string; // YYYY-MM-DD
  /** Pack de sesiones: cuántas incluye y cuánto vale cada una. Ver drizzle/0069. */
  sesiones?: number;
  precio_sesion?: number;
  compradora?: string;
  /** Cliente que la compró, cuando quedó fiada a su cuenta corriente. */
  compradora_cliente_id?: string;
  beneficiaria?: string;
  observacion?: string;
  /**
   * De dónde salió la tarjeta.
   *  - venta: se cobró al emitirla (el caso normal)
   *  - pre_sistema: se vendió antes de usar el sistema; esa plata ya entró
   *  - cortesia: la regala el salón; esa plata no entra nunca
   */
  origen: GiftCardOrigen;
  usuario_id: ID;
}

export type GiftCardMovimientoTipo =
  | "emision"
  | "canje"
  | "anulacion"
  | "ajuste"
  | "correccion_codigo";

export interface GiftCardMovimiento {
  id: ID;
  gift_card_id: ID;
  fecha: string; // ISO
  tipo: GiftCardMovimientoTipo;
  /** Firmado: la emisión suma, el canje resta. Los que no mueven plata van en 0. */
  monto: number;
  saldo_resultante: number;
  ingreso_id?: ID;
  descripcion?: string;
  usuario_id: ID;
}

/** Horas extra de un día, de una empleada de sueldo fijo. */
export interface HorasExtra {
  id: ID;
  empleado_id: ID;
  sucursal_id: ID;
  fecha: string; // YYYY-MM-DD
  horas: number;
  valor_hora: number;
  motivo: string;
  liquidacion_id?: ID; // sin valor mientras está pendiente de pagar
  usuario_id: ID;
  creado_en: string; // ISO
}

/**
 * Lo que se le cobra a una empleada sin que salga plata de la caja.
 *
 * Un curso, un producto que se llevó. No es un anticipo: el anticipo ya salió
 * del cajón el día que se dio. "Para muchos items que no salen de la caja
 * hasta el día del pago del sábado".
 */
export interface Descuento {
  id: ID;
  empleado_id: ID;
  sucursal_id: ID;
  fecha: string; // ISO — cuando se generó el cargo
  /** Dia en que se descuenta, si se acordó para más adelante. YYYY-MM-DD. */
  fecha_descuento?: string;
  monto: number;
  /** Por qué se le descuenta. Siempre tiene que haber uno. */
  concepto: string;
  liquidacion_id?: ID; // null mientras está pendiente de descontar
  observacion?: string;
  usuario_id: ID;
  creado_en: string; // ISO
}
