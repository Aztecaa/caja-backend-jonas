const num = (v) => Number(v) || 0;

export const redondear = (n, decimales = 3) => {
  const f = 10 ** decimales;
  return Math.round((Number(n) + Number.EPSILON) * f) / f;
};

export function normalizarProducto(data = {}) {
  return {
    codigo: String(data.codigo ?? "").trim(),
    nombre: String(data.nombre ?? "").trim() || "Sin nombre",
    precioCosto: num(data.precioCosto ?? data.costo),
    precioVenta: num(data.precioVenta ?? data.precio),
    stock: num(data.cantidadUnidadesSueltas ?? data.cantidad),
    stockMinimo: num(data.stockMinimo),
    enPromocion: Boolean(data.enPromocion),
  };
}

export function normalizarBulto(data = {}) {
  return {
    codigo: String(data.codigo ?? "").trim(),
    nombre: String(data.nombre ?? "").trim() || "Sin nombre",
    unidadAsignada: String(data.unidadAsignada ?? "").trim(),
    unidadesPorBulto: num(data.unidadesPorBulto),
  };
}

// data: { id, codigoBulto, cantidadBultos, costoLote, fechaVencimiento }
// bulto: { codigo, unidadAsignada, unidadesPorBulto }
export function normalizarLote(data = {}, bulto = {}) {
  const cantidadBultos = num(data.cantidadBultos);
  const unidadesContenidas = cantidadBultos * num(bulto.unidadesPorBulto);
  const costoLote = num(data.costoLote);
  return {
    id: String(data.id ?? "").trim(),
    codigoBulto: String(data.codigoBulto ?? bulto.codigo ?? "").trim(),
    unidadAsignada: String(bulto.unidadAsignada ?? "").trim(),
    cantidadBultos,
    costoLote,
    unidadesContenidas,
    precioUnitario:
      unidadesContenidas > 0 ? Number((costoLote / unidadesContenidas).toFixed(2)) : 0,
    cantidadActual:
      data.cantidadActual !== undefined ? num(data.cantidadActual) : undefined,
    fechaVencimiento: /^\d{4}-\d{2}-\d{2}/.test(String(data.fechaVencimiento ?? ""))
      ? String(data.fechaVencimiento).slice(0, 10)
      : null,
    fechaIngreso: /^\d{4}-\d{2}-\d{2}/.test(String(data.fechaIngreso ?? ""))
      ? String(data.fechaIngreso).slice(0, 10)
      : null,
  };
}


// Esquema PostgreSQL. CREATE IF NOT EXISTS permite desplegarlo en una DB vacía
// y ALTER ... IF NOT EXISTS agrega las columnas nuevas en instalaciones existentes.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  clave text PRIMARY KEY, valor text, actualizado_en timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS productos (
  codigo text PRIMARY KEY, nombre text NOT NULL DEFAULT 'Sin nombre',
  precio_costo numeric(14,3) NOT NULL DEFAULT 0,
  precio_venta numeric(14,3) NOT NULL DEFAULT 0,
  stock numeric(14,3) NOT NULL DEFAULT 0,
  en_promocion boolean NOT NULL DEFAULT false,
  activo boolean NOT NULL DEFAULT true,
  orden bigserial,
  stock_minimo numeric(14,3) NOT NULL DEFAULT 0,
  creado_en timestamptz NOT NULL DEFAULT now(), actualizado_en timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE productos ADD COLUMN IF NOT EXISTS stock_minimo numeric(14,3) NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS bultos (
  codigo text PRIMARY KEY, nombre text NOT NULL DEFAULT 'Sin nombre',
  unidad_asignada text NOT NULL DEFAULT '', unidades_por_bulto numeric(14,3) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS lotes (
  id text PRIMARY KEY, codigo_bulto text NOT NULL, unidad_asignada text NOT NULL DEFAULT '',
  cantidad_bultos numeric(14,3) NOT NULL DEFAULT 0, costo_lote numeric(14,3) NOT NULL DEFAULT 0,
  unidades_contenidas numeric(14,3) NOT NULL DEFAULT 0, precio_unitario numeric(14,3) NOT NULL DEFAULT 0,
  cantidad_actual numeric(14,3) NOT NULL DEFAULT 0, fecha_vencimiento date, fecha_ingreso date NOT NULL DEFAULT CURRENT_DATE
);
CREATE TABLE IF NOT EXISTS ventas (
  id bigserial PRIMARY KEY, ticket_id text UNIQUE, usuario text NOT NULL,
  metodo_pago text NOT NULL DEFAULT 'sin_dato', total numeric(14,2) NOT NULL DEFAULT 0,
  fecha timestamptz NOT NULL DEFAULT now(),
  anulada boolean NOT NULL DEFAULT false,
  anulada_en timestamptz,
  anulada_por text
);
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada boolean NOT NULL DEFAULT false;
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada_en timestamptz;
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada_por text;
CREATE TABLE IF NOT EXISTS turnos_caja (
  id bigserial PRIMARY KEY,
  abierto_por text NOT NULL,
  apertura_en timestamptz NOT NULL DEFAULT now(),
  monto_apertura numeric(14,2) NOT NULL DEFAULT 0,
  cerrado_por text,
  cierre_en timestamptz,
  monto_cierre numeric(14,2),
  estado text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto','cerrado'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_un_turno_abierto ON turnos_caja (estado) WHERE estado = 'abierto';
CREATE INDEX IF NOT EXISTS idx_ventas_fecha ON ventas(fecha DESC);
CREATE TABLE IF NOT EXISTS venta_items (
  id bigserial PRIMARY KEY, venta_id bigint NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  codigo text NOT NULL, nombre text NOT NULL, cantidad numeric(14,3) NOT NULL,
  precio_unitario numeric(14,3) NOT NULL DEFAULT 0, costo_unitario numeric(14,3) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS movimientos_stock (
  id bigserial PRIMARY KEY, codigo text NOT NULL, tipo text NOT NULL,
  cantidad numeric(14,3) NOT NULL, stock_resultante numeric(14,3) NOT NULL,
  usuario text, venta_id bigint REFERENCES ventas(id) ON DELETE SET NULL,
  lote_id text, nota text, fecha timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_movimientos_codigo_fecha ON movimientos_stock(codigo, fecha DESC);
CREATE INDEX IF NOT EXISTS idx_ventas_fecha ON ventas(fecha DESC);
CREATE TABLE IF NOT EXISTS backups (
  id bigserial PRIMARY KEY, motivo text NOT NULL, datos jsonb NOT NULL DEFAULT '[]'::jsonb,
  fecha timestamptz NOT NULL DEFAULT now()
);
`;
