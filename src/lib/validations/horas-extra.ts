import { z } from "zod";
import { hoyAr } from "@/lib/fecha-ar";

/** Horas extra de un día. No llevan medio de pago: se pagan al liquidar. */
export const horasExtraSchema = z.object({
  empleado_id: z.string().min(1, "Empleado requerido"),
  fecha: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida")
    .refine((s) => s <= hoyAr(), "No se pueden cargar horas de un día que no pasó"),
  horas: z.coerce
    .number()
    .positive("Poné cuántas horas fueron")
    .max(24, "Un día tiene 24 horas"),
  valor_hora: z.coerce.number().positive("Poné cuánto se paga la hora"),
  motivo: z
    .string()
    .trim()
    .min(1, "Poné por qué se quedó")
    .max(120, "Más corto, por favor"),
});
