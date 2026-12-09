import { describe, expect, it } from "vitest";
import {
  cantidadParaBacha,
  costoRetiroUsoInterno,
  sugerirBacha,
} from "./stock-uso-interno";

describe("costoRetiroUsoInterno", () => {
  it("convierte envases a unidad base y la salida es negativa", () => {
    const r = costoRetiroUsoInterno(
      { tamanoEnvase: 250, precioEnvase: 10000, precioUnitario: null },
      2,
    );
    expect(r.delta).toBe(-500);
    expect(r.costoUnitario).toBe(40);
  });

  it("usa el precio unitario cargado si lo hay", () => {
    const r = costoRetiroUsoInterno(
      { tamanoEnvase: 250, precioEnvase: 10000, precioUnitario: 45 },
      1,
    );
    expect(r.costoUnitario).toBe(45);
  });

  it("un producto por unidad: el costo es el del envase", () => {
    const r = costoRetiroUsoInterno(
      { tamanoEnvase: 1, precioEnvase: 18000, precioUnitario: null },
      3,
    );
    expect(r.delta).toBe(-3);
    expect(r.delta * -r.costoUnitario).toBe(54000);
  });

  it("no divide por cero si el envase vino en 0", () => {
    const r = costoRetiroUsoInterno(
      { tamanoEnvase: 0, precioEnvase: 5000, precioUnitario: null },
      1,
    );
    expect(r.delta).toBe(-1);
    expect(r.costoUnitario).toBe(5000);
  });
});

describe("cantidadParaBacha", () => {
  it("reventa por unidad y bacha en ml: un envase de bacha por cada uno", () => {
    expect(
      cantidadParaBacha(
        { unidadMedida: "ud", tamanoEnvase: 1 },
        { unidadMedida: "ml", tamanoEnvase: 210 },
        2,
      ),
    ).toBe(420);
  });

  it("los dos en ml: entra lo mismo que salió aunque los envases difieran", () => {
    expect(
      cantidadParaBacha(
        { unidadMedida: "ml", tamanoEnvase: 210 },
        { unidadMedida: "ml", tamanoEnvase: 1000 },
        1,
      ),
    ).toBe(210);
  });

  it("bacha sin tamaño cargado: cuenta envases", () => {
    expect(
      cantidadParaBacha(
        { unidadMedida: "ud", tamanoEnvase: 1 },
        { unidadMedida: "ud", tamanoEnvase: 0 },
        3,
      ),
    ).toBe(3);
  });
});

describe("sugerirBacha", () => {
  const bachas = [
    { id: "a", nombre: "Twelve (desenredante)" },
    { id: "b", nombre: "Shampoo neutro" },
    { id: "c", nombre: "Óleo reparador" },
    { id: "d", nombre: "Oleo nutritivo" },
  ];

  it("encuentra el único con la misma primera palabra", () => {
    expect(sugerirBacha("Twelve 12 Question 210ml", bachas)?.id).toBe("a");
  });

  it("si hay varios o ninguno, no sugiere", () => {
    expect(sugerirBacha("Oleo 90ml", bachas)).toBeNull();
    expect(sugerirBacha("Mascara Loreal", bachas)).toBeNull();
  });
});
