import Link from "next/link";
import { redirect } from "next/navigation";
import { ImportarProductosForm } from "@/components/forms/importar-productos-form";
import { importarProductos, type ImportacionResult } from "@/lib/data/importar-productos";
import { listProveedores } from "@/lib/data/proveedores";
import { getActiveSucursal, requireUser } from "@/lib/auth/session";
import { esAdmin } from "@/lib/auth/access";

/**
 * Alta de productos con stock desde un Excel (ver src/lib/importar-productos.ts).
 * Pensado para los pedidos que el salón ya arma en planilla, como las joyas.
 */
export default async function ImportarProductosPage() {
  const user = await requireUser();
  if (!esAdmin(user.rol)) redirect("/catalogos/insumos");
  const sucursal = await getActiveSucursal();
  if (!sucursal) redirect("/catalogos/insumos");
  const proveedores = await listProveedores();

  async function action(prev: ImportacionResult | null, formData: FormData) {
    "use server";
    return await importarProductos(prev, formData);
  }

  return (
    <div className="space-y-8 max-w-5xl">
      <header className="space-y-2">
        <h1 className="font-display text-3xl tracking-[0.2em] uppercase">Importar productos</h1>
        <p className="text-sm text-muted-foreground">
          Subí el pedido en Excel y el sistema da de alta los productos nuevos con su stock. A los que ya existen (mismo
          código, o mismo nombre si no tienen código) sólo les suma la cantidad: sus precios no se tocan. Primero te
          muestra qué va a hacer con cada fila, y recién carga cuando confirmás.
        </p>
        <p className="text-sm">
          <Link href="/catalogos/insumos/importar/planilla" className="underline" prefetch={false}>
            Bajar la planilla modelo
          </Link>{" "}
          <span className="text-muted-foreground">
            · Columnas: Código, Nombre, Variante, Tipo de producto, Unidad, Contenido envase, Cantidad, Costo unitario,
            Precio lista, Precio efectivo. Sólo Nombre y Cantidad son obligatorias como columna.
          </span>
        </p>
      </header>
      <ImportarProductosForm
        sucursalNombre={sucursal.nombre}
        proveedores={proveedores.map((p) => ({ id: p.id, nombre: p.nombre }))}
        action={action}
      />
    </div>
  );
}
