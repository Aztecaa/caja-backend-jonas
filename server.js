import { Server } from "socket.io";
import {
  ErrorNegocio,
  listarProductos,
  listarLotes,
  listarBultos,
  guardarProducto,
  eliminarProducto,
  guardarBulto,
  eliminarBulto,
  guardarLote,
  eliminarLote,
  importarProductos,
  registrarVenta,
  anularVenta,
  cambiarMetodoVenta,
  crearBackup,
  backupDiario,
  exportarStockJSON,
} from "./db/repo.js";
import { verificarToken } from "./middleware/auth.js";

// Eventos que modifican o exportan stock: solo supervisor
const EVENTOS_SUPERVISOR = [
  "agregarProducto",
  "eliminarProducto",
  "agregarBulto",
  "eliminarBulto",
  "agregarLote",
  "eliminarLote",
  "exportarStock",
  "importarStock",
  "hacerBackup",
];

// Mensaje seguro para el usuario: el detalle técnico queda solo en el log
const mensajeDe = (err, porDefecto) =>
  err instanceof ErrorNegocio ? err.message : porDefecto;

export default async function initSocketServer(server, allowedOrigins) {
  console.log("🚀 Inicializando Socket.IO...");

  setInterval(() => {
    backupDiario().catch((e) => console.error("❌ Backup diario:", e.message));
  }, 6 * 60 * 60 * 1000);

  const io = new Server(server, {
    cors: {
      origin: allowedOrigins,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });

  // Solo se conecta quien trae un token válido
  io.use((socket, next) => {
    try {
      socket.data.user = verificarToken(socket.handshake.auth?.token);
      if (socket.data.user.rol === "faltantes") return next(new Error("Acceso solo por Faltantes"));
      next();
    } catch {
      next(new Error("No autenticado"));
    }
  });

  const emitirStock = async () => io.emit("stockActualizado", await listarProductos());
  const emitirLotes = async () => io.emit("lotesActualizados", await listarLotes());
  const emitirBultos = async () => io.emit("bultosActualizados", await listarBultos());

  let ultimoBorradorKiosco = null;

  io.on("connection", async (socket) => {
    const usuario = socket.data.user.userName;
    const rol = socket.data.user.rol;
    if (rol === "supervisor") {
      socket.join("supervisores");
      if (ultimoBorradorKiosco) socket.emit("kioscoBorradorActualizado", ultimoBorradorKiosco);
    }
    console.log(`🟢 Cliente conectado: ${socket.id} (${usuario})`);

    socket.use(([evento], next) => {
      if (EVENTOS_SUPERVISOR.includes(evento) && socket.data.user.rol !== "supervisor") {
        socket.emit("errorStock", { msg: "Sin permisos" });
        return next(new Error("Sin permisos"));
      }
      next();
    });
    socket.on("error", () => {});

    // Cada handler atrapa sus errores: una falla de la base nunca tumba el servidor
    const seguro = (porDefecto, fn) => async (...args) => {
      try {
        await fn(...args);
      } catch (err) {
        console.error(`❌ ${porDefecto}:`, err.message);
        socket.emit("errorStock", { msg: mensajeDe(err, porDefecto) });
      }
    };

    try {
      socket.emit("stockActualizado", await listarProductos());
      socket.emit("lotesActualizados", await listarLotes());
      socket.emit("bultosActualizados", await listarBultos());
    } catch (err) {
      console.error("❌ No se pudo enviar el stock inicial:", err.message);
      socket.emit("errorStock", { msg: "No se pudo leer el stock del servidor" });
    }

    socket.on(
      "agregarProducto",
      seguro("No se pudo guardar el producto", async (data) => {
        if (await guardarProducto(data, usuario)) await emitirStock();
      })
    );

    socket.on(
      "eliminarProducto",
      seguro("No se pudo eliminar el producto", async (codigo) => {
        if (await eliminarProducto(String(codigo), usuario)) await emitirStock();
      })
    );

    // payload: { ticketId, metodoPago, items } (o, en versiones viejas, solo el array de items)
    // ack: responde { ok } para que la caja sepa si la venta quedó registrada
    socket.on("confirmarVenta", async (payload, ack) => {
      const responder = typeof ack === "function" ? ack : () => {};
      try {
        const { ticketId, metodoPago, items } = Array.isArray(payload)
          ? { items: payload }
          : payload || {};
        const resultado = await registrarVenta({ ticketId, metodoPago, items }, usuario);
        if (!resultado) return responder({ ok: false, msg: "La venta no tiene productos válidos" });

        if (!resultado.duplicada) {
          await emitirStock();
          await emitirLotes();
          io.to("supervisores").emit("ticketsActualizados");
        }
        responder({ ok: true, ventaId: resultado.ventaId, duplicada: resultado.duplicada });
      } catch (err) {
        console.error("❌ Error en confirmarVenta:", err.message);
        responder({ ok: false, msg: "No se pudo registrar la venta" });
      }
    });

    // Employee puede corregir/anular únicamente sus propios tickets desde TablaCaja.
    socket.on("cambiarMetodoTicketCaja", async (payload, ack) => {
      const responder = typeof ack === "function" ? ack : () => {};
      try {
        if (rol !== "employee") throw new Error("Sin permisos");
        await cambiarMetodoVenta(payload?.ventaId, payload?.metodoPago, usuario, true);
        io.to("supervisores").emit("ticketsActualizados");
        responder({ ok: true });
      } catch (err) {
        responder({ ok: false, msg: mensajeDe(err, "No se pudo cambiar el medio de pago") });
      }
    });

    socket.on("anularTicketCaja", async (payload, ack) => {
      const responder = typeof ack === "function" ? ack : () => {};
      try {
        if (rol !== "employee") throw new Error("Sin permisos");
        await anularVenta(payload?.ventaId, usuario, true);
        io.to("supervisores").emit("ticketsActualizados");
        responder({ ok: true });
      } catch (err) {
        responder({ ok: false, msg: mensajeDe(err, "No se pudo anular el ticket") });
      }
    });

    // El kiosco comparte su carrito en curso; solo lo reciben los supervisores.
    socket.on("actualizarBorradorCaja", (data) => {
      if (rol !== "employee") return;
      const items = Array.isArray(data?.items) ? data.items.slice(0, 100).map((i) => ({
        codigo: String(i.codigo || "").slice(0, 80),
        nombre: String(i.nombre || "").slice(0, 160),
        cantidad: Math.max(0, Number(i.cantidad) || 0),
        precio: Math.max(0, Number(i.precio) || 0),
      })) : [];
      ultimoBorradorKiosco = {
        usuario,
        items,
        total: items.reduce((sum, i) => sum + i.cantidad * i.precio, 0),
        actualizadoEn: new Date().toISOString(),
      };
      io.to("supervisores").emit("kioscoBorradorActualizado", ultimoBorradorKiosco);
    });

    socket.on(
      "agregarBulto",
      seguro("No se pudo guardar el bulto", async (data) => {
        await guardarBulto(data);
        await emitirBultos();
      })
    );

    socket.on(
      "eliminarBulto",
      seguro("No se pudo eliminar el bulto", async (codigo) => {
        await eliminarBulto(String(codigo));
        await emitirBultos();
      })
    );

    // data: { id, codigoBulto, cantidadBultos, costoLote, fechaVencimiento }
    socket.on(
      "agregarLote",
      seguro("No se pudo guardar el lote", async (data) => {
        await guardarLote(data, usuario);
        await emitirLotes();
        await emitirStock();
      })
    );

    socket.on(
      "eliminarLote",
      seguro("No se pudo eliminar el lote", async (id) => {
        await eliminarLote(String(id));
        await emitirLotes();
      })
    );

    socket.on(
      "exportarStock",
      seguro("Error al exportar", async () => {
        const json = await exportarStockJSON();
        socket.emit("stockExportado", { json, fecha: new Date().toISOString() });
      })
    );

    socket.on(
      "importarStock",
      seguro("Error al importar", async (data) => {
        const { json, reemplazar = false } = data || {};
        if (!json) throw new ErrorNegocio("No se recibió JSON");
        let lista;
        try {
          lista = JSON.parse(json);
        } catch {
          throw new ErrorNegocio("El archivo no es un JSON válido");
        }
        const productos = await importarProductos(lista, { reemplazar }, usuario);
        io.emit("stockActualizado", productos);
        socket.emit("importacionOk", {
          total: productos.length,
          modo: reemplazar ? "reemplazo" : "merge",
        });
      })
    );

    socket.on(
      "hacerBackup",
      seguro("No se pudo hacer el backup", async () => {
        await crearBackup("manual");
        socket.emit("backupOk", { fecha: new Date().toISOString() });
      })
    );

    socket.on("disconnect", () => {
      if (rol === "employee" && ultimoBorradorKiosco?.usuario === usuario) {
        ultimoBorradorKiosco = { usuario, items: [], total: 0, actualizadoEn: new Date().toISOString() };
        io.to("supervisores").emit("kioscoBorradorActualizado", ultimoBorradorKiosco);
      }
      console.log(`🔴 Cliente desconectado: ${socket.id}`);
    });
  });

  console.log("📡 Socket.IO listo");
  return io;
}
