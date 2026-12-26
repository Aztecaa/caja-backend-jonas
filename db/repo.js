import { query, tx } from "./pool.js";
import {
  normalizarProducto,
  normalizarBulto,
  normalizarLote,
  redondear,
} from "./schema.js";

const ZONA = process.env.ZONA_HORARIA || "America/Argentina/Buenos_Aires";

// Error de negocio: el mensaje es seguro para mostrárselo al usuario
export class ErrorNegocio extends Error {}

/* ───────────── Lecturas (mismo formato que usaba el front) ───────────── */

const aProducto = (r) => ({
  codigo: r.codigo,
  nombre: r.nombre,
  precioCosto: r.precio_costo,
  precioVenta: r.precio_venta,
  cantidadUnidadesSueltas: r.stock,
  enPromocion: r.en_promocion,
  stockMinimo: r.stock_minimo ?? 0,
  precio: r.precio_venta,
});

const aBulto = (r) => ({
  codigo: r.codigo,
  nombre: r.nombre,
  unidadAsignada: r.unidad_asignada,
  unidadesPorBulto: r.unidades_por_bulto,
});

const aLote = (r) => ({
  id: r.id,
  codigoBulto: r.codigo_bulto,
  unidadAsignada: r.unidad_asignada,
  cantidadBultos: r.cantidad_bultos,
  costoLote: r.costo_lote,
  unidadesContenidas: r.unidades_contenidas,
  precioUnitario: r.precio_unitario,
  cantidadActual: r.cantidad_actual,
  fechaVencimiento: r.fecha_vencimiento || "",
  fechaIngreso: r.fecha_ingreso || "",
});

export async function listarProductos() {
  const { rows } = await query("SELECT * FROM productos WHERE activo ORDER BY orden");
  return rows.map(aProducto);
}
export async function listarBultos() {
  const { rows } = await query("SELECT * FROM bultos ORDER BY codigo");
  return rows.map(aBulto);
}
export async function listarLotes() {
  const { rows } = await query(
    "SELECT * FROM lotes ORDER BY fecha_ingreso, id"
  );
  return rows.map(aLote);
}

/* ───────────── Productos ───────────── */

async function registrarMovimientos(c, movimientos) {
  if (!movimientos.length) return;
  await c.query(
    `INSERT INTO movimientos_stock (codigo, tipo, cantidad, stock_resultante, usuario, nota)
     SELECT t.codigo, t.tipo, t.cantidad, t.stock, $4, $5
     FROM unnest($1::text[], $2::text[], $3::numeric[], $6::numeric[])
       AS t(codigo, tipo, cantidad, stock)`,
    [
      movimientos.map((m) => m.codigo),
      movimientos.map((m) => m.tipo),
      movimientos.map((m) => m.cantidad),
      movimientos[0].usuario ?? null,
      movimientos[0].nota ?? null,
      movimientos.map((m) => m.stock),
    ]
  );
}

// Crea o actualiza productos y deja un movimiento por cada cambio de stock.
// tipo: texto fijo, o función (filaPrevia) => tipo
async function upsertProductos(c, lista, usuario, { tipo, nota, preservarCostoCero = false }) {
  const unicos = [...new Map(lista.map((p) => [p.codigo, p])).values()];
  if (!unicos.length) return [];

  const previos = new Map(
    (
      await c.query(
        "SELECT codigo, stock, activo FROM productos WHERE codigo = ANY($1) FOR UPDATE",
        [unicos.map((p) => p.codigo)]
      )
    ).rows.map((r) => [r.codigo, r])
  );

  await c.query(
    `INSERT INTO productos (codigo, nombre, precio_costo, precio_venta, stock, en_promocion, activo)
     SELECT * FROM unnest($1::text[], $2::text[], $3::numeric[], $4::numeric[],
                          $5::numeric[], $6::boolean[], $7::boolean[])
     ON CONFLICT (codigo) DO UPDATE SET
       nombre = EXCLUDED.nombre,
       precio_costo = CASE WHEN $8::boolean AND EXCLUDED.precio_costo = 0
                           THEN productos.precio_costo ELSE EXCLUDED.precio_costo END,
       precio_venta = EXCLUDED.precio_venta,
       stock = EXCLUDED.stock,
       en_promocion = EXCLUDED.en_promocion,
       activo = TRUE,
       actualizado_en = now()`,
    [
      unicos.map((p) => p.codigo),
      unicos.map((p) => p.nombre),
      unicos.map((p) => p.precioCosto),
      unicos.map((p) => p.precioVenta),
      unicos.map((p) => p.stock),
      unicos.map((p) => p.enPromocion),
      unicos.map(() => true),
      preservarCostoCero,
    ]
  );

  const movimientos = [];
  for (const p of unicos) {
    const previo = previos.get(p.codigo);
    const delta = redondear(p.stock - (previo ? previo.stock : 0));
    if (delta !== 0) {
      movimientos.push({
        codigo: p.codigo,
        tipo: typeof tipo === "function" ? tipo(previo) : tipo,
        cantidad: delta,
        stock: p.stock,
        usuario,
        nota,
      });
    }
  }
  // Un solo INSERT por lote de movimientos con la misma nota
  await registrarMovimientos(c, movimientos);
  return unicos;
}

