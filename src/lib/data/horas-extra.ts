"use server";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client/postgres";
import { requireSupabaseRuntime } from "@/lib/db/env";
import {
  empleados as empleadosTable,
  horasExtra as horasExtraTable,
} from "@/lib/db/schema";
import { requireUser } from "@/lib/auth/session";
import { buildAccessScope, isSucursalAllowed } from "@/lib/auth/access";
import { fieldErrors, requireRole, type ActionResult } from "./_helpers";
import { horasExtraSchema } from "@/lib/validations/horas-extra";
import type { HorasExtra } from "@/lib/types";

/**
 * Horas extra de una empleada, las más recientes primero, acotadas a las
 * sucursales que el usuario puede ver.
 */
export async function listHorasExtra(empleadoId: string): Promise<HorasExtra[]> {
  requireSupabaseRuntime("Las horas extra requieren Supabase configurado.");
  const user = await requireUser();
  const scope = buildAccessScope(user);
  const rows = await getDb()
    .select()
    .from(horasExtraTable)
    .where(
      and(
        eq(horasExtraTable.empleadoId, empleadoId),
        inArray(horasExtraTable.sucursalId, scope.sucursalIdsPermitidas),
      ),
    )
    .orderBy(desc(horasExtraTable.fecha), desc(horasExtraTable.creadoEn));
  return rows.map((row) => ({
    id: row.id,
    empleado_id: row.empleadoId,
    sucursal_id: row.sucursalId,
    fecha: row.fecha,
    horas: row.horas,
    valor_hora: row.valorHora,
    motivo: row.motivo,
    liquidacion_id: row.liquidacionId ?? undefined,
    usuario_id: row.usuarioId,
    creado_en: row.creadoEn.toISOString(),
  }));
}

/**
 * Anota horas extra. NO toca la caja ni genera egreso: quedan pendientes hasta
 * la próxima liquidación y la plata sale cuando esa liquidación se paga.
 */
export async function registrarHorasExtra(
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireRole(["admin", "encargada"]);
  requireSupabaseRuntime("Las horas extra requieren Supabase configurado.");

  const parsed = horasExtraSchema.safeParse({
    empleado_id: formData.get("empleado_id"),
    fecha: formData.get("fecha"),
    horas: formData.get("horas"),
    valor_hora: formData.get("valor_hora"),
    motivo: formData.get("motivo"),
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };

  const db = getDb();
  const [empleado] = await db
    .select({
      sucursalId: empleadosTable.sucursalPrincipalId,
      tipoComision: empleadosTable.tipoComision,
    })
    .from(empleadosTable)
    .where(eq(empleadosTable.id, parsed.data.empleado_id))
    .limit(1);
  if (!empleado) {
    return { ok: false, errors: { empleado_id: ["Empleado no encontrado"] } };
  }
  if (!isSucursalAllowed(buildAccessScope(user), empleado.sucursalId)) {
    return { ok: false, errors: { _: ["Sin acceso a esa sucursal"] } };
  }
  // A una profesional se le paga lo mayor entre comisión y horas: sumarle
  // horas aparte sería otra regla, que el salón todavía no definió.
  if (empleado.tipoComision !== "sueldo_fijo") {
    return {
      ok: false,
      errors: { _: ["Las horas extra son para empleadas de sueldo fijo"] },
    };
  }

  try {
    await db.insert(horasExtraTable).values({
      id: crypto.randomUUID(),
      empleadoId: parsed.data.empleado_id,
      // La del empleado: se suman a SU liquidación, que es por sucursal.
      sucursalId: empleado.sucursalId,
      fecha: parsed.data.fecha,
      horas: parsed.data.horas,
      valorHora: parsed.data.valor_hora,
      motivo: parsed.data.motivo,
      usuarioId: user.id,
    });
  } catch (error) {
    return {
      ok: false,
      errors: {
        _: [
          error instanceof Error
            ? error.message
            : "No se pudieron cargar las horas extra",
        ],
      },
    };
  }

  revalidatePath(`/catalogos/empleados/${parsed.data.empleado_id}`);
  revalidatePath("/liquidaciones");
  return { ok: true };
}

/** Borra horas extra que todavía no entraron en una liquidación. */
export async function eliminarHorasExtra(id: string): Promise<ActionResult> {
  const user = await requireRole(["admin", "encargada"]);
  requireSupabaseRuntime("Las horas extra requieren Supabase configurado.");
  const db = getDb();

  const [fila] = await db
    .select({
      empleadoId: horasExtraTable.empleadoId,
      sucursalId: horasExtraTable.sucursalId,
    })
    .from(horasExtraTable)
    .where(eq(horasExtraTable.id, id))
    .limit(1);
  if (!fila) return { ok: false, errors: { _: ["Horas extra no encontradas"] } };
  if (!isSucursalAllowed(buildAccessScope(user), fila.sucursalId)) {
    return { ok: false, errors: { _: ["Sin acceso a esa sucursal"] } };
  }

  // La condición va en el borrado y no antes: entre leer y borrar alguien
  // puede estar liquidándolas.
  const borradas = await db
    .delete(horasExtraTable)
    .where(and(eq(horasExtraTable.id, id), isNull(horasExtraTable.liquidacionId)))
    .returning({ id: horasExtraTable.id });
  if (borradas.length === 0) {
    return {
      ok: false,
      errors: {
        _: [
          "Esas horas ya entraron en una liquidación. Para sacarlas hay que anular esa liquidación primero.",
        ],
      },
    };
  }

  revalidatePath(`/catalogos/empleados/${fila.empleadoId}`);
  revalidatePath("/liquidaciones");
  return { ok: true };
}
