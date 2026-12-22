import express from "express";
import {
  ErrorNegocio,
  listarProductos,
  guardarProducto,
  eliminarProducto,
} from "../db/repo.js";
import { requiereLogin, soloSupervisor, soloSupervisorOEmpleado } from "../middleware/auth.js";

const router = express.Router();

const fallo = (res, err) => {
  console.error("❌ /api/productos:", err.message);
  const status = err instanceof ErrorNegocio ? 400 : 500;
  res.status(status).json({
    ok: false,
    msg: err instanceof ErrorNegocio ? err.message : "Error interno del servidor",
  });
};

router.get("/", soloSupervisorOEmpleado, async (req, res) => {
  try {
    res.json(await listarProductos());
  } catch (err) {
    fallo(res, err);
  }
});

router.post("/", soloSupervisor, async (req, res) => {
  try {
    if (!String(req.body?.codigo ?? "").trim()) {
      return res.status(400).json({ ok: false, msg: "El código es obligatorio" });
    }
    await guardarProducto(req.body, req.user.userName);
    const productos = await listarProductos();
    if (req.io) req.io.emit("stockActualizado", productos);
    res.json({ ok: true, productos });
  } catch (err) {
    fallo(res, err);
  }
});

router.delete("/:codigo", soloSupervisor, async (req, res) => {
  try {
    const borrado = await eliminarProducto(req.params.codigo, req.user.userName);
    if (!borrado) {
      return res.status(404).json({ ok: false, msg: "Producto no encontrado" });
    }
    const productos = await listarProductos();
    if (req.io) req.io.emit("stockActualizado", productos);
    res.json({ ok: true, productos });
  } catch (err) {
    fallo(res, err);
  }
});

export default router;