export async function guardarProducto(data, usuario) {
  const p = normalizarProducto(data);
  if (!p.codigo) return false;
  await tx((c) =>
    upsertProductos(c, [p], usuario, {
      tipo: (previo) => (previo && previo.activo ? "ajuste" : "alta"),
      nota: "Edición desde Stock",
    })
  );
  return true;
}

// "Eliminar" = baja lógica: el producto deja de verse pero su historial queda
async function darDeBaja(c, filas, usuario, nota) {
  if (!filas.length) return;
  await c.query(
    "UPDATE productos SET activo = FALSE, stock = 0, actualizado_en = now() WHERE codigo = ANY($1)",
    [filas.map((f) => f.codigo)]
  );
  await registrarMovimientos(
    c,
    filas
      .filter((f) => f.stock !== 0)
      .map((f) => ({
        codigo: f.codigo,
        tipo: "baja",
        cantidad: -f.stock,
        stock: 0,
        usuario,
        nota,
      }))
  );
}

export async function eliminarProducto(codigo, usuario) {
  return tx(async (c) => {
    const { rows } = await c.query(
      "SELECT codigo, stock FROM productos WHERE codigo = $1 AND activo FOR UPDATE",
      [codigo]
    );
    if (!rows.length) return false;
    await darDeBaja(c, rows, usuario, "Producto eliminado");
    return true;
  });
}

/* ───────────── Importación ───────────── */

export async function importarProductos(lista, { reemplazar = false } = {}, usuario) {
  if (!Array.isArray(lista)) {
    throw new ErrorNegocio("El archivo no contiene un array de productos");
  }
  const productos = lista.map(normalizarProducto).filter((p) => p.codigo);

  await tx(async (c) => {
    if (reemplazar) await crearBackupEn(c, "pre-importacion");

    await upsertProductos(c, productos, usuario, {
      tipo: "importacion",
      nota: reemplazar ? "Importación (reemplazo)" : "Importación (combinar)",
      preservarCostoCero: true,
    });

    if (reemplazar) {
      const { rows } = await c.query(
        "SELECT codigo, stock FROM productos WHERE activo AND NOT (codigo = ANY($1)) FOR UPDATE",
        [productos.map((p) => p.codigo)]
      );
      await darDeBaja(c, rows, usuario, "No estaba en la importación (reemplazo)");
    }
  });
  return listarProductos();
}

/* ───────────── Bultos y lotes ───────────── */

export async function guardarBulto(data) {
  const b = normalizarBulto(data);
  if (!b.codigo || !b.unidadAsignada || !b.unidadesPorBulto) {
    throw new ErrorNegocio(
      "Código, producto asignado y unidades por bulto son obligatorios"
    );
  }
  await query(
    `INSERT INTO bultos (codigo, nombre, unidad_asignada, unidades_por_bulto)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (codigo) DO UPDATE SET
       nombre = EXCLUDED.nombre,
       unidad_asignada = EXCLUDED.unidad_asignada,
       unidades_por_bulto = EXCLUDED.unidades_por_bulto`,
    [b.codigo, b.nombre, b.unidadAsignada, b.unidadesPorBulto]
  );
}

export async function eliminarBulto(codigo) {
  await query("DELETE FROM bultos WHERE codigo = $1", [codigo]);
}

