import express from "express";
import {
  ErrorNegocio, listarVentas, anularVenta, cambiarMetodoVenta,
  obtenerTurnoActivo, abrirTurnoCaja, cerrarTurnoCaja, dashboardCaja, listarTurnosCaja
} from "../db/repo.js";
import { soloSupervisor } from "../middleware/auth.js";

const router = express.Router();
router.use(soloSupervisor);

const manejar = (fn) => async (req, res) => {
  try { res.json({ ok: true, ...(await fn(req)) }); }
  catch (err) {
    const negocio = err instanceof ErrorNegocio;
    if (!negocio) console.error("❌ /api/caja:", err.message);
    res.status(negocio ? 400 : 500).json({ ok: false, msg: negocio ? err.message : "Error interno del servidor" });
  }
};

router.get("/tickets", manejar(async (req) => ({ tickets: await listarVentas(req.query) })));
router.get("/turno", manejar(async () => ({ turno: await obtenerTurnoActivo() })));
router.get("/dashboard", manejar(async (req) => ({ dashboard: await dashboardCaja(req.query) })));
router.get("/turnos", manejar(async () => ({ turnos: await listarTurnosCaja() })));
router.post("/turno/abrir", manejar(async (req) => ({ turno: await abrirTurnoCaja(req.user.userName, req.body?.montoApertura ?? 0) })));
router.post("/turno/cerrar", manejar(async (req) => ({ turno: await cerrarTurnoCaja(req.user.userName, req.body?.montoCierre ?? 0) })));
router.post("/tickets/:id/anular", manejar(async (req) => {
  await anularVenta(req.params.id, req.user.userName);
  if (req.io) req.io.emit("ticketsActualizados");
  return { mensaje: "Ticket anulado; se conservó en el historial" };
}));
router.patch("/tickets/:id/metodo", manejar(async (req) => {
  await cambiarMetodoVenta(req.params.id, req.body?.metodoPago);
  if (req.io) req.io.emit("ticketsActualizados");
  return { mensaje: "Método de pago actualizado" };
}));

export default router;
