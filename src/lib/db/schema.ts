import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSchema,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { UbicacionStock } from "../stock-ubicacion";
import { sql } from "drizzle-orm";

const auth = pgSchema("auth");

export const authUsers = auth.table("users", {
  id: uuid("id").primaryKey(),
});

export const rolEnum = pgEnum("rol", ["superadmin", "admin", "encargada", "empleado"]);
export const tipoComisionEnum = pgEnum("tipo_comision", [
  "porcentaje",
  "mixto",
  "sueldo_fijo",
]);
export const unidadMedidaEnum = pgEnum("unidad_medida", ["ud", "ml", "g", "aplicacion"]);
// Separa los dos usos de un insumo (excluyentes):
//   - "bacha": envases grandes de uso interno; SOLO estos alimentan recetas.
//   - "venta": envases chicos que se venden directo al público.
export const insumoTipoEnum = pgEnum("insumo_tipo", ["bacha", "venta"]);
// Modelo nuevo (4 estados): pendiente | realizado | ausente | cancelado.
// confirmado/en_curso/completado quedan por compatibilidad con datos viejos
// (migración pragmática); el código solo usa los 4 nuevos.
export const turnoEstadoEnum = pgEnum("turno_estado", [
  "pendiente",
  "confirmado",
  "en_curso",
  "completado",
  "cancelado",
  "ausente",
  "realizado",
]);
export const turnoCanalEnum = pgEnum("turno_canal", ["web", "recepcion"]);
export const turnoEventoTipoEnum = pgEnum("turno_evento_tipo", [
  "creado",
  "pendiente",
  "confirmado",
  "reprogramado",
  "cancelado",
  "ausente",
  "completado",
  "en_curso",
]);
export const tipoMovimientoStockEnum = pgEnum("tipo_movimiento_stock", [
  "compra",
  "venta",
  "ajuste_manual",
  "transferencia_entrada",
  "transferencia_salida",
  // Producto de venta retirado para usar en el salón. Ver drizzle/0070.
  "uso_interno",
  // Del depósito a la góndola: no cambia el total. Ver drizzle/0071.
  "reposicion",
]);
export const origenTurnoEnum = pgEnum("origen_turno", ["publico", "interno"]);
export const liquidacionEstadoEnum = pgEnum("liquidacion_estado", [
  "pendiente",
  "pagada",
  "anulada",
]);
export const tipoCuentaEnum = pgEnum("tipo_cuenta", ["banco", "efectivo"]);
export const tipoMovBancarioEnum = pgEnum("tipo_mov_bancario", [
  "ingreso",
  "egreso",
  "transferencia_entrada",
  "transferencia_salida",
  "ajuste",
  // Impuesto retenido/debitado automáticamente sobre un movimiento de la cuenta
  // (ej. 0,6% débito y crédito, 2,5% ingresos brutos). Siempre es un egreso.
  "impuesto",
]);
// Sobre qué movimientos aplica un impuesto de cuenta:
//   - "credito": solo sobre ingresos (lo que entra).
//   - "debito": solo sobre egresos (lo que sale).
//   - "ambos": sobre todo movimiento (entra y sale).
export const impuestoBaseEnum = pgEnum("impuesto_base", [
  "credito",
  "debito",
  "ambos",
]);
export const whatsappEnvioTipoEnum = pgEnum("whatsapp_envio_tipo", [
  "confirmacion",
  "recordatorio_2h",
  "cancelacion",
  "reprogramacion",
  "prueba",
]);
export const whatsappEnvioEstadoEnum = pgEnum("whatsapp_envio_estado", [
  "ok",
  "error",
]);

export const sucursales = pgTable("sucursales", {
  id: text("id").primaryKey(),
  nombre: text("nombre").notNull(),
  activo: boolean("activo").notNull().default(true),
  slug: text("slug"),
  direccion: text("direccion"),
  telefono: text("telefono"),
  horarioResumen: text("horario_resumen"),
  rating: doublePrecision("rating"),
  reviews: integer("reviews"),
  mapaUrl: text("mapa_url"),
  descripcionCorta: text("descripcion_corta"),
  // Tercer medio de pago en ventas: función paga, apagada hasta que el salón
  // la contrate. Se prende con un UPDATE, sin pantalla. Ver drizzle/0075.
  medio3Habilitado: boolean("medio3_habilitado").notNull().default(false),
  // Conteo, reporte y lista para comprar. Apagado hasta que se entrega al
  // salón; antes solo lo ven los emails de MALALA_PREVIEW_EMAILS. Ver drizzle/0077.
  controlStockHabilitado: boolean("control_stock_habilitado").notNull().default(false),
});

export const empleados = pgTable("empleados", {
  id: text("id").primaryKey(),
  nombre: text("nombre").notNull(),
  activo: boolean("activo").notNull().default(true),
  sucursalPrincipalId: text("sucursal_principal_id")
    .notNull()
    .references(() => sucursales.id),
  tipoComision: tipoComisionEnum("tipo_comision").notNull(),
  porcentajeDefault: doublePrecision("porcentaje_default").notNull(),
  // Monto fijo por semana, arriba de la comisión y de las horas. Semanal
  // porque el salón liquida por semana (Centro los viernes, YB los sábados).
  // Al liquidar se prorratea por los días del período. Ver drizzle/0048.
  sueldoBasicoSemanal: doublePrecision("sueldo_basico_semanal").notNull().default(0),
  valorHora: doublePrecision("valor_hora").notNull().default(0),
  viaticoPorDia: doublePrecision("viatico_por_dia").notNull().default(0),
  /**
   * Lo que cobra el sabado, cuando es distinto del resto de la semana.
   * "Dia de semana $3.000 y los sabados $7.000". Cero = cobra lo mismo.
   */
  viaticoSabado: doublePrecision("viatico_sabado").notNull().default(0),
  // Jornada: horas por día y días de la semana que trabaja (0=domingo … 6=sábado).
  horasPorSemana: doublePrecision("horas_por_semana").notNull().default(0),
  diasTrabajo: jsonb("dias_trabajo").$type<number[]>().notNull().default([]),
  /**
   * Dias de la semana en que le corresponde viatico (0=domingo).
   *
   * Aparte de dias_trabajo a proposito: hay chicas que trabajan cinco dias y
   * cobran viatico dos. El monto es viaticoPorDia. Ver drizzle/0057.
   */
  diasViatico: jsonb("dias_viatico").$type<number[]>().notNull().default([]),
  observacion: text("observacion"),
});

export const profiles = pgTable(
  "profiles",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    nombre: text("nombre").notNull(),
    rol: rolEnum("rol").notNull(),
    sucursalDefaultId: text("sucursal_default_id")
      .notNull()
      .references(() => sucursales.id),
    empleadoId: text("empleado_id").references(() => empleados.id),
    activo: boolean("activo").notNull().default(true),
  },
  (table) => ({
    emailIdx: index("profiles_email_idx").on(table.email),
  }),
);

export const clientes = pgTable(
  "clientes",
  {
    id: text("id").primaryKey(),
    nombre: text("nombre").notNull(),
    telefono: text("telefono"),
    telefonoE164: text("telefono_e164"),
    email: text("email"),
    observacion: text("observacion"),
    activo: boolean("activo").notNull().default(true),
    saldoCc: doublePrecision("saldo_cc").notNull().default(0),
    // Habilitada por defecto para todos: cada cliente puede usar (o no) la
    // cuenta corriente al cobrar; deshabilitarla es la excepción manual.
    cuentaCorrienteHabilitada: boolean("cuenta_corriente_habilitada")
      .notNull()
      .default(true),
    // Ficha técnica — perfil fijo del cliente (estilo historia clínica).
    tipoCabello: text("tipo_cabello"),
    saludCabello: text("salud_cabello"),
    alergias: text("alergias"),
    colorActual: text("color_actual"),
    observacionesTecnicas: text("observaciones_tecnicas"),
  },
  (table) => ({
    telefonoE164Idx: uniqueIndex("clientes_telefono_e164_uq").on(table.telefonoE164),
  }),
);

