import express from "express";
import {
  ErrorNegocio,
  listarProductos,
  exportarStockJSON,
  importarProductos,
  crearBackup,
} from "../db/repo.js";
import ExcelJS from "exceljs";
import { soloSupervisor } from "../middleware/auth.js";

const router = express.Router();
router.use(soloSupervisor);

router.get("/export/json", async (req, res) => {
  try {
    const json = await exportarStockJSON();
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="stock-${new Date().toISOString().slice(0, 10)}.json"`
    );
    res.send(json);
  } catch (err) {
    console.error("❌ stock export:", err.message);
    res.status(500).json({ ok: false, msg: "Error interno del servidor" });
  }
});

router.get("/export/excel", async (req, res) => {
  try {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Stock");
    sheet.columns = [
      { header: "Código", key: "codigo", width: 18 },
      { header: "Nombre", key: "nombre", width: 32 },
      { header: "Precio Costo", key: "precioCosto", width: 14 },
      { header: "Precio Venta", key: "precioVenta", width: 14 },
      { header: "Stock", key: "cantidadUnidadesSueltas", width: 10 },
      { header: "En Promoción", key: "enPromocion", width: 14 },
      { header: "Ganancia Unit.", key: "ganancia", width: 14 },
      { header: "Margen %", key: "margen", width: 12 },
    ];

    const productos = await listarProductos();
    productos.forEach((p) => {
      const costo = Number(p.precioCosto) || 0;
      const venta = Number(p.precioVenta) || 0;
      const ganancia = venta - costo;
      const margen = costo > 0 ? ((ganancia / costo) * 100).toFixed(1) : "0";
      sheet.addRow({
        codigo: p.codigo,
        nombre: p.nombre,
        precioCosto: costo,
        precioVenta: venta,
        cantidadUnidadesSueltas: p.cantidadUnidadesSueltas,
        enPromocion: p.enPromocion ? "SÍ" : "NO",
        ganancia,
        margen: Number(margen),
      });
    });

    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1E293B" },
    };

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="stock-${new Date().toISOString().slice(0, 10)}.xlsx"`
    );
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    console.error("❌ stock export:", err.message);
    res.status(500).json({ ok: false, msg: "Error interno del servidor" });
  }
});

router.post("/import", express.json({ limit: "10mb" }), async (req, res) => {
  try {
    const { json, reemplazar = false } = req.body;
    if (!json) {
      return res.status(400).json({ ok: false, msg: "Falta el campo json" });
    }
    const lista = typeof json === "string" ? JSON.parse(json) : json;
    const resultado = await importarProductos(
      lista,
      { reemplazar: Boolean(reemplazar) },
      req.user.userName
    );
    if (req.io) req.io.emit("stockActualizado", resultado);
    res.json({
      ok: true,
      total: resultado.length,
      modo: reemplazar ? "reemplazo" : "merge",
    });
  } catch (err) {
    const esNegocio = err instanceof ErrorNegocio || err instanceof SyntaxError;
    res.status(esNegocio ? 400 : 500).json({
      ok: false,
      msg: esNegocio ? err.message : "Error interno del servidor",
    });
  }
});

router.post("/backup", async (req, res) => {
  try {
    await crearBackup("manual");
    res.json({ ok: true, msg: "Backup guardado en la base de datos" });
  } catch (err) {
    console.error("❌ backup:", err.message);
    res.status(500).json({ ok: false, msg: "No se pudo hacer el backup" });
  }
});

router.get("/info", async (req, res) => {
  try {
    res.json({ totalProductos: (await listarProductos()).length });
  } catch (err) {
    res.status(500).json({ ok: false, msg: "Error interno del servidor" });
  }
});

export default router;