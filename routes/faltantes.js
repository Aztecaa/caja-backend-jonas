import express from "express";
import { listarFaltantes, actualizarStockMinimo, ErrorNegocio } from "../db/repo.js";
import { query } from "../db/pool.js";
import { soloFaltantes, soloSupervisor } from "../middleware/auth.js";
const router = express.Router();
router.get("/", soloFaltantes, async (_req, res) => {
  try { res.json(await listarFaltantes()); }
  catch (e) { console.error("/api/faltantes", e.message); res.status(500).json({ ok:false, msg:"No se pudieron cargar los faltantes" }); }
});
router.get("/configuracion", soloSupervisor, async (_req, res) => {
  try {
    const { rows } = await query(`SELECT codigo, nombre, stock AS "cantidadUnidadesSueltas", stock_minimo AS "stockMinimo" FROM productos WHERE activo ORDER BY nombre`);
    res.json(rows);
  } catch (e) { console.error("/api/faltantes/configuracion", e.message); res.status(500).json({ ok:false, msg:"No se pudo cargar la configuración" }); }
});
router.put("/:codigo/minimo", soloSupervisor, async (req, res) => {
  try { res.json({ ok:true, faltantes: await actualizarStockMinimo(req.params.codigo, req.body?.stockMinimo) }); }
  catch (e) { res.status(e instanceof ErrorNegocio ? 400 : 500).json({ ok:false, msg:e.message }); }
});
export default router;
