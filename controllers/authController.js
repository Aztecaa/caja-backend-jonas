import dotenv from "dotenv";
import bcrypt from "bcrypt";
import { ROLES, firmarToken } from "../middleware/auth.js";
dotenv.config();

const cargarUsuarios = () => {
  const usuarios = [];
  for (let i = 1; process.env[`USER${i}_USERNAME`]; i++) {
    let rol = (process.env[`USER${i}_ROLE`] || "").trim().toLowerCase();
    if (!ROLES.includes(rol)) rol = "employee";
    usuarios.push({
      userName: process.env[`USER${i}_USERNAME`],
      password: process.env[`USER${i}_PASSWORD`] || "",
      passwordHash: process.env[`USER${i}_PASSWORD_HASH`] || "",
      rol,
    });
  }
  return usuarios;
};

export const login = async (req, res) => {
  try {
    if (!process.env.JWT_SECRET) return res.status(500).json({ error: "Servidor sin JWT_SECRET configurado" });
    const { userName, password } = req.body || {};
    if (!userName || !password) return res.status(400).json({ error: "Faltan credenciales" });
    const nombre = String(userName).toLowerCase().trim();
    const usuario = cargarUsuarios().find(u => u.userName.toLowerCase().trim() === nombre);
    let valido = false;
    if (usuario?.passwordHash) valido = await bcrypt.compare(String(password), usuario.passwordHash);
    else if (usuario?.password) valido = usuario.password === String(password);
    if (!usuario || !valido) return res.status(401).json({ error: "Usuario o contraseña inválidos" });
    return res.json({ mensaje: "Login exitoso", rol: usuario.rol, userName: usuario.userName, token: firmarToken(usuario) });
  } catch (err) {
    console.error("Error en login:", err.message);
    return res.status(500).json({ error: "Error interno del servidor" });
  }
};
export const registrar = (_req, res) => res.status(403).json({ error: "Registro deshabilitado en esta app" });