// Ficha técnica — registros fechados (evolución: fórmula de color, técnica, notas).
export const clienteFichaRegistros = pgTable(
  "cliente_ficha_registros",
  {
    id: text("id").primaryKey(),
    clienteId: text("cliente_id")
      .notNull()
      .references(() => clientes.id, { onDelete: "cascade" }),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    servicioId: text("servicio_id").references(() => servicios.id),
    formula: text("formula"),
    notas: text("notas"),
    empleadoId: text("empleado_id").references(() => empleados.id),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    clienteFechaIdx: index("cliente_ficha_registros_cliente_fecha_idx").on(
      table.clienteId,
      table.fecha,
    ),
  }),
);

export const proveedores = pgTable("proveedores", {
  id: text("id").primaryKey(),
  nombre: text("nombre").notNull(),
  telefono: text("telefono"),
  cuit: text("cuit"),
  deudaPendiente: doublePrecision("deuda_pendiente").notNull().default(0),
});

export const servicios = pgTable(
  "servicios",
  {
    id: text("id").primaryKey(),
    rubro: text("rubro").notNull(),
    nombre: text("nombre").notNull(),
    // Código de la planilla del salón ("PEL100"). Nullable: Centro se cargó sin
    // códigos. Se muestra en las tablas y se puede buscar por él.
    codigo: text("codigo"),
    precioLista: doublePrecision("precio_lista").notNull(),
    precioEfectivo: doublePrecision("precio_efectivo").notNull(),
    comisionDefaultPct: doublePrecision("comision_default_pct").notNull(),
    activo: boolean("activo").notNull().default(true),
    // Visible en la reserva pública / agenda de turnos. Cuando es false el
    // servicio se puede vender en la caja pero NO aparece en el menú del cliente
    // ni genera turnos: sirve para los precios internos por largo de pelo
    // (tiers 1/2/3/4) de los que en la web se muestra un único "desde".
    visibleReserva: boolean("visible_reserva").notNull().default(true),
    duracionMin: integer("duracion_min"),
    descripcionCorta: text("descripcion_corta"),
    destacadoPct: integer("destacado_pct"),
    // Promociones: una promo es un servicio (es_promo=true) que combina varios
    // servicios componentes (ver promocion_items). vence_el = vencimiento opcional.
    esPromo: boolean("es_promo").notNull().default(false),
    venceEl: date("vence_el"),
  },
  // SIN índice único sobre `codigo`, a propósito (ver drizzle/0049).
  //
  // El código es único POR SUCURSAL, no en todo el catálogo: las dos sedes
  // numeran su planilla por separado y llegaron a los mismos códigos para
  // servicios distintos. Postgres no puede garantizarlo desde acá porque
  // `servicios` no tiene sucursal_id —la pertenencia vive en
  // `servicio_sucursal`—, así que lo garantiza la aplicación en
  // codigoOcupadoEnSucursal (src/lib/data/servicios.ts).
  //
  // Consecuencia para quien cargue datos por script: la base ya NO frena un
  // código repetido. Hay que chequearlo a mano antes de insertar.
);

export const promocionItems = pgTable("promocion_items", {
  id: text("id").primaryKey(),
  promoServicioId: text("promo_servicio_id")
    .notNull()
    .references(() => servicios.id, { onDelete: "cascade" }),
  componenteServicioId: text("componente_servicio_id")
    .notNull()
    .references(() => servicios.id, { onDelete: "cascade" }),
  orden: integer("orden").notNull().default(0),
});

export const horariosSucursal = pgTable("horarios_sucursal", {
  id: text("id").primaryKey(),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id, { onDelete: "cascade" }),
  diaSemana: integer("dia_semana").notNull(),
  apertura: text("apertura").notNull(),
  cierre: text("cierre").notNull(),
});

export const serviciosHorarios = pgTable("servicios_horarios", {
  id: text("id").primaryKey(),
  servicioId: text("servicio_id")
    .notNull()
    .references(() => servicios.id, { onDelete: "cascade" }),
  diaSemana: integer("dia_semana").notNull(),
  apertura: text("apertura").notNull(),
  cierre: text("cierre").notNull(),
});

export const profesionalesAgenda = pgTable("profesionales_agenda", {
  id: text("id").primaryKey(),
  empleadoId: text("empleado_id")
    .notNull()
    .references(() => empleados.id, { onDelete: "cascade" }),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id, { onDelete: "cascade" }),
  especialidad: text("especialidad").notNull(),
  avatarUrl: text("avatar_url").notNull(),
  color: text("color").notNull(),
  bio: text("bio"),
  prioridad: integer("prioridad").notNull().default(0),
  activoPublico: boolean("activo_publico").notNull().default(true),
});

export const profesionalesHorarios = pgTable("profesionales_horarios", {
  id: text("id").primaryKey(),
  empleadoId: text("empleado_id")
    .notNull()
    .references(() => empleados.id, { onDelete: "cascade" }),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id, { onDelete: "cascade" }),
  diaSemana: integer("dia_semana").notNull(),
  apertura: text("apertura").notNull(),
  cierre: text("cierre").notNull(),
});

export const profesionalesServicios = pgTable(
  "profesionales_servicios",
  {
    id: text("id").primaryKey(),
    empleadoId: text("empleado_id")
      .notNull()
      .references(() => empleados.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
    servicioId: text("servicio_id")
      .notNull()
      .references(() => servicios.id, { onDelete: "cascade" }),
  },
  (table) => ({
    empleadoSucursalServicioIdx: uniqueIndex(
      "profesionales_servicios_empleado_sucursal_servicio_uq",
    ).on(table.empleadoId, table.sucursalId, table.servicioId),
    sucursalEmpleadoIdx: index("profesionales_servicios_sucursal_empleado_idx").on(
      table.sucursalId,
      table.empleadoId,
    ),
  }),
);

// Cada insumo pertenece a una sola sucursal: la definición, el costo y el stock
// son propios de esa sede (no hay producto "global" compartido entre sucursales).
export const insumos = pgTable(
  "insumos",
  {
    id: text("id").primaryKey(),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
    nombre: text("nombre").notNull(),
    // Código de la planilla del salón ("INS001", "VPC100"). Ver servicios.codigo.
    codigo: text("codigo"),
    unidadMedida: unidadMedidaEnum("unidad_medida").notNull(),
    tamanoEnvase: doublePrecision("tamano_envase").notNull(),
    precioEnvase: doublePrecision("precio_envase").notNull(),
    precioUnitario: doublePrecision("precio_unitario"),
    rinde: doublePrecision("rinde"),
    umbralStockBajo: doublePrecision("umbral_stock_bajo").notNull(),
    activo: boolean("activo").notNull().default(true),
    // Clasificación bacha/venta (fuente de verdad de "para qué sirve el insumo").
    tipo: insumoTipoEnum("tipo").notNull().default("bacha"),
    // Legacy: se mantiene sincronizado (vendible = tipo === "venta") por compat
    // con lecturas existentes. El código nuevo clasifica por `tipo`.
    vendible: boolean("vendible").notNull().default(false),
    precioVenta: doublePrecision("precio_venta"),
    // Segundo precio para la reventa, el equivalente de servicios.precio_efectivo.
    // null = el producto tiene un solo precio. Ver drizzle/0035.
    precioVentaEfectivo: doublePrecision("precio_venta_efectivo"),
    // Insumos con el mismo grupo (misma sucursal y unidad) se pueden elegir al
    // cobrar en lugar del de la receta: "Color L'Oréal" junta Majirel e Igora.
    // null = no se reemplaza. Ver drizzle/0074.
    grupoReemplazo: text("grupo_reemplazo"),
  },
  (table) => ({
    // Cada sede tiene su catálogo, así que el código es único por sucursal.
    codigoSucursalUq: uniqueIndex("insumos_sucursal_codigo_uq")
      .on(table.sucursalId, table.codigo)
      .where(sql`${table.codigo} is not null`),
  }),
);

// La receta también es por sucursal: el mismo servicio puede consumir distintos
// insumos/cantidades en cada sede. El insumo referenciado pertenece a esa sucursal.
export const recetas = pgTable(
  "recetas",
  {
    id: text("id").primaryKey(),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
    servicioId: text("servicio_id")
      .notNull()
      .references(() => servicios.id, { onDelete: "cascade" }),
    insumoId: text("insumo_id")
      .notNull()
      .references(() => insumos.id, { onDelete: "cascade" }),
    cantidad: doublePrecision("cantidad").notNull(),
    // false = la línea es una propuesta que el salón todavía tiene que confirmar.
    // Cuenta igual para el costo; sólo se marca distinto en pantalla.
    confirmada: boolean("confirmada").notNull().default(true),
  },
  (table) => ({
    // Un insumo no puede estar dos veces en la misma receta: sin esto, volver a
    // correr un script de carga duplicaba las líneas y el costo se sumaba doble.
    servicioInsumoUq: uniqueIndex("recetas_sucursal_servicio_insumo_uq").on(
      table.sucursalId,
      table.servicioId,
      table.insumoId,
    ),
  }),
);

// Relación N:N entre insumos y proveedores: un insumo se puede comprar a varios
// proveedores y un proveedor surte varios insumos.
export const insumoProveedores = pgTable(
  "insumo_proveedores",
  {
    id: text("id").primaryKey(),
    insumoId: text("insumo_id")
      .notNull()
      .references(() => insumos.id, { onDelete: "cascade" }),
    proveedorId: text("proveedor_id")
      .notNull()
      .references(() => proveedores.id, { onDelete: "cascade" }),
  },
  (table) => ({
    uniqueInsumoProveedor: uniqueIndex("insumo_proveedor_unique_idx").on(
      table.insumoId,
      table.proveedorId,
    ),
  }),
);

export const cuentasBancarias = pgTable("cuentas_bancarias", {
  id: text("id").primaryKey(),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id),
  nombre: text("nombre").notNull(),
  tipo: tipoCuentaEnum("tipo").notNull(),
  activo: boolean("activo").notNull().default(true),
  observacion: text("observacion"),
});

