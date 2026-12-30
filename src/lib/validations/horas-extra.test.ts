import { describe, expect, it } from "vitest";
import { hoyAr, sumarDiasYmd } from "@/lib/fecha-ar";
import { horasExtraSchema } from "./horas-extra";

const base = {
  empleado_id: "e1",
  fecha: hoyAr(),
  horas: "2.5",
  valor_hora: "5000",
  motivo: "Cubrió a una compañera",
};

describe("horasExtraSchema", () => {
  it("acepta medias horas y convierte los textos del formulario", () => {
    const r = horasExtraSchema.parse(base);
    expect(r.horas * r.valor_hora).toBe(12_500);
  });

  it.each([
    ["un día futuro", { fecha: sumarDiasYmd(hoyAr(), 1) }],
    ["cero horas", { horas: "0" }],
    ["más de 24 horas", { horas: "25" }],
    ["sin valor por hora", { valor_hora: "0" }],
    ["sin motivo", { motivo: "  " }],
  ])("rechaza %s", (_nombre, cambio) => {
    expect(horasExtraSchema.safeParse({ ...base, ...cambio }).success).toBe(false);
  });
});
