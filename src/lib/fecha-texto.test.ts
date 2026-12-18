import { describe, expect, it } from "vitest";

import { formatearTipeoFecha, isoATexto, textoAIso } from "./fecha-texto";

describe("formatearTipeoFecha", () => {
  it("pone las barras a medida que se tipea", () => {
    expect(formatearTipeoFecha("1")).toBe("1");
    expect(formatearTipeoFecha("18")).toBe("18");
    expect(formatearTipeoFecha("181")).toBe("18/1");
    expect(formatearTipeoFecha("1812")).toBe("18/12");
    expect(formatearTipeoFecha("18122026")).toBe("18/12/2026");
  });

  it("ignora lo que no es dígito y corta en 8", () => {
    expect(formatearTipeoFecha("18-12-2026")).toBe("18/12/2026");
    expect(formatearTipeoFecha("18/12/20261")).toBe("18/12/2026");
    expect(formatearTipeoFecha("")).toBe("");
  });
});

describe("textoAIso", () => {
  it("convierte día/mes/año", () => {
    expect(textoAIso("18/12/2026")).toBe("2026-12-18");
    expect(textoAIso("01/02/2026")).toBe("2026-02-01");
  });

  it("rechaza fechas incompletas o que no existen", () => {
    expect(textoAIso("18/12/26")).toBeNull();
    expect(textoAIso("18/12")).toBeNull();
    expect(textoAIso("31/04/2026")).toBeNull();
    expect(textoAIso("29/02/2026")).toBeNull();
    expect(textoAIso("00/12/2026")).toBeNull();
    expect(textoAIso("12/13/2026")).toBeNull();
  });

  it("acepta el 29/02 de un año bisiesto", () => {
    expect(textoAIso("29/02/2028")).toBe("2028-02-29");
  });
});

describe("isoATexto", () => {
  it("muestra día/mes/año", () => {
    expect(isoATexto("2026-12-18")).toBe("18/12/2026");
  });

  it("vacío si no hay fecha", () => {
    expect(isoATexto("")).toBe("");
    expect(isoATexto(undefined)).toBe("");
    expect(isoATexto(null)).toBe("");
  });
});