export const mediosPago = pgTable("medios_pago", {
  id: text("id").primaryKey(),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id),
  codigo: text("codigo").notNull(),
  nombre: text("nombre").notNull(),
  activo: boolean("activo").notNull().default(true),
  cuentaId: text("cuenta_id").references(() => cuentasBancarias.id),
  recargoPct: doublePrecision("recargo_pct").notNull().default(0),
  // "ARS" salvo USD. Ver drizzle/0055.
  moneda: text("moneda").notNull().default("ARS"),
  /**
   * Si cobrar con este medio hace entrar plata. False para Gift card, Cuenta
   * corriente y las cortesías (el "sin costo influencer" de Centro): la venta
   * se registra y la comisión se paga, pero no entra un peso y por eso no
   * tiene —ni debe tener— cuenta destino. Ver drizzle/0060.
   */
  muevePlata: boolean("mueve_plata").notNull().default(true),
});

export const movimientosBancarios = pgTable(
  "movimientos_bancarios",
  {
    id: text("id").primaryKey(),
    cuentaId: text("cuenta_id")
      .notNull()
      .references(() => cuentasBancarias.id),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    tipo: tipoMovBancarioEnum("tipo").notNull(),
    monto: doublePrecision("monto").notNull(),
    sucursalId: text("sucursal_id").references(() => sucursales.id),
    refTipo: text("ref_tipo"),
    refId: text("ref_id"),
    descripcion: text("descripcion"),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
  },
  (table) => ({
    cuentaFechaIdx: index("mov_bancarios_cuenta_fecha_idx").on(
      table.cuentaId,
      table.fecha,
    ),
    refIdx: index("mov_bancarios_ref_idx").on(table.refTipo, table.refId),
  }),
);

// Impuestos configurables por cuenta (autogestionables). Cada ingreso/egreso
// real que impacta una cuenta genera automáticamente un movimiento de tipo
// "impuesto" por cada impuesto activo cuya `base` aplique. Ver
// emitMovimientoBancarioTx.
export const cuentaImpuestos = pgTable(
  "cuenta_impuestos",
  {
    id: text("id").primaryKey(),
    cuentaId: text("cuenta_id")
      .notNull()
      .references(() => cuentasBancarias.id, { onDelete: "cascade" }),
    nombre: text("nombre").notNull(),
    alicuotaPct: doublePrecision("alicuota_pct").notNull(),
    base: impuestoBaseEnum("base").notNull(),
    activo: boolean("activo").notNull().default(true),
  },
  (table) => ({
    cuentaIdx: index("cuenta_impuestos_cuenta_idx").on(table.cuentaId),
  }),
);

export const rubrosGasto = pgTable("rubros_gasto", {
  id: text("id").primaryKey(),
  rubro: text("rubro").notNull(),
  subrubro: text("subrubro"),
  activo: boolean("activo").notNull().default(true),
  // Grupo 1 a 6 (ver src/lib/grupos-gasto.ts). Del 1 al 5 son costos de operar
  // el salón; el 6 va bajo la línea (retiros, aportes, deuda, inversión). El
  // tipo operativo/no operativo NO se guarda: se deriva del grupo, para que no
  // puedan quedar contradiciéndose. Ver drizzle/0043.
  grupo: integer("grupo"),
});

export const motivosDescuento = pgTable("motivos_descuento", {
  id: text("id").primaryKey(),
  nombre: text("nombre").notNull(),
  activo: boolean("activo").notNull().default(true),
  // Cuando es true, las ventas con este motivo no le bajan la comisión a la
  // empleada: el descuento lo pone el local. Es para los motivos donde el
  // servicio se regala por decisión del negocio (publicidad, canje con
  // influencers) y la chica igual trabajó. Se define acá, una vez, y no ticket
  // por ticket: si no, alcanza con que alguien se olvide para que esa comisión
  // salga distinta a todas las demás y recién se note al liquidar.
  comisionIgnoraDescuento: boolean("comision_ignora_descuento")
    .notNull()
    .default(false),
  // Si este descuento se carga en pesos o en porcentaje. Lo sabe el motivo:
  // un pack es "$10.000 menos", un descuento de familia es "35% off". Sin
  // esto había que traducir de cabeza en el mostrador. null = sin preferencia.
  descuentoTipoDefault: text("descuento_tipo_default").$type<"pct" | "monto">(),
});

