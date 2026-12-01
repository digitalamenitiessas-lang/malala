import { describe, expect, it } from "vitest";
import { crearXlsx, zip } from "./xlsx";
import { leerXlsx, type CeldaLeida } from "./xlsx-leer";
import {
  COLUMNAS_PLANILLA,
  leerPlanillaProductos,
  numeroDe,
  planImportacion,
  type FilaProducto,
  type ProductoExistente,
} from "./importar-productos";

// Tres filas tal cual vinieron en el pedido de joyas de Centro (1/12/2026).
const ENCABEZADO: CeldaLeida[] = [...COLUMNAS_PLANILLA];
const JOYAS: CeldaLeida[][] = [
  ENCABEZADO,
  ["AR0527", "Aretes cobre baño oro 18K con circón en forma de U AR0527", "Diamante rosa dorado", "Venta", "ud", 1, 3, 5445.63, 20000, 16000, "NH51930527"],
  ["CO5638", "Collar en capas, cadena serpiente, acero 304, baño oro 18K CO5638", "9-3", "Venta", "ud", 1, 2, 2377.53, 10000, 8000, "NH61385638"],
  ["AN0570", "Anillo abierto acero 304 baño oro 18K AN0570", "Oro, tamaño medio", "Venta", "ud", 1, 1, 2209.82, 10000, 11000, "NH61760570"],
];

