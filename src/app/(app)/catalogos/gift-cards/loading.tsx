// Sin esto, pasar de esta sección a una de sus pantallas no muestra nada
// hasta que llega la página entera: el loading de (app) solo aparece al
// cambiar de sección. Con la conexión del salón eso son varios segundos con
// la pantalla quieta y parece que el link no anda (Centro, 19/12, Clientes).
export { default } from "@/app/(app)/loading";