// Tablas puente de membresía por sucursal: la definición del catálogo es global,
// pero cada sucursal ve/gestiona solo las suyas. (Insumos y recetas NO usan este
// patrón: pertenecen directamente a una sucursal vía su columna sucursal_id.)
export const proveedorSucursal = pgTable(
  "proveedor_sucursal",
  {
    id: text("id").primaryKey(),
    proveedorId: text("proveedor_id")
      .notNull()
      .references(() => proveedores.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
  },
  (table) => ({
    uniqueProveedorSucursal: uniqueIndex("proveedor_sucursal_uq").on(
      table.proveedorId,
      table.sucursalId,
    ),
  }),
);

export const rubroSucursal = pgTable(
  "rubro_sucursal",
  {
    id: text("id").primaryKey(),
    rubroId: text("rubro_id")
      .notNull()
      .references(() => rubrosGasto.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
  },
  (table) => ({
    uniqueRubroSucursal: uniqueIndex("rubro_sucursal_uq").on(
      table.rubroId,
      table.sucursalId,
    ),
  }),
);

export const motivoSucursal = pgTable(
  "motivo_sucursal",
  {
    id: text("id").primaryKey(),
    motivoId: text("motivo_id")
      .notNull()
      .references(() => motivosDescuento.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
  },
  (table) => ({
    uniqueMotivoSucursal: uniqueIndex("motivo_sucursal_uq").on(
      table.motivoId,
      table.sucursalId,
    ),
  }),
);

export const clienteSucursal = pgTable(
  "cliente_sucursal",
  {
    id: text("id").primaryKey(),
    clienteId: text("cliente_id")
      .notNull()
      .references(() => clientes.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
  },
  (table) => ({
    uniqueClienteSucursal: uniqueIndex("cliente_sucursal_uq").on(
      table.clienteId,
      table.sucursalId,
    ),
  }),
);

// Sirve también para promociones (son filas de servicios con es_promo=true).
export const servicioSucursal = pgTable(
  "servicio_sucursal",
  {
    id: text("id").primaryKey(),
    servicioId: text("servicio_id")
      .notNull()
      .references(() => servicios.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
  },
  (table) => ({
    uniqueServicioSucursal: uniqueIndex("servicio_sucursal_uq").on(
      table.servicioId,
      table.sucursalId,
    ),
  }),
);

export const stockSucursal = pgTable(
  "stock_sucursal",
  {
    id: text("id").primaryKey(),
    insumoId: text("insumo_id")
      .notNull()
      .references(() => insumos.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id, { onDelete: "cascade" }),
    // Total: depósito + exhibición. Lo exhibido es la diferencia.
    cantidad: doublePrecision("cantidad").notNull(),
    // Parte guardada en depósito (reventa). Los de bacha la dejan en 0.
    cantidadDeposito: doublePrecision("cantidad_deposito").notNull().default(0),
  },
  (table) => ({
    uniqueStock: index("stock_sucursal_unique_idx").on(table.insumoId, table.sucursalId),
  }),
);

export const movimientosStock = pgTable("movimientos_stock", {
  id: text("id").primaryKey(),
  insumoId: text("insumo_id")
    .notNull()
    .references(() => insumos.id),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id),
  tipo: tipoMovimientoStockEnum("tipo").notNull(),
  cantidad: doublePrecision("cantidad").notNull(),
  motivo: text("motivo"),
  refTipo: text("ref_tipo"),
  refId: text("ref_id"),
  usuarioId: uuid("usuario_id")
    .notNull()
    .references(() => profiles.userId),
  fecha: timestamp("fecha", { withTimezone: true }).notNull(),
  // Costo por unidad base congelado al momento del movimiento. Hoy sólo lo
  // llena el retiro para uso interno: el consumo de un mes no tiene que
  // moverse si después cambia el precio de compra.
  costoUnitario: doublePrecision("costo_unitario"),
  // Quién retiró el producto (uso interno). No es usuarioId, que es quién lo
  // cargó en el sistema.
  empleadoId: text("empleado_id").references(() => empleados.id),
  // De qué lugar entró o salió: 'deposito' | 'exhibicion' (ver
  // src/lib/stock-ubicacion.ts). Null en los movimientos de antes de 0071.
  ubicacion: text("ubicacion").$type<UbicacionStock>(),
});

// Un conteo físico cargado de una vez. `fecha` es cuándo se contó: el sistema
// se compara contra lo que había a esa hora. Ver drizzle/0076.
export const conteosStock = pgTable(
  "conteos_stock",
  {
    id: text("id").primaryKey(),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    cargadoEn: timestamp("cargado_en", { withTimezone: true }).notNull().defaultNow(),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    contadoPor: text("contado_por"),
    nota: text("nota"),
  },
  (table) => ({
    sucursalFecha: index("conteos_stock_sucursal_fecha_idx").on(table.sucursalId, table.fecha),
  }),
);

// En unidad base del insumo. Los *_deposito sólo en reventa.
export const conteoStockItems = pgTable(
  "conteo_stock_items",
  {
    id: text("id").primaryKey(),
    conteoId: text("conteo_id")
      .notNull()
      .references(() => conteosStock.id, { onDelete: "cascade" }),
    insumoId: text("insumo_id")
      .notNull()
      .references(() => insumos.id),
    sistema: doublePrecision("sistema").notNull(),
    contado: doublePrecision("contado").notNull(),
    sistemaDeposito: doublePrecision("sistema_deposito"),
    contadoDeposito: doublePrecision("contado_deposito"),
    costoUnitario: doublePrecision("costo_unitario"),
  },
  (table) => ({
    conteo: index("conteo_stock_items_conteo_idx").on(table.conteoId),
  }),
);

export const ingresos =pgTable("ingresos", {
  id: text("id").primaryKey(),
  fecha: timestamp("fecha", { withTimezone: true }).notNull(),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id),
  clienteId: text("cliente_id").references(() => clientes.id),
  subtotal: doublePrecision("subtotal").notNull(),
  descuentoPct: doublePrecision("descuento_pct").notNull().default(0),
  descuentoMonto: doublePrecision("descuento_monto").notNull().default(0),
  descuentoMotivoId: text("descuento_motivo_id").references(
    () => motivosDescuento.id,
  ),
  total: doublePrecision("total").notNull(),
  mp1Id: text("mp1_id")
    .notNull()
    .references(() => mediosPago.id),
  valor1: doublePrecision("valor1").notNull(),
  mp1CuentaId: text("mp1_cuenta_id").references(() => cuentasBancarias.id),
  mp2Id: text("mp2_id").references(() => mediosPago.id),
  valor2: doublePrecision("valor2"),
  mp2CuentaId: text("mp2_cuenta_id").references(() => cuentasBancarias.id),
  // Tercer medio: dos gift cards + transferencia, por ejemplo. Ver drizzle/0075.
  mp3Id: text("mp3_id").references(() => mediosPago.id),
  valor3: doublePrecision("valor3"),
  mp3CuentaId: text("mp3_cuenta_id").references(() => cuentasBancarias.id),
  // Cotización usada si se cobró en otra moneda. Lo guardado en valor1/valor2
  // siempre son PESOS; esto es lo que permite explicar de dónde salieron.
  // Ver drizzle/0055.
  cotizacion: doublePrecision("cotizacion"),
  observacion: text("observacion"),
  usuarioId: uuid("usuario_id")
    .notNull()
    .references(() => profiles.userId),
  anulado: boolean("anulado").notNull().default(false),
  // Revisión de la venta: null = sin revisar, "ok" = correcta, "error" = con error.
  revision: text("revision"),
  revisionNota: text("revision_nota"),
  revisadoPor: uuid("revisado_por").references(() => profiles.userId),
  revisadoEn: timestamp("revisado_en", { withTimezone: true }),
});

export const ingresoLineas = pgTable("ingreso_lineas", {
  id: text("id").primaryKey(),
  ingresoId: text("ingreso_id")
    .notNull()
    .references(() => ingresos.id, { onDelete: "cascade" }),
  servicioId: text("servicio_id").references(() => servicios.id),
  insumoId: text("insumo_id").references(() => insumos.id),
  empleadoId: text("empleado_id").references(() => empleados.id),
  precioEfectivo: doublePrecision("precio_efectivo").notNull(),
  cantidad: doublePrecision("cantidad").notNull(),
  subtotal: doublePrecision("subtotal").notNull(),
  comisionPct: doublePrecision("comision_pct").notNull(),
  comisionMonto: doublePrecision("comision_monto").notNull(),
  // Sobre qué precio se calculó la comisión de esta línea. true = sobre lo que
  // se cobró (la empleada absorbe el descuento), false = sobre el precio de
  // lista (lo absorbe el local). Se guarda porque si no, mirando el ticket no
  // hay forma de saber por qué la comisión es la que es.
  soportaDescuento: boolean("soporta_descuento").notNull().default(true),
  // Trazabilidad: si esta línea proviene de una promo, apunta al servicio-promo.
  promoServicioId: text("promo_servicio_id").references(() => servicios.id),
  // Tintura que se usó en vez de la de la receta: {insumo de la receta: insumo
  // usado}. Solo los que cambiaron; null = lo de la receta. Ver drizzle/0074.
  reemplazos: jsonb("reemplazos").$type<Record<string, string>>(),
});

export const egresos = pgTable("egresos", {
  id: text("id").primaryKey(),
  fecha: timestamp("fecha", { withTimezone: true }).notNull(),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id),
  rubroId: text("rubro_id")
    .notNull()
    .references(() => rubrosGasto.id),
  insumoId: text("insumo_id").references(() => insumos.id),
  proveedorId: text("proveedor_id").references(() => proveedores.id),
  cantidad: doublePrecision("cantidad"),
  valor: doublePrecision("valor").notNull(),
  // Nullable: un gasto que queda a pagar (cuenta corriente del proveedor)
  // todavía no tiene medio de pago. Se completa al marcarlo pagado, que es
  // cuando la plata sale de verdad. Ver drizzle/0041.
  mpId: text("mp_id").references(() => mediosPago.id),
  mp1CuentaId: text("mp1_cuenta_id").references(() => cuentasBancarias.id),
  mp2Id: text("mp2_id").references(() => mediosPago.id),
  valor2: doublePrecision("valor2"),
  mp2CuentaId: text("mp2_cuenta_id").references(() => cuentasBancarias.id),
  // De que venta salio, cuando lo genero el sistema. Hoy solo lo usa el costo
  // de las gift cards de cortesia: permite darlo de baja si la venta se anula.
  // Ver drizzle/0053.
  ingresoId: text("ingreso_id").references(() => ingresos.id, { onDelete: "set null" }),
  observacion: text("observacion"),
  // Numero de factura o remito. Lo escribian a mano en observacion, cada vez
  // con un formato distinto, asi que no se podia buscar una factura ni cruzar
  // la cuenta corriente contra los papeles del proveedor. Ver drizzle/0068.
  comprobante: text("comprobante"),
  pagado: boolean("pagado").notNull().default(false),
  // La parte de la factura que ya estaba pagada con pagos a cuenta cuando se la
  // marcó pagada: esa no sale de la caja de nuevo. Ver drizzle/0079.
  cubiertoACuenta: doublePrecision("cubierto_a_cuenta"),
  // Anulado: el gasto no se borra, se marca, y las lecturas lo filtran. Ver
  // drizzle/0034_egresos_anulado.sql.
  anulado: boolean("anulado").notNull().default(false),
  usuarioId: uuid("usuario_id")
    .notNull()
    .references(() => profiles.userId),
});

export const cierresCaja = pgTable("cierres_caja", {
  id: text("id").primaryKey(),
  sucursalId: text("sucursal_id")
    .notNull()
    .references(() => sucursales.id),
  fecha: text("fecha").notNull(),
  saldoInicialEf: doublePrecision("saldo_inicial_ef").notNull(),
  saldoBanco: doublePrecision("saldo_banco").notNull(),
  billetes: jsonb("billetes").$type<Record<string, number>>().notNull(),
  ingresosEf: doublePrecision("ingresos_ef").notNull(),
  egresosEf: doublePrecision("egresos_ef").notNull(),
  ingresosBanc: doublePrecision("ingresos_banc").notNull(),
  egresosBanc: doublePrecision("egresos_banc").notNull(),
  cobrosTc: doublePrecision("cobros_tc").notNull(),
  cobrosTd: doublePrecision("cobros_td").notNull(),
  vouchers: doublePrecision("vouchers").notNull(),
  giftcards: doublePrecision("giftcards").notNull(),
  autoconsumos: doublePrecision("autoconsumos").notNull(),
  cheques: doublePrecision("cheques").notNull(),
  aportes: doublePrecision("aportes").notNull(),
  ingresosCc: doublePrecision("ingresos_cc").notNull(),
  anticipos: doublePrecision("anticipos").notNull(),
  observacion: text("observacion"),
  cerradoPor: uuid("cerrado_por")
    .notNull()
    .references(() => profiles.userId),
  fechaCierre: timestamp("fecha_cierre", { withTimezone: true }).notNull(),
});

export const aperturasCaja = pgTable(
  "aperturas_caja",
  {
    id: text("id").primaryKey(),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fecha: text("fecha").notNull(),
    abiertoPor: uuid("abierto_por")
      .notNull()
      .references(() => profiles.userId),
    fechaApertura: timestamp("fecha_apertura", { withTimezone: true }).notNull(),
    observacion: text("observacion"),
  },
  (table) => ({
    sucursalFechaIdx: uniqueIndex("aperturas_caja_sucursal_fecha_idx").on(
      table.sucursalId,
      table.fecha,
    ),
  }),
);

export const aperturaCajaCuentas = pgTable(
  "apertura_caja_cuentas",
  {
    id: text("id").primaryKey(),
    aperturaId: text("apertura_id")
      .notNull()
      .references(() => aperturasCaja.id, { onDelete: "cascade" }),
    cuentaId: text("cuenta_id")
      .notNull()
      .references(() => cuentasBancarias.id),
    saldoEsperado: doublePrecision("saldo_esperado").notNull(),
    saldoDeclarado: doublePrecision("saldo_declarado").notNull(),
  },
  (table) => ({
    aperturaIdx: index("apertura_caja_cuentas_apertura_idx").on(
      table.aperturaId,
    ),
  }),
);

export const cierreCajaCuentas = pgTable(
  "cierre_caja_cuentas",
  {
    id: text("id").primaryKey(),
    cierreId: text("cierre_id")
      .notNull()
      .references(() => cierresCaja.id, { onDelete: "cascade" }),
    cuentaId: text("cuenta_id")
      .notNull()
      .references(() => cuentasBancarias.id),
    saldoEsperado: doublePrecision("saldo_esperado").notNull(),
    saldoContado: doublePrecision("saldo_contado").notNull(),
  },
  (table) => ({
    cierreIdx: index("cierre_caja_cuentas_cierre_idx").on(table.cierreId),
  }),
);

export const turnos = pgTable(
  "turnos",
  {
    id: text("id").primaryKey(),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    servicioId: text("servicio_id")
      .notNull()
      .references(() => servicios.id),
    profesionalId: text("profesional_id")
      .notNull()
      .references(() => empleados.id),
    clienteId: text("cliente_id")
      .notNull()
      .references(() => clientes.id),
    fechaTurno: text("fecha_turno").notNull(),
    hora: text("hora").notNull(),
    duracionMin: integer("duracion_min").notNull(),
    estado: turnoEstadoEnum("estado").notNull(),
    canal: turnoCanalEnum("canal").notNull(),
    observacion: text("observacion"),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull(),
    creadoPorUsuarioId: uuid("creado_por_usuario_id").references(() => profiles.userId),
    actualizadoEn: timestamp("actualizado_en", { withTimezone: true }),
    actualizadoPorUsuarioId: uuid("actualizado_por_usuario_id").references(() => profiles.userId),
    origen: origenTurnoEnum("origen").notNull(),
    sinPreferencia: boolean("sin_preferencia").notNull().default(false),
    tokenAcceso: text("token_acceso").notNull(),
    tokenExpiraEn: timestamp("token_expira_en", { withTimezone: true }).notNull(),
    confirmacionEnviadaEn: timestamp("confirmacion_enviada_en", { withTimezone: true }),
    recordatorio2hEnviadoEn: timestamp("recordatorio_2h_enviado_en", { withTimezone: true }),
  },
  (table) => ({
    tokenAccesoIdx: uniqueIndex("turnos_token_acceso_uq").on(table.tokenAcceso),
    clienteIdx: index("turnos_cliente_id_idx").on(table.clienteId),
    // La agenda filtra siempre por sucursal + fecha (día y rangos semanal/
    // mensual). Índice compuesto para evitar scans secuenciales al crecer.
    sucursalFechaIdx: index("turnos_sucursal_fecha_idx").on(
      table.sucursalId,
      table.fechaTurno,
    ),
  }),
);

export const turnoEventos = pgTable("turno_eventos", {
  id: text("id").primaryKey(),
  turnoId: text("turno_id")
    .notNull()
    .references(() => turnos.id, { onDelete: "cascade" }),
  tipo: turnoEventoTipoEnum("tipo").notNull(),
  actorUsuarioId: uuid("actor_usuario_id").references(() => profiles.userId),
  fecha: timestamp("fecha", { withTimezone: true }).notNull(),
  detalle: text("detalle"),
});

export const integracionesManychat = pgTable("integraciones_manychat", {
  sucursalId: text("sucursal_id")
    .primaryKey()
    .references(() => sucursales.id, { onDelete: "cascade" }),
  apiKey: text("api_key").notNull(),
  numeroWhatsappE164: text("numero_whatsapp_e164").notNull(),
  flowNsConfirmacion: text("flow_ns_confirmacion"),
  flowNsRecordatorio2h: text("flow_ns_recordatorio_2h"),
  flowNsCancelacion: text("flow_ns_cancelacion"),
  flowNsReprogramacion: text("flow_ns_reprogramacion"),
  activo: boolean("activo").notNull().default(true),
  creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  actualizadoEn: timestamp("actualizado_en", { withTimezone: true }),
});

export const whatsappEnvios = pgTable(
  "whatsapp_envios",
  {
    id: text("id").primaryKey(),
    turnoId: text("turno_id").references(() => turnos.id, { onDelete: "set null" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    clienteId: text("cliente_id").references(() => clientes.id, { onDelete: "set null" }),
    telefonoDestinoE164: text("telefono_destino_e164").notNull(),
    tipo: whatsappEnvioTipoEnum("tipo").notNull(),
    estado: whatsappEnvioEstadoEnum("estado").notNull(),
    flowNs: text("flow_ns"),
    payload: jsonb("payload"),
    respuesta: jsonb("respuesta"),
    errorDetalle: text("error_detalle"),
    enviadoEn: timestamp("enviado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    turnoIdx: index("whatsapp_envios_turno_idx").on(table.turnoId),
    tipoIdx: index("whatsapp_envios_tipo_idx").on(table.tipo),
  }),
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.userId, { onDelete: "cascade" }),
    // Nullable: el dueño y las encargadas no tienen ficha de empleada y también
    // se suscriben. La suscripción cuelga de user_id; empleado_id es sólo el
    // atajo para notificar "a esta empleada" sin resolver el profile.
    empleadoId: text("empleado_id").references(() => empleados.id, {
      onDelete: "cascade",
    }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    activo: boolean("activo").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (table) => ({
    endpointIdx: uniqueIndex("push_subscriptions_endpoint_uq").on(table.endpoint),
    empleadoActivoIdx: index("push_subscriptions_empleado_activo_idx").on(
      table.empleadoId,
      table.activo,
    ),
    userActivoIdx: index("push_subscriptions_user_activo_idx").on(
      table.userId,
      table.activo,
    ),
  }),
);

export const pushNotificationQueue = pgTable(
  "push_notification_queue",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    titulo: text("titulo").notNull(),
    cuerpo: text("cuerpo").notNull(),
    url: text("url").notNull(),
    tipo: text("tipo").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (table) => ({
    subscriptionPendienteIdx: index("push_notification_queue_sub_pending_idx").on(
      table.subscriptionId,
      table.deliveredAt,
      table.createdAt,
    ),
  }),
);

export const liquidaciones = pgTable(
  "liquidaciones",
  {
    id: text("id").primaryKey(),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    empleadoId: text("empleado_id")
      .notNull()
      .references(() => empleados.id),
    periodoDesde: date("periodo_desde").notNull(),
    periodoHasta: date("periodo_hasta").notNull(),
    totalServicios: integer("total_servicios").notNull().default(0),
    diasTrabajados: integer("dias_trabajados").notNull().default(0),
    totalComision: doublePrecision("total_comision").notNull().default(0),
    horasTrabajadas: doublePrecision("horas_trabajadas").notNull().default(0),
    valorHora: doublePrecision("valor_hora").notNull().default(0),
    sueldoHoras: doublePrecision("sueldo_horas").notNull().default(0),
    sueldoBasico: doublePrecision("sueldo_basico").notNull().default(0),
    viaticoPorDia: doublePrecision("viatico_por_dia").notNull().default(0),
    diasViatico: doublePrecision("dias_viatico").notNull().default(0),
    totalViatico: doublePrecision("total_viatico").notNull().default(0),
    totalAnticipos: doublePrecision("total_anticipos").notNull().default(0),
    /**
     * Lo descontado por conceptos que NO sacaron plata de la caja: un curso,
     * un producto que se llevó. Aparte de los anticipos a propósito — el
     * anticipo ya salió del cajón y esto no. Ver drizzle/0064.
     */
    totalDescuentos: doublePrecision("total_descuentos").notNull().default(0),
    /** Horas extra anotadas por día. Aparte de sueldoHoras, que es su jornada. */
    totalHorasExtra: doublePrecision("total_horas_extra").notNull().default(0),
    totalPagar: doublePrecision("total_pagar").notNull().default(0),
    /**
     * Lo que de verdad se entrego. Vacio = se pago el total. El salon paga
     * redondeado y la diferencia queda a favor de la empleada. Ver 0063.
     */
    totalPagado: doublePrecision("total_pagado"),
    /** Cuanto de lo que se debia de antes entro en ESTA liquidacion. */
    arrastre: doublePrecision("arrastre").notNull().default(0),
    estado: liquidacionEstadoEnum("estado").notNull().default("pendiente"),
    mpId: text("mp_id").references(() => mediosPago.id),
    // Segundo medio: parte en efectivo y parte por transferencia es como se
    // paga de verdad cuando la caja no tiene todo el sueldo. Ver drizzle/0054.
    mp2Id: text("mp2_id").references(() => mediosPago.id),
    valor2: doublePrecision("valor2"),
    fechaPago: timestamp("fecha_pago", { withTimezone: true }),
    observacion: text("observacion"),
    egresoId: text("egreso_id"),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sucursalPeriodoIdx: index("liquidaciones_sucursal_periodo_idx").on(
      table.sucursalId,
      table.periodoDesde,
      table.periodoHasta,
    ),
    empleadoEstadoIdx: index("liquidaciones_empleado_estado_idx").on(
      table.empleadoId,
      table.estado,
    ),
  }),
);

export const liquidacionLineas = pgTable(
  "liquidacion_lineas",
  {
    id: text("id").primaryKey(),
    liquidacionId: text("liquidacion_id")
      .notNull()
      .references(() => liquidaciones.id, { onDelete: "cascade" }),
    ingresoLineaId: text("ingreso_linea_id").references(() => ingresoLineas.id, {
      onDelete: "set null",
    }),
    ingresoId: text("ingreso_id"),
    fecha: date("fecha").notNull(),
    servicioNombre: text("servicio_nombre").notNull(),
    precio: doublePrecision("precio").notNull(),
    comisionPct: doublePrecision("comision_pct").notNull(),
    comisionMonto: doublePrecision("comision_monto").notNull(),
  },
  (table) => ({
    liqIdx: index("liquidacion_lineas_liq_idx").on(table.liquidacionId),
    ingresoLineaUnq: uniqueIndex("liquidacion_lineas_unq_ingreso_linea_idx").on(
      table.ingresoLineaId,
    ),
  }),
);

export const movimientosCc = pgTable(
  "movimientos_cc",
  {
    id: text("id").primaryKey(),
    clienteId: text("cliente_id")
      .notNull()
      .references(() => clientes.id, { onDelete: "cascade" }),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    tipo: text("tipo").notNull(), // "cargo" | "pago"
    monto: doublePrecision("monto").notNull(),
    sucursalId: text("sucursal_id").references(() => sucursales.id),
    mpId: text("mp_id").references(() => mediosPago.id),
    refTipo: text("ref_tipo"),
    refId: text("ref_id"),
    descripcion: text("descripcion"),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    clienteFechaIdx: index("mov_cc_cliente_fecha_idx").on(
      table.clienteId,
      table.fecha,
    ),
    refIdx: index("mov_cc_ref_idx").on(table.refTipo, table.refId),
  }),
);

export const anticipos = pgTable(
  "anticipos",
  {
    id: text("id").primaryKey(),
    empleadoId: text("empleado_id")
      .notNull()
      .references(() => empleados.id),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    /**
     * Dia en que se descuenta del sueldo, cuando no es el de la entrega. El
     * salon acuerda con la chica descontarlo mas adelante y la plata igual
     * sale hoy. Vacio = se descuenta en su propia fecha. Ver drizzle/0062.
     */
    fechaDescuento: date("fecha_descuento"),
    monto: doublePrecision("monto").notNull(),
    mpId: text("mp_id").references(() => mediosPago.id),
    egresoId: text("egreso_id").references(() => egresos.id),
    liquidacionId: text("liquidacion_id").references(() => liquidaciones.id),
    observacion: text("observacion"),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    empleadoLiqIdx: index("anticipos_empleado_liq_idx").on(
      table.empleadoId,
      table.liquidacionId,
    ),
    empleadoFechaIdx: index("anticipos_empleado_fecha_idx").on(
      table.empleadoId,
      table.fecha,
    ),
  }),
);

// Gift cards. Ver drizzle/0027_gift_cards.sql para el porqué del modelo; en
// resumen: emitir una tarjeta NO es una venta, así que no escribe en `ingresos`.
//
// `estado` sólo guarda 'activa' | 'anulada'. "Canjeada" y "vencida" se deducen
// del saldo y de vence_el al leer (src/lib/gift-card-estado.ts): son datos que
// ya están en los números y el vencimiento además no es terminal, porque el
// salón hace excepciones con la fecha.
export const giftCards = pgTable(
  "gift_cards",
  {
    id: text("id").primaryKey(),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    codigo: text("codigo").notNull(),
    importe: doublePrecision("importe").notNull(),
    /**
     * Lo que realmente pagaron, cuando no es el importe. Null = se cobro el
     * importe, que es el caso normal. Existe para la gift card con descuento:
     * la tarjeta vale $100.000 y entran $60.000. Ver drizzle/0059.
     */
    cobrado: doublePrecision("cobrado"),
    /**
     * Con qué medio se pagó. Null en cortesías, en las de antes del sistema y
     * en las viejas que entraron a una cuenta compartida por varios medios
     * (Débito y Crédito van los dos a Macro). Ver drizzle/0078.
     */
    mpId: text("mp_id").references(() => mediosPago.id),
    saldo: doublePrecision("saldo").notNull(),
    estado: text("estado").notNull().default("activa"), // "activa" | "anulada"
    fechaEmision: timestamp("fecha_emision", { withTimezone: true }).notNull(),
    venceEl: date("vence_el"),
    compradora: text("compradora"),
    /**
     * Cliente que la compró, sólo cuando queda fiada a su cuenta corriente:
     * para cargarle la deuda hace falta un cliente, no un nombre escrito.
     * Ver drizzle/0061.
     */
    compradoraClienteId: text("compradora_cliente_id").references(
      () => clientes.id,
    ),
    beneficiaria: text("beneficiaria"),
    observacion: text("observacion"),
    /**
     * De donde salio la tarjeta: "venta" | "pre_sistema" | "cortesia".
     * Ver drizzle/0052. Reemplaza a emitidaPreSistema, que mezclaba el hecho
     * (no entro plata) con el motivo (ya se habia cobrado antes), y por eso la
     * pantalla afirmaba de una cortesia que su venta ya estaba facturada.
     */
    origen: text("origen").notNull().default("venta"),
    /** Derivado de origen. Se sigue escribiendo pero ya no lo lee nadie. */
    emitidaPreSistema: boolean("emitida_pre_sistema").notNull().default(false),
    /**
     * Pack de sesiones: cuántas incluye y cuánto vale cada una.
     *
     * NULL las dos = tarjeta de plata común, se canjea por cualquier monto.
     * Cargadas = cada canje tiene que ser exactamente de `precioSesion`, y lo
     * que queda se lee en sesiones y no en pesos. Ver drizzle/0069.
     */
    sesiones: integer("sesiones"),
    precioSesion: doublePrecision("precio_sesion"),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    // Único POR SUCURSAL: cada salón numera sus tarjetas por su cuenta y una
    // gift card sólo se canjea donde se vendió. Sobre upper() para que no entre
    // un duplicado por diferencia de mayúsculas.
    sucursalCodigoUq: uniqueIndex("gift_cards_sucursal_codigo_uq").on(
      table.sucursalId,
      sql`upper(${table.codigo})`,
    ),
    sucursalEstadoIdx: index("gift_cards_sucursal_estado_idx").on(
      table.sucursalId,
      table.estado,
    ),
  }),
);

