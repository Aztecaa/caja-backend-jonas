import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { createServer } from "http";

import authRoutes from "./routes/auth.js";
import excelExport from "./routes/excel.js";
import productosRoutes from "./routes/productos.js";
import stockIORoutes from "./routes/stockIO.js";
import reportesRoutes from "./routes/reportes.js";
import faltantesRoutes from "./routes/faltantes.js";
import cajaRoutes from "./routes/caja.js";
import initSocketServer from "./server.js";
import { iniciarBase } from "./db/migrarJson.js";

dotenv.config();

if (!process.env.JWT_SECRET) {
  console.error("❌ Falta JWT_SECRET: configurá una clave segura en Render.");
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("❌ Falta DATABASE_URL: el servidor no puede arrancar sin la base de datos.");
  process.exit(1);
}

const app = express();
const isLocal = !process.env.NODE_ENV || process.env.NODE_ENV === "development";

const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "https://cajerosuper.netlify.app",
  "https://caja-backend-jonas.onrender.com",
];

app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);
      if (isLocal) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("CORS bloqueado: " + origin), false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

let ioRef = null;
app.use((req, res, next) => {
  req.io = ioRef;
  console.log(`📥 [${req.method}] ${req.originalUrl}`);
  next();
});

app.get("/", (req, res) =>
  res.json({
    ok: true,
    msg: "API Caja funcionando",
    modo: isLocal ? "local/exe" : "server",
  })
);

app.use("/api/auth", authRoutes);
app.use("/api/report", excelExport);
app.use("/api/productos", productosRoutes);
app.use("/api/stock", stockIORoutes);
app.use("/api/reportes", reportesRoutes);
app.use("/api/faltantes", faltantesRoutes);
app.use("/api/caja", cajaRoutes);

const server = createServer(app);

(async () => {
  try {
    await iniciarBase();
    ioRef = await initSocketServer(server, isLocal ? true : allowedOrigins);

    const PORT = process.env.PORT || 3000;
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error("❌ Error iniciando servidor:", err);
    process.exit(1);
  }
})();

app.use((err, req, res, next) => {
  console.error("❌ Error global:", err.message);
  res.status(500).json({ success: false, error: "Error interno del servidor" });
});