import { esAdmin } from "@/lib/auth/access";
import { requireUser } from "@/lib/auth/session";
import { COLUMNAS_PLANILLA } from "@/lib/importar-productos";
import { crearXlsx, respuestaXlsx } from "@/lib/xlsx";

const ANCHOS = [10, 50, 24, 16, 9, 16, 10, 16, 14, 16, 18];

/** La planilla vacía para armar un pedido, con una hoja que explica cada columna. */
export async function GET() {
  const user = await requireUser();
  if (!esAdmin(user.rol)) return new Response("Sin permiso", { status: 403 });
  const archivo = crearXlsx([
    {
      nombre: "Productos",
      columnas: COLUMNAS_PLANILLA.map((titulo, i) => ({
        titulo,
        ancho: ANCHOS[i],
        formato: i >= 7 && i <= 9 ? ("moneda" as const) : undefined,
      })),
      filas: [],
    },
    {
      nombre: "Cómo completar",
      columnas: [
        { titulo: "Columna", ancho: 20 },
        { titulo: "Qué va", ancho: 90 },
      ],
      filas: [
        ["Código", "El código del producto (AR0527). Si ya existe en el sistema, se le suma el stock. Opcional."],
        ["Nombre", "Obligatorio. Conviene que diga el tamaño (ml, g) si tiene."],
        ["Variante", "Color, talle o modelo. Se agrega al nombre. Opcional."],
        ["Tipo de producto", "Venta (reventa) o Bacha (uso en el salón). Vacío = Venta."],
        ["Unidad", "ud, ml o g. Vacío = ud."],
        ["Contenido envase", "Cuánto trae cada envase en esa unidad (1500 si es de 1500 ml). Con ud es 1."],
        ["Cantidad", "Obligatorio. Cuántos envases o unidades entran."],
        ["Costo unitario $", "Lo que costó cada uno. Obligatorio si el producto es nuevo."],
        ["Precio lista $", "Precio de venta. Obligatorio si es nuevo y de venta."],
        ["Precio efectivo $", "Precio en efectivo. Opcional."],
        ["Código proveedor", "Sólo de referencia: no se guarda."],
        ["", "La primera hoja es la que se lee. No hace falta borrar esta."],
      ],
    },
  ]);
  return respuestaXlsx(archivo, "Planilla para importar productos.xlsx");
}