// Historial append-only de cada tarjeta. `monto` va firmado (la emisión suma, el
// canje resta) y `saldo_resultante` se guarda redundante a propósito, para poder
// auditar el historial sin recalcular la suma entera.
export const giftCardMovimientos = pgTable(
  "gift_card_movimientos",
  {
    id: text("id").primaryKey(),
    giftCardId: text("gift_card_id")
      .notNull()
      .references(() => giftCards.id, { onDelete: "cascade" }),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    // "emision" | "canje" | "anulacion" | "ajuste" | "correccion_codigo"
    tipo: text("tipo").notNull(),
    monto: doublePrecision("monto").notNull().default(0),
    saldoResultante: doublePrecision("saldo_resultante").notNull(),
    // Sin foreign key, igual que movimientos_cc y liquidacion_lineas: las ventas
    // no se borran nunca (se anulan), así que la FK sólo ataría el orden de los
    // inserts sin proteger de nada.
    ingresoId: text("ingreso_id"),
    descripcion: text("descripcion"),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tarjetaFechaIdx: index("gift_card_mov_tarjeta_fecha_idx").on(
      table.giftCardId,
      table.fecha,
    ),
    ingresoIdx: index("gift_card_mov_ingreso_idx").on(table.ingresoId),
  }),
);


// Viáticos cargados a mano, por empleada y por día. Ver drizzle/0032_viaticos.sql
// para el porqué: antes salían de un monto fijo en la ficha multiplicado por una
// cantidad de días que el sistema adivinaba contando ventas.
export const viaticos = pgTable(
  "viaticos",
  {
    id: text("id").primaryKey(),
    empleadoId: text("empleado_id")
      .notNull()
      .references(() => empleados.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fecha: date("fecha").notNull(),
    monto: doublePrecision("monto").notNull(),
    /** La plata ya se le dio: entonces hay egreso y no se vuelve a pagar al liquidar. */
    pagado: boolean("pagado").notNull().default(false),
    egresoId: text("egreso_id").references(() => egresos.id),
    liquidacionId: text("liquidacion_id").references(() => liquidaciones.id),
    observacion: text("observacion"),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    empleadoFechaUq: uniqueIndex("viaticos_empleado_fecha_uq").on(
      table.empleadoId,
      table.fecha,
    ),
    sucursalFechaIdx: index("viaticos_sucursal_fecha_idx").on(
      table.sucursalId,
      table.fecha,
    ),
    liquidacionIdx: index("viaticos_liquidacion_idx").on(table.liquidacionId),
  }),
);

/**
 * Horas extra de las de sueldo fijo, anotadas el día que se hacen. No mueven
 * plata: las suma la próxima liquidación. Ver drizzle/0080.
 */
export const horasExtra = pgTable(
  "horas_extra",
  {
    id: text("id").primaryKey(),
    empleadoId: text("empleado_id")
      .notNull()
      .references(() => empleados.id),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fecha: date("fecha").notNull(),
    horas: doublePrecision("horas").notNull(),
    /** Copiado de la ficha al cargarlas, y editable. */
    valorHora: doublePrecision("valor_hora").notNull(),
    motivo: text("motivo").notNull(),
    liquidacionId: text("liquidacion_id").references(() => liquidaciones.id),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    empleadoLiqIdx: index("horas_extra_empleado_liq_idx").on(
      table.empleadoId,
      table.liquidacionId,
    ),
  }),
);

export const schema = {
  authUsers,
  profiles,
  sucursales,
  empleados,
  clientes,
  clienteFichaRegistros,
  proveedores,
  servicios,
  promocionItems,
  horariosSucursal,
  serviciosHorarios,
  profesionalesAgenda,
  profesionalesHorarios,
  profesionalesServicios,
  insumos,
  recetas,
  insumoProveedores,
  mediosPago,
  cuentasBancarias,
  movimientosBancarios,
  cuentaImpuestos,
  rubrosGasto,
  motivosDescuento,
  stockSucursal,
  movimientosStock,
  conteosStock,
  conteoStockItems,
  ingresos,
  ingresoLineas,
  egresos,
  cierresCaja,
  turnos,
  turnoEventos,
  integracionesManychat,
  whatsappEnvios,
  pushSubscriptions,
  pushNotificationQueue,
  liquidaciones,
  liquidacionLineas,
  movimientosCc,
  anticipos,
  giftCards,
  giftCardMovimientos,
};

/**
 * Pagos a cuenta de un proveedor.
 *
 * El salón nunca paga una factura entera: paga montos sueltos todas las
 * semanas. Las facturas impagas suman deuda y estos pagos la bajan, sin tener
 * que decir a qué factura va cada uno. Ver drizzle/0058.
 */
export const pagosProveedor = pgTable(
  "pagos_proveedor",
  {
    id: text("id").primaryKey(),
    proveedorId: text("proveedor_id")
      .notNull()
      .references(() => proveedores.id, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    monto: doublePrecision("monto").notNull(),
    mpId: text("mp_id").references(() => mediosPago.id),
    mpCuentaId: text("mp_cuenta_id").references(() => cuentasBancarias.id),
    observacion: text("observacion"),
    // Un pago mueve plata, así que no se borra: se anula y se revierte.
    anulado: boolean("anulado").notNull().default(false),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    provFechaIdx: index("pagos_proveedor_prov_idx").on(
      table.proveedorId,
      table.fecha,
    ),
  }),
);

/**
 * Lo que se le cobra a una empleada sin que salga plata de la caja.
 *
 * No es un anticipo: un anticipo SACA plata del cajón el día que se da. Esto
 * es un curso, un producto que se llevó, lo que el salón le descuenta el
 * sábado y nunca movió efectivo. "Para muchos items que no salen de la caja
 * hasta el día del pago del sábado". Ver drizzle/0064.
 */
