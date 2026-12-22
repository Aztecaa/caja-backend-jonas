
import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

pg.types.setTypeParser(1700, (v) =>
  v === null ? null : parseFloat(v)
);
pg.types.setTypeParser(20, (v) =>
  v === null ? null : parseInt(v, 10)
);
pg.types.setTypeParser(1082, (v) => v);

let pool;

export function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error("Falta DATABASE_URL en las variables de entorno");
    }

    const esRender = connectionString.includes(".render.com");

    pool = new pg.Pool({
      connectionString,
      ssl: esRender
        ? { rejectUnauthorized: false }
        : undefined,
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 15000,
    });

    pool.on("error", (err) => {
      console.error("⚠️ Error en conexión PostgreSQL:", err.message);
    });
  }

  return pool;
}

export const query = (texto, params) =>
  getPool().query(texto, params);

export async function tx(fn) {
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");
    const resultado = await fn(client);
    await client.query("COMMIT");
    return resultado;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignorar error secundario del rollback
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function cerrarPool() {
  if (pool) await pool.end();
  pool = undefined;
}