function okLectura(celdas: CeldaLeida[][]) {
  const r = leerPlanillaProductos(celdas);
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("leerXlsx", () => {
  it("lee lo que escribe crearXlsx (textos inline), con título arriba", () => {
    const buf = crearXlsx([
      {
        nombre: "Pedido",
        titulo: ["Pedido joyas"],
        columnas: COLUMNAS_PLANILLA.map((titulo) => ({ titulo })),
        filas: JOYAS.slice(1),
      },
    ]);
    const celdas = leerXlsx(buf);
    expect(celdas[0][0]).toBe("Pedido joyas");
    expect(celdas[2]).toEqual([...COLUMNAS_PLANILLA]);
    expect(celdas[3]).toEqual(JOYAS[1]);
  });

  it("lee textos compartidos, celdas salteadas y la hoja que diga el libro", () => {
    const archivos = {
      "xl/workbook.xml":
        `<workbook xmlns:r="x"><sheets><sheet name="Hoja1" sheetId="1" r:id="rId7"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels":
        `<Relationships><Relationship Id="rId7" Type="worksheet" Target="worksheets/hoja.xml"/></Relationships>`,
      "xl/sharedStrings.xml":
        `<sst><si><t>Nombre</t></si><si><r><t>Collar </t></r><r><t xml:space="preserve">&amp; aros</t></r></si><si><t>Cantidad</t></si></sst>`,
      "xl/worksheets/hoja.xml":
        `<worksheet><sheetData>` +
        `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row>` +
        `<row r="3"><c r="A3" t="s"><v>1</v></c><c r="C3"><v>4</v></c></row>` +
        `</sheetData></worksheet>`,
    };
    const buf = zip(Object.entries(archivos).map(([nombre, x]) => ({ nombre, datos: Buffer.from(x) })));
    expect(leerXlsx(buf)).toEqual([["Nombre", null, "Cantidad"], [], ["Collar & aros", null, 4]]);
  });

  it("avisa si no es un Excel", () => {
    expect(() => leerXlsx(Buffer.from("hola, esto es un csv"))).toThrow(/no es un Excel/);
  });
});

describe("numeroDe", () => {
  it("entiende los formatos de número que llegan como texto", () => {
    expect(numeroDe(5445.63)).toBe(5445.63);
    expect(numeroDe("5,445.63")).toBe(5445.63);
    expect(numeroDe("5.445,63")).toBe(5445.63);
    expect(numeroDe("$ 20.000")).toBe(20000);
    expect(numeroDe("2,5")).toBe(2.5);
    expect(numeroDe("")).toBeNull();
    expect(numeroDe(null)).toBeNull();
    expect(numeroDe("veinte")).toBeNaN();
  });
});

describe("leerPlanillaProductos", () => {
  it("lee el pedido de joyas: la variante va al nombre", () => {
    const r = okLectura(JOYAS);
    expect(r.errores).toEqual([
      { fila: 4, mensaje: "el precio en efectivo es mayor que el de lista" },
    ]);
    expect(r.filas).toHaveLength(2);
    expect(r.filas[0]).toEqual({
      fila: 2,
      codigo: "AR0527",
      nombre: "Aretes cobre baño oro 18K con circón en forma de U AR0527 · Diamante rosa dorado",
      tipo: "venta",
      unidad: "ud",
      contenido: 1,
      cantidad: 3,
      costo: 5445.63,
      precioLista: 20000,
      precioEfectivo: 16000,
    });
  });

  it("no confunde Código con Código proveedor ni Precio con Precio efectivo", () => {
    const r = okLectura([
      ["Código proveedor", "Precio efectivo", "Nombre", "Precio", "Cantidad", "Código"],
      ["NH1", 800, "Pulsera", 1000, 2, "pu1"],
    ]);
    expect(r.filas[0]).toMatchObject({ codigo: "PU1", precioLista: 1000, precioEfectivo: 800 });
  });

  it("toma valores por defecto y marca los errores con su renglón", () => {
    const r = okLectura([
      ["Nombre", "Cantidad", "Unidad", "Contenido envase", "Tipo de producto"],
      ["Shampoo 1500", 2, "ml", 1500, "Bacha"],
      ["Sin datos", "", "", "", ""],
      ["Raro", 1.5, "litros", "", "Regalo"],
      [null, null],
      ["Aro", 1, "ud", 2, ""],
    ]);
    expect(r.filas).toEqual([
      expect.objectContaining({ nombre: "Shampoo 1500", tipo: "bacha", unidad: "ml", contenido: 1500, cantidad: 2 }),
    ]);
    expect(r.errores).toEqual([
      { fila: 3, mensaje: "falta la cantidad" },
      {
        fila: 4,
        mensaje:
          'el tipo "Regalo" no es Venta ni Bacha; la unidad "litros" no es ud, ml ni g; la cantidad tiene que ser un número entero, 0 o más',
      },
      { fila: 6, mensaje: "si la unidad es ud, el contenido del envase es 1" },
    ]);
  });

  it("no deja el mismo código dos veces", () => {
    const r = okLectura([JOYAS[0], JOYAS[1], JOYAS[1]]);
    expect(r.errores).toEqual([{ fila: 3, mensaje: "el código AR0527 ya está en la fila 2" }]);
  });

  it("sin encabezado no adivina", () => {
    const r = leerPlanillaProductos([["a", "b"], ["c", "d"]]);
    expect(r.ok).toBe(false);
  });
});

describe("planImportacion", () => {
  const fila = (f: Partial<FilaProducto>): FilaProducto => ({
    fila: 2,
    codigo: null,
    nombre: "x",
    tipo: "venta",
    unidad: "ud",
    contenido: 1,
    cantidad: 1,
    costo: 100,
    precioLista: 1000,
    precioEfectivo: null,
    ...f,
  });
  const existentes: ProductoExistente[] = [
    { id: "1", codigo: "VDJ6795", nombre: "collar colores", activo: true, tamanoEnvase: 1, tipo: "venta" },
    { id: "2", codigo: null, nombre: "Pulsera Dorada", activo: false, tamanoEnvase: 1, tipo: "venta" },
  ];

  it("suma stock al que ya existe por código o por nombre, y da de alta el resto", () => {
    const p = planImportacion(
      [
        fila({ fila: 2, codigo: "VDJ6795", nombre: "Collar de colores" }),
        fila({ fila: 3, nombre: "pulsera dorada" }),
        fila({ fila: 4, codigo: "AR1", nombre: "Aro nuevo" }),
      ],
      existentes,
    );
    expect(p.errores).toEqual([]);
    expect(p.items.map((i) => [i.accion, i.accion === "sumar" ? i.existente.id : i.fila.nombre])).toEqual([
      ["sumar", "1"],
      ["sumar", "2"],
      ["nuevo", "Aro nuevo"],
    ]);
  });

  it("frena el nombre repetido con otro código y el producto nuevo sin precio", () => {
    const p = planImportacion(
      [
        fila({ fila: 2, codigo: "XX1", nombre: "Collar colores" }),
        fila({ fila: 3, nombre: "Aro", costo: null, precioLista: null }),
        fila({ fila: 4, nombre: "Crema", tipo: "bacha", precioLista: null }),
      ],
      existentes,
    );
    expect(p.errores).toEqual([
      {
        fila: 2,
        mensaje: 'ya hay un producto "collar colores" con otro código (VDJ6795): corregí el código o el nombre',
      },
      { fila: 3, mensaje: "es un producto nuevo y falta el costo y el precio de lista" },
    ]);
    expect(p.items).toHaveLength(1);
  });
});
