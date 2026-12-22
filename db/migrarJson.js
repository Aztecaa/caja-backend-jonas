import fs from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { query, tx } from "./pool.js";
import { SCHEMA } from "./schema.js";
import { backupDiario } from "./repo.js";
import { normalizarProducto } from "./schema.js";

const DATA_DIR = join(process.cwd(), "data");

async function leerJson(nombre) {
  const ruta = join(DATA_DIR, nombre);
  if (!existsSync(ruta)) return [];
  try {
    const parsed = JSON.parse(await fs.readFile(ruta, "utf-8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(`⚠️ No se pudo leer ${nombre}:`, err.message);
    return [];
  }
}

// Se ejecuta una sola vez: trae data/*.json a la base si la base está vacía
async function migrarJsonSiHaceFalta() {
  const hecho = await query("SELECT 1 FROM meta WHERE clave = 'migracion_json'");
  if (hecho.rowCount) return;

  const { rows } = await query("SELECT COUNT(*)::int AS n FROM productos");
  if (rows[0].n > 0) {
    await query("INSERT INTO meta (clave, valor) VALUES ('migracion_json', 'omitida') ON CONFLICT DO NOTHING");
    return;
  }

  const productos = (await leerJson("stock.json")).map(normalizarProducto).filter((p) => p.codigo);
  const bultos = await leerJson("bultos.json");
  const lotes = await leerJson("lotes.json");

  await tx(async (c) => {
    const unicos = [...new Map(productos.map((p) => [p.codigo, p])).values()];
    // Uno por uno para conservar el orden original del archivo
    for (const p of unicos) {
      await c.query(
        `INSERT INTO productos (codigo, nombre, precio_costo, precio_venta, stock, en_promocion)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [p.codigo, p.nombre, p.precioCosto, p.precioVenta, p.stock, p.enPromocion]
      );
      if (p.stock !== 0) {
        await c.query(
          `INSERT INTO movimientos_stock (codigo, tipo, cantidad, stock_resultante, usuario, nota)
           VALUES ($1,'alta',$2,$3,'sistema','Migración desde stock.json')`,
          [p.codigo, p.stock, p.stock]
        );
      }
    }
    for (const b of bultos) {
      if (!b.codigo) continue;
      await c.query(
        `INSERT INTO bultos (codigo, nombre, unidad_asignada, unidades_por_bulto)
         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [String(b.codigo), b.nombre || "Sin nombre", String(b.unidadAsignada || ""), Number(b.unidadesPorBulto) || 0]
      );
    }
    for (const l of lotes) {
      if (!l.id) continue;
      await c.query(
        `INSERT INTO lotes (id, codigo_bulto, unidad_asignada, cantidad_bultos, costo_lote,
                            unidades_contenidas, precio_unitario, cantidad_actual,
                            fecha_vencimiento, fecha_ingreso)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
                 NULLIF($9,'')::date, COALESCE(NULLIF($10,'')::date, CURRENT_DATE))
         ON CONFLICT DO NOTHING`,
        [
          String(l.id), String(l.codigoBulto || ""), String(l.unidadAsignada || ""),
          Number(l.cantidadBultos) || 0, Number(l.costoLote) || 0,
          Number(l.unidadesContenidas) || 0, Number(l.precioUnitario) || 0,
          Number(l.cantidadActual) || 0, l.fechaVencimiento || "", l.fechaIngreso || "",
        ]
      );
    }
    await c.query(
      "INSERT INTO meta (clave, valor) VALUES ('migracion_json', $1) ON CONFLICT DO NOTHING",
      [`${unicos.length} productos, ${bultos.length} bultos, ${lotes.length} lotes`]
    );
  });
  console.log(
    `📦 Migración desde JSON: ${productos.length} productos, ${bultos.length} bultos, ${lotes.length} lotes`
  );
}

export async function iniciarBase() {
  await query(SCHEMA);
  await migrarJsonSiHaceFalta();
  if (await backupDiario()) console.log("📦 Backup diario creado en la base");
  const { rows } = await query("SELECT COUNT(*)::int AS n FROM productos WHERE activo");
  console.log(`✅ Base lista (${rows[0].n} productos)`);
}
