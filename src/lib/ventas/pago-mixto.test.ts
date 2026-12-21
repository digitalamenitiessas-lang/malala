import { describe, expect, it } from "vitest";
import {
  factorPromoConPagoMixto,
  fraccionEfectivo,
  precioMixto,
} from "./pago-mixto";

describe("pago mixto", () => {
  it("el ejemplo de YB: $12.000 en efectivo de un servicio de $30.000 / $24.000", () => {
    const f = fraccionEfectivo(12000, 24000);
    expect(f).toBe(0.5);
    expect(precioMixto(30000, 24000, f)).toBe(27000);
  });

  it("sin efectivo todo queda a lista, y con todo en efectivo a precio de efectivo", () => {
    expect(precioMixto(30000, 24000, fraccionEfectivo(0, 24000))).toBe(30000);
    expect(precioMixto(30000, 24000, fraccionEfectivo(24000, 24000))).toBe(24000);
  });

  it("pagar en efectivo más que el total a efectivo no baja de ese precio", () => {
    expect(fraccionEfectivo(50000, 24000)).toBe(1);
  });

  it("cada línea conserva su propio descuento", () => {
    const f = fraccionEfectivo(10000, 20000);
    expect(precioMixto(10000, 8000, f)).toBe(9000);
    expect(precioMixto(15000, 12000, f)).toBe(13500);
  });

  it("un precio de efectivo mayor al de lista no cobra de más", () => {
    expect(precioMixto(10000, 12000, 1)).toBe(10000);
  });

  it("la comisión de una promo mixta vuelve al precio en efectivo", () => {
    // Promo lista 100.000 / efectivo 80.000, mitad en efectivo: se cobra 90.000.
    const factor = 0.8;
    const f = 0.5;
    const cobrado = precioMixto(100000, 80000, f);
    expect(cobrado).toBe(90000);
    expect(cobrado * factorPromoConPagoMixto(factor, f)).toBeCloseTo(80000, 6);
    // Sin pago mixto es el factor de siempre.
    expect(factorPromoConPagoMixto(factor, 0)).toBe(factor);
  });
});