export async function guardarLote(data, usuario) {
  return tx(async (c) => {
    const bulto = (
      await c.query("SELECT * FROM bultos WHERE codigo = $1", [data?.codigoBulto])
    ).rows[0];
    if (!bulto) throw new ErrorNegocio("No existe un bulto con ese código");

    const lote = normalizarLote(data, aBulto(bulto));
    if (!lote.id) throw new ErrorNegocio("Falta el número/id de lote");

    const previo = (
      await c.query("SELECT * FROM lotes WHERE id = $1 FOR UPDATE", [lote.id])
    ).rows[0];

    // Al editar un lote solo se suma la diferencia (antes se sumaba entero otra vez)
    const delta = redondear(
      lote.unidadesContenidas - (previo ? previo.unidades_contenidas : 0)
    );
    const cantidadActual =
      lote.cantidadActual !== undefined
        ? lote.cantidadActual
        : previo
          ? redondear(previo.cantidad_actual + delta)
          : lote.unidadesContenidas;

    await c.query(
      `INSERT INTO lotes (id, codigo_bulto, unidad_asignada, cantidad_bultos, costo_lote,
                          unidades_contenidas, precio_unitario, cantidad_actual,
                          fecha_vencimiento, fecha_ingreso)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, COALESCE($10::date, CURRENT_DATE))
       ON CONFLICT (id) DO UPDATE SET
         codigo_bulto = EXCLUDED.codigo_bulto,
         unidad_asignada = EXCLUDED.unidad_asignada,
         cantidad_bultos = EXCLUDED.cantidad_bultos,
         costo_lote = EXCLUDED.costo_lote,
         unidades_contenidas = EXCLUDED.unidades_contenidas,
         precio_unitario = EXCLUDED.precio_unitario,
         cantidad_actual = EXCLUDED.cantidad_actual,
         fecha_vencimiento = EXCLUDED.fecha_vencimiento`,
      [
        lote.id,
        lote.codigoBulto,
        lote.unidadAsignada,
        lote.cantidadBultos,
        lote.costoLote,
        lote.unidadesContenidas,
        lote.precioUnitario,
        cantidadActual,
        lote.fechaVencimiento,
        lote.fechaIngreso,
      ]
    );

    if (delta !== 0) {
      const up = await c.query(
        `UPDATE productos SET stock = stock + $2, actualizado_en = now()
         WHERE codigo = $1 AND activo RETURNING stock`,
        [lote.unidadAsignada, delta]
      );
      if (up.rowCount) {
        await c.query(
          `INSERT INTO movimientos_stock (codigo, tipo, cantidad, stock_resultante, usuario, lote_id, nota)
           VALUES ($1,'ingreso_lote',$2,$3,$4,$5,$6)`,
          [lote.unidadAsignada, delta, up.rows[0].stock, usuario, lote.id, `Lote ${lote.id}`]
        );
      }
    }
  });
}

export async function eliminarLote(id) {
  await query("DELETE FROM lotes WHERE id = $1", [id]);
}

// Descuenta de los lotes del producto, primero los que vencen antes (FEFO)
async function consumirLotesFEFO(c, codigo, cantidad) {
  let restante = cantidad;
  const { rows } = await c.query(
    `SELECT id, cantidad_actual FROM lotes
     WHERE unidad_asignada = $1 AND cantidad_actual > 0
     ORDER BY fecha_vencimiento NULLS LAST, fecha_ingreso, id
     FOR UPDATE`,
    [codigo]
  );
  for (const lote of rows) {
    if (restante <= 0) break;
    const descuento = Math.min(lote.cantidad_actual, restante);
    await c.query("UPDATE lotes SET cantidad_actual = cantidad_actual - $2 WHERE id = $1", [
      lote.id,
      descuento,
    ]);
    restante = redondear(restante - descuento);
  }
}

/* ───────────── Ventas ───────────── */

function consolidarItems(items) {
  if (!Array.isArray(items)) return [];
  const porCodigo = new Map();
  for (const i of items) {
    const codigo = String(i?.codigo ?? "").trim();
    const cantidad = Number(i?.cantidad);
    if (!codigo || !Number.isFinite(cantidad) || cantidad <= 0) continue;
    const precio = Number(i?.precio);
    const previo = porCodigo.get(codigo);
    if (previo) previo.cantidad = redondear(previo.cantidad + cantidad);
    else
      porCodigo.set(codigo, {
        codigo,
        nombre: String(i?.nombre ?? "").trim(),
        cantidad,
        precio: Number.isFinite(precio) && precio >= 0 ? precio : 0,
      });
  }
  // Orden fijo: evita bloqueos cruzados entre dos cajas vendiendo a la vez
  return [...porCodigo.values()].sort((a, b) => a.codigo.localeCompare(b.codigo));
}

