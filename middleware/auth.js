import jwt from "jsonwebtoken";

export const ROLES = ["supervisor", "employee", "faltantes"];

export function firmarToken({ userName, rol }) {
  return jwt.sign({ userName, rol }, process.env.JWT_SECRET, {
    expiresIn: "12h",
  });
}

export function verificarToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

// Cualquier usuario logueado (supervisor o employee)
export function requiereLogin(req, res, next) {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ error: "No autenticado" });
  try {
    req.user = verificarToken(token);
    next();
  } catch {
    res.status(401).json({ error: "Sesión inválida o vencida" });
  }
}

// Solo supervisor (incluye la verificación de login)
export const soloSupervisor = [
  requiereLogin,
  (req, res, next) =>
    req.user.rol === "supervisor"
      ? next()
      : res.status(403).json({ error: "Sin permisos" }),
];


export const soloFaltantes = [
  requiereLogin,
  (req, res, next) => ["supervisor", "faltantes"].includes(req.user.rol)
    ? next() : res.status(403).json({ error: "Sin permisos" }),
];
export const soloSupervisorOEmpleado = [
  requiereLogin,
  (req, res, next) => ["supervisor", "employee"].includes(req.user.rol)
    ? next() : res.status(403).json({ error: "Sin permisos" }),
];