export const descuentos = pgTable(
  "descuentos",
  {
    id: text("id").primaryKey(),
    empleadoId: text("empleado_id")
      .notNull()
      .references(() => empleados.id),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fecha: timestamp("fecha", { withTimezone: true }).notNull(),
    /** Día en que se descuenta, si se acordó para más adelante. */
    fechaDescuento: date("fecha_descuento"),
    monto: doublePrecision("monto").notNull(),
    /** Por qué se le descuenta. Obligatorio: sin motivo no se puede explicar. */
    concepto: text("concepto").notNull(),
    observacion: text("observacion"),
    liquidacionId: text("liquidacion_id").references(() => liquidaciones.id),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    empleadoLiqIdx: index("descuentos_empleado_liq_idx").on(
      table.empleadoId,
      table.liquidacionId,
    ),
    empleadoFechaIdx: index("descuentos_empleado_fecha_idx").on(
      table.empleadoId,
      table.fecha,
    ),
  }),
);

// ───────────────────────── Conexión con IA (MCP + OAuth) ─────────────────────────
// Ver drizzle/0072_mcp_oauth.sql y src/lib/mcp/.

/** App que se registró sola para pedir acceso (Claude, ChatGPT...). */
export const oauthClientes = pgTable("oauth_clientes", {
  id: text("id").primaryKey(),
  nombre: text("nombre").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  /** Solo si el cliente pidió autenticarse con secreto; los públicos usan PKCE. */
  secretoHash: text("secreto_hash"),
  creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
});

/** Código de un solo uso que sale de la pantalla "Permitir". */
export const oauthCodigos = pgTable("oauth_codigos", {
  codigoHash: text("codigo_hash").primaryKey(),
  clienteId: text("cliente_id")
    .notNull()
    .references(() => oauthClientes.id, { onDelete: "cascade" }),
  usuarioId: uuid("usuario_id")
    .notNull()
    .references(() => profiles.userId, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiraEn: timestamp("expira_en", { withTimezone: true }).notNull(),
  usadoEn: timestamp("usado_en", { withTimezone: true }),
  creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
});

/** Una fila por conexión. Los tokens se guardan como hash, nunca en claro. */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: text("id").primaryKey(),
    clienteId: text("cliente_id")
      .notNull()
      .references(() => oauthClientes.id, { onDelete: "cascade" }),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId, { onDelete: "cascade" }),
    accessHash: text("access_hash").notNull().unique(),
    accessExpiraEn: timestamp("access_expira_en", { withTimezone: true }).notNull(),
    refreshHash: text("refresh_hash").notNull().unique(),
    refreshExpiraEn: timestamp("refresh_expira_en", { withTimezone: true }).notNull(),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
    ultimoUsoEn: timestamp("ultimo_uso_en", { withTimezone: true }),
    revocadoEn: timestamp("revocado_en", { withTimezone: true }),
  },
  (table) => ({
    usuarioIdx: index("oauth_tokens_usuario_idx").on(table.usuarioId),
  }),
);

/** Cada consulta que hizo una IA conectada. */
export const mcpRegistro = pgTable(
  "mcp_registro",
  {
    id: text("id").primaryKey(),
    tokenId: text("token_id").references(() => oauthTokens.id, { onDelete: "set null" }),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId, { onDelete: "cascade" }),
    herramienta: text("herramienta").notNull(),
    argumentos: jsonb("argumentos"),
    sucursalId: text("sucursal_id"),
    ok: boolean("ok").notNull(),
    error: text("error"),
    duracionMs: integer("duracion_ms"),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    usuarioFechaIdx: index("mcp_registro_usuario_fecha_idx").on(
      table.usuarioId,
      table.creadoEn,
    ),
  }),
);

/** Problema que dejó armado la IA cuando no lo pudo resolver. Ver drizzle/0073. */
export const reportesProblema = pgTable(
  "reportes_problema",
  {
    id: text("id").primaryKey(),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => profiles.userId, { onDelete: "cascade" }),
    sucursalId: text("sucursal_id")
      .notNull()
      .references(() => sucursales.id),
    fechaProblema: date("fecha_problema"),
    resumen: text("resumen").notNull(),
    detalle: text("detalle").notNull(),
    /** Lo que la IA ya consultó y encontró, para no empezar de cero. */
    revisado: text("revisado"),
    estado: text("estado").$type<"abierto" | "resuelto">().notNull().default("abierto"),
    creadoEn: timestamp("creado_en", { withTimezone: true }).notNull().defaultNow(),
    resueltoEn: timestamp("resuelto_en", { withTimezone: true }),
    resueltoPor: uuid("resuelto_por").references(() => profiles.userId),
  },
  (table) => ({
    estadoFechaIdx: index("reportes_problema_estado_fecha_idx").on(table.estado, table.creadoEn),
  }),
);