// Devuelve null si no hay nada válido para vender.
// Si el ticket ya estaba registrado devuelve { duplicada: true } sin tocar el stock.
export async function registrarVenta({ ticketId, metodoPago, items }, usuario) {
  const lineas = consolidarItems(items);
  if (!lineas.length) return null;

  const total = redondear(
    lineas.reduce((acc, l) => acc + l.cantidad * l.precio, 0),
    2
  );
  const metodo = String(metodoPago || "sin_dato").trim().slice(0, 30);
  const ticket = ticketId ? String(ticketId).slice(0, 80) : null;

  return tx(async (c) => {
    const nueva = await c.query(
      `INSERT INTO ventas (ticket_id, usuario, metodo_pago, total)
       VALUES ($1,$2,$3,$4) ON CONFLICT (ticket_id) DO NOTHING RETURNING id`,
      [ticket, usuario, metodo, total]
    );
    if (!nueva.rowCount) {
      const ya = await c.query("SELECT id FROM ventas WHERE ticket_id = $1", [ticket]);
      return { duplicada: true, ventaId: ya.rows[0].id };
    }
    const ventaId = nueva.rows[0].id;

    for (const l of lineas) {
      const prod = (
        await c.query("SELECT nombre, precio_costo FROM productos WHERE codigo = $1 AND activo", [
          l.codigo,
        ])
      ).rows[0];

      await c.query(
        `INSERT INTO venta_items (venta_id, codigo, nombre, cantidad, precio_unitario, costo_unitario)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [ventaId, l.codigo, prod?.nombre ?? (l.nombre || l.codigo), l.cantidad, l.precio, prod?.precio_costo ?? 0]
      );

      if (prod) {
        const up = await c.query(
          "UPDATE productos SET stock = stock - $2, actualizado_en = now() WHERE codigo = $1 RETURNING stock",
          [l.codigo, l.cantidad]
        );
        await c.query(
          `INSERT INTO movimientos_stock (codigo, tipo, cantidad, stock_resultante, usuario, venta_id)
           VALUES ($1,'venta',$2,$3,$4,$5)`,
          [l.codigo, -l.cantidad, up.rows[0].stock, usuario, ventaId]
        );
      }
      await consumirLotesFEFO(c, l.codigo, l.cantidad);
    }
    return { duplicada: false, ventaId };
  });
}

/* ───────────── Backups (reemplazan a los .json en disco) ───────────── */

async function crearBackupEn(c, motivo) {
  await c.query(
    `INSERT INTO backups (motivo, datos)
     SELECT $1, COALESCE(jsonb_agg(jsonb_build_object(
       'codigo', codigo, 'nombre', nombre,
       'precioCosto', precio_costo, 'precioVenta', precio_venta,
       'cantidadUnidadesSueltas', stock, 'enPromocion', en_promocion) ORDER BY orden), '[]'::jsonb)
     FROM productos WHERE activo`,
    [motivo]
  );
  await c.query("DELETE FROM backups WHERE fecha < now() - interval '30 days'");
}

export const crearBackup = (motivo = "manual") => tx((c) => crearBackupEn(c, motivo));

export async function backupDiario() {
  const hoy = await query(
    "SELECT 1 FROM backups WHERE motivo = 'diario' AND (fecha AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date",
    [ZONA]
  );
  if (hoy.rowCount) return false;
  await crearBackup("diario");
  return true;
}

export async function exportarStockJSON() {
  return JSON.stringify(await listarProductos(), null, 2);
}

/* ───────────── Reportes ───────────── */

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

function filtroFechas(columna, { desde, hasta }, params, where) {
  if (desde) {
    if (!FECHA.test(desde)) throw new ErrorNegocio("Fecha 'desde' inválida (AAAA-MM-DD)");
    params.push(ZONA, desde);
    where.push(`(${columna} AT TIME ZONE $${params.length - 1})::date >= $${params.length}::date`);
  }
  if (hasta) {
    if (!FECHA.test(hasta)) throw new ErrorNegocio("Fecha 'hasta' inválida (AAAA-MM-DD)");
    params.push(ZONA, hasta);
    where.push(`(${columna} AT TIME ZONE $${params.length - 1})::date <= $${params.length}::date`);
  }
}

export async function listarMovimientos({ codigo, desde, hasta, limite = 500 } = {}) {
  const params = [];
  const where = [];
  if (codigo) {
    params.push(codigo);
    where.push(`m.codigo = $${params.length}`);
  }
  filtroFechas("m.fecha", { desde, hasta }, params, where);
  params.push(Math.min(Math.max(parseInt(limite, 10) || 500, 1), 5000));
  const { rows } = await query(
    `SELECT m.id, m.fecha, m.codigo, p.nombre, m.tipo, m.cantidad, m.stock_resultante,
            m.usuario, m.venta_id, m.lote_id, m.nota
     FROM movimientos_stock m LEFT JOIN productos p ON p.codigo = m.codigo
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY m.id DESC LIMIT $${params.length}`,
    params
  );
  return rows;
}

export async function listarVentas({ desde, hasta, limite = 200 } = {}) {
  const params = [];
  const where = [];
  filtroFechas("v.fecha", { desde, hasta }, params, where);
  params.push(Math.min(Math.max(parseInt(limite, 10) || 200, 1), 2000));
  const { rows } = await query(
    `SELECT v.id, v.ticket_id, v.fecha AS creada_en, v.usuario, v.metodo_pago, v.total,
              v.anulada, v.anulada_en, v.anulada_por,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'codigo', i.codigo, 'nombre', i.nombre, 'cantidad', i.cantidad,
          'precio', i.precio_unitario) ORDER BY i.id), '[]'::jsonb)
        FROM venta_items i WHERE i.venta_id = v.id) AS items
     FROM ventas v
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY v.id DESC LIMIT $${params.length}`,
    params
  );
  return rows;
}

export async function resumenVentas({ desde, hasta } = {}) {
  const params = [];
  const where = [];
  filtroFechas("v.fecha", { desde, hasta }, params, where);
  const cond = where.length ? "WHERE " + where.join(" AND ") : "";

  const porMetodo = await query(
    `SELECT v.metodo_pago, COUNT(*)::int AS tickets, SUM(v.total) AS total
     FROM ventas v ${cond}${cond ? " AND" : " WHERE"} NOT v.anulada
     GROUP BY v.metodo_pago ORDER BY v.metodo_pago`,
    params
  );
  const margen = await query(
    `SELECT COALESCE(SUM(i.cantidad * i.precio_unitario),0) AS ingresos,
            COALESCE(SUM(i.cantidad * i.costo_unitario),0) AS costo
     FROM venta_items i JOIN ventas v ON v.id = i.venta_id ${cond}${cond ? " AND" : " WHERE"} NOT v.anulada`,
    params
  );
  const { ingresos, costo } = margen.rows[0];
  return {
    porMetodo: porMetodo.rows,
    totalVendido: redondear(porMetodo.rows.reduce((a, r) => a + r.total, 0), 2),
    tickets: porMetodo.rows.reduce((a, r) => a + r.tickets, 0),
    costoEstimado: redondear(costo, 2),
    gananciaEstimada: redondear(ingresos - costo, 2),
  };
}

// Compara el stock actual con la suma de todos sus movimientos.
// Si el sistema está sano, la lista vuelve vacía.
export async function auditoriaStock() {
  const { rows } = await query(
    `SELECT p.codigo, p.nombre, p.stock AS stock_actual,
            COALESCE(m.suma, 0) AS segun_movimientos,
            p.stock - COALESCE(m.suma, 0) AS diferencia
     FROM productos p
     LEFT JOIN (SELECT codigo, SUM(cantidad) AS suma FROM movimientos_stock GROUP BY codigo) m
       ON m.codigo = p.codigo
     WHERE p.stock <> COALESCE(m.suma, 0)
     ORDER BY p.codigo`
  );
  return rows;
}


export async function listarFaltantes() {
  const { rows } = await query(
    `SELECT codigo, nombre, stock AS "cantidadUnidadesSueltas", stock_minimo AS "stockMinimo"
     FROM productos WHERE activo AND stock < stock_minimo ORDER BY nombre`
  );
  return rows;
}

export async function actualizarStockMinimo(codigo, minimo) {
  const valor = Number(minimo);
  if (!Number.isFinite(valor) || valor < 0) throw new ErrorNegocio("El stock mínimo debe ser un número igual o mayor a cero");
  const { rowCount } = await query(
    "UPDATE productos SET stock_minimo = $2, actualizado_en = now() WHERE codigo = $1 AND activo",
    [String(codigo), valor]
  );
  if (!rowCount) throw new ErrorNegocio("Producto no encontrado");
  return listarFaltantes();
}


/* ───────────── Gestión de caja y tickets (supervisor) ───────────── */

export async function anularVenta(id, usuario, soloPropietario = false) {
  const { rowCount } = await query(
    `UPDATE ventas SET anulada = TRUE, anulada_en = now(), anulada_por = $2
     WHERE id = $1 AND NOT anulada AND ($3::boolean = FALSE OR ventas.usuario = $2)`,
    [Number(id), usuario, soloPropietario]
  );
  if (!rowCount) throw new ErrorNegocio("El ticket no existe o ya estaba anulado");
  return true;
}

export async function cambiarMetodoVenta(id, metodoPago, usuario = null, soloPropietario = false) {
  const metodo = String(metodoPago || "").trim().toLowerCase();
  if (!["efectivo", "qr"].includes(metodo)) {
    throw new ErrorNegocio("Método de pago inválido");
  }
  const { rowCount } = await query(
    `UPDATE ventas SET metodo_pago = $2
     WHERE id = $1 AND NOT anulada AND ($4::boolean = FALSE OR ventas.usuario = $3)`,
    [Number(id), metodo, usuario, soloPropietario]
  );
  if (!rowCount) throw new ErrorNegocio("Ticket no encontrado o anulado");
  return true;
}

export async function obtenerTurnoActivo() {
  const { rows } = await query(
    "SELECT id, abierto_por, apertura_en, monto_apertura, cerrado_por, cierre_en, monto_cierre, estado FROM turnos_caja WHERE estado = 'abierto' ORDER BY id DESC LIMIT 1"
  );
  return rows[0] || null;
}

export async function abrirTurnoCaja(usuario, monto = 0) {
  const valor = Number(monto);
  if (!Number.isFinite(valor) || valor < 0) throw new ErrorNegocio("Monto de apertura inválido");
  return tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(424242)");
    const actual = await c.query("SELECT id FROM turnos_caja WHERE estado = 'abierto' FOR UPDATE");
    if (actual.rowCount) throw new ErrorNegocio("Ya existe una caja abierta");
    const { rows } = await c.query(
      "INSERT INTO turnos_caja (abierto_por, monto_apertura) VALUES ($1,$2) RETURNING *",
      [usuario, valor]
    );
    return rows[0];
  });
}

export async function cerrarTurnoCaja(usuario, monto = 0) {
  const valor = Number(monto);
  if (!Number.isFinite(valor) || valor < 0) throw new ErrorNegocio("Monto de cierre inválido");
  const { rows } = await query(
    `UPDATE turnos_caja SET estado = 'cerrado', cerrado_por = $1,
       cierre_en = now(), monto_cierre = $2
     WHERE id = (SELECT id FROM turnos_caja WHERE estado = 'abierto' ORDER BY id DESC LIMIT 1)
     RETURNING *`,
    [usuario, valor]
  );
  if (!rows.length) throw new ErrorNegocio("No hay una caja abierta");
  return rows[0];
}

export async function dashboardCaja({ desde, hasta } = {}) {
  const params = [];
  const where = ["NOT anulada"];
  if (desde) { params.push(desde); where.push(`(fecha AT TIME ZONE 'America/Argentina/Buenos_Aires')::date >= $${params.length}::date`); }
  if (hasta) { params.push(hasta); where.push(`(fecha AT TIME ZONE 'America/Argentina/Buenos_Aires')::date <= $${params.length}::date`); }
  const { rows } = await query(
    `SELECT COUNT(*)::int AS tickets,
       COALESCE(SUM(total) FILTER (WHERE metodo_pago = 'efectivo'),0) AS efectivo,
       COALESCE(SUM(total) FILTER (WHERE metodo_pago = 'qr'),0) AS qr,
       COALESCE(SUM(total),0) AS total
     FROM ventas WHERE ${where.join(" AND ")}`, params
  );
  return rows[0];
}


export async function listarTurnosCaja(limite = 50) {
  const { rows } = await query(
    `SELECT id, abierto_por, apertura_en, monto_apertura, cerrado_por, cierre_en,
            monto_cierre, estado
     FROM turnos_caja ORDER BY id DESC LIMIT $1`,
    [Math.min(Math.max(parseInt(limite, 10) || 50, 1), 200)]
  );
  return rows;
}
