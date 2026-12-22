import express from "express";
import {
  ErrorNegocio,
  listarVentas,
  listarMovimientos,
  resumenVentas,
  auditoriaStock,
} from "../db/repo.js";
import { soloSupervisor } from "../middleware/auth.js";

const router = express.Router();
router.use(soloSupervisor);

const manejar = (fn) => async (req, res) => {
  try {
    res.json(await fn(req.query));
  } catch (err) {
    const esNegocio = err instanceof ErrorNegocio;
    if (!esNegocio) console.error("❌ /api/reportes:", err.message);
    res.status(esNegocio ? 400 : 500).json({
      ok: false,
      msg: esNegocio ? err.message : "Error interno del servidor",
    });
  }
};

// ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD (en hora de Argentina)
router.get("/ventas", manejar((q) => listarVentas(q)));
router.get("/ventas/resumen", manejar((q) => resumenVentas(q)));

// ?codigo=...&desde=...&hasta=...&limite=...
router.get("/movimientos", manejar((q) => listarMovimientos(q)));

// Productos cuyo stock no coincide con la suma de sus movimientos (debería estar vacío)
router.get("/auditoria", manejar(() => auditoriaStock()));

export default router;
