import dotenv from "dotenv";
import fs from "node:fs/promises";
import { iniciarBase } from "../db/migrarJson.js";
import { importarProductos } from "../db/repo.js";
import { cerrarPool } from "../db/pool.js";
dotenv.config();
try {
  await iniciarBase();
  const lista = JSON.parse(await fs.readFile(new URL("../data/stock.json", import.meta.url), "utf8"));
  if (!Array.isArray(lista)) throw new Error("data/stock.json debe contener un array");
  const reemplazar = process.env.REEMPLAZAR_STOCK === "true";
  const resultado = await importarProductos(lista, { reemplazar }, "migracion-stock-2026-12-22");
  console.log(`Importación terminada: ${resultado.length} productos. Modo: ${reemplazar ? "reemplazo" : "combinar"}.`);
} catch (e) {
  console.error("Falló la importación:", e.message);
  process.exitCode = 1;
} finally {
  await cerrarPool();
}
