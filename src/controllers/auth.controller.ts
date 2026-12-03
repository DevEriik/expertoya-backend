import { Request, Response } from "express";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { prisma } from "../config/prisma";
import { AuthRequest } from "../middlewares/auth.middleware";
import {
  sendWelcomeEmail,
  sendPasswordResetEmail,
} from "../services/email.service";
import { subirArchivo } from "../services/storage.service";

const validatePasswordStrength = (password: string): string | null => {
  if (password.length < 8) {
    return "La contraseña debe tener al menos 8 caracteres.";
  }
  if (!/[A-Z]/.test(password)) {
    return "La contraseña debe contener al menos una letra mayúscula.";
  }
  if (!/\d/.test(password)) {
    return "La contraseña debe contener al menos un número.";
  }
  return null;
};

const getJwtSecret = (): string =>
  process.env.JWT_SECRET || "expertoya_clave_secreta_jwt_2026";

const buildResetOtpToken = (userId: string, code: string): string => {
  const hmac = crypto
    .createHmac("sha256", getJwtSecret())
    .update(`${userId}:${code}`)
    .digest("hex");
  return `OTP_RESET:${hmac}`;
};

const esMayorDeEdad = (fechaNacimientotxt: string): boolean => {
  const fechaNac = new Date(fechaNacimientotxt);
  if (isNaN(fechaNac.getTime())) return false;
  const hoy = new Date();
  let edad = hoy.getFullYear() - fechaNac.getFullYear();
  const mes = hoy.getMonth() - fechaNac.getMonth();
  if (mes < 0 || (mes === 0 && hoy.getDate() < fechaNac.getDate())) {
    edad--;
  }
  return edad >= 18;
};

export const register = async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      email,
      password,
      rol,
      nombre,
      apellido,
      telefono,
      fecha_nacimiento,
      foto_perfil,
      matricula_documento,
      descripcion_perfil,
    } = req.body;
    
    if (!email || !password || !nombre || !apellido || !fecha_nacimiento) {
      res
        .status(400)
        .json({ error: "Faltan campos obligatorios para el registro" });
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      res.status(400).json({
        error: "El formato del correo electrónico ingresado no es válido.",
      });
      return;
    }

    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    if (!esMayorDeEdad(fecha_nacimiento)) {
      res.status(400).json({
        error: "Debes ser mayor de 18 años para operar en ExpertoYa.",
      });
      return;
    }

    const rolesPermitidos = ["CLIENTE", "PROFESIONAL"];
    const rolUsuario: any = rolesPermitidos.includes(rol) ? rol : "CLIENTE";

    const usuarioExistente = await prisma.usuario.findUnique({
      where: { email },
    });

    if (usuarioExistente) {
      res.status(400).json({ error: "El correo ya está registrado" });
      return;
    }

    const password_hash = await bcrypt.hash(password, 10);

    const nuevoUsuario = await prisma.usuario.create({
      data: {
        email,
        password_hash,
        nombre,
        apellido,
        telefono,
        foto_perfil,
        fecha_nacimiento: new Date(fecha_nacimiento),
        rol: rolUsuario,
        ...(rolUsuario === "PROFESIONAL" && {
          profesional: {
            create: {
              matricula_documento,
              descripcion_perfil,
              estado_validado: false,
            },
          },
        }),
      },
      include: { profesional: true },
    });

    // Enviar correo de bienvenida
    await sendWelcomeEmail(nuevoUsuario.email, nuevoUsuario.nombre);

    res.status(201).json({
      mensaje: "Usuario registrado exitosamente",
      usuario: {
        id: nuevoUsuario.id,
        email: nuevoUsuario.email,
        nombre: nuevoUsuario.nombre,
        apellido: nuevoUsuario.apellido,
        rol: nuevoUsuario.rol,
        profesional: nuevoUsuario.profesional,
      },
    });
  } catch (error: any) {
    console.error("Error en registrar:", error);
    res.status(500).json({
      error: "Error interno al procesar el registro",
      detalle: error.message || error,
    });
  }
};

export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password, plataforma } = req.body;

    if (!email || !password) {
      res.status(400).json({ error: "Correo y contraseña son requeridos" });
      return;
    }

    const usuario = await prisma.usuario.findUnique({
      where: { email },
      include: { profesional: true },
    });

    if (!usuario || !(await bcrypt.compare(password, usuario.password_hash))) {
      res.status(401).json({ error: "Credenciales inválidas" });
      return;
    }

    if (!usuario.activo) {
      res.status(403).json({
        error: "Acceso denegado: Esta cuenta ha sido inhabilitada definitivamente por la administración.",
      });
      return;
    }

    if (usuario.suspendido_hasta && usuario.suspendido_hasta > new Date()) {
      res.status(403).json({
        error: "Acceso denegado: Esta cuenta se encuentra temporalmente suspendida.",
        suspendido_hasta: usuario.suspendido_hasta,
      });
      return;
    }

    const secret = process.env.JWT_SECRET || "expertoya_clave_secreta_jwt_2026";
    const token = jwt.sign({ userId: usuario.id, rol: usuario.rol }, secret, {
      expiresIn: "7d",
    });

    const fechaExpiracion = new Date();
    fechaExpiracion.setDate(fechaExpiracion.getDate() + 7);

    await prisma.sesion.create({
      data: {
        usuario_id: usuario.id,
        token,
        plataforma: plataforma || "WEB",
        expiresAt: fechaExpiracion,
      },
    });

    res.json({
      mensaje: "Inicio de sesión exitoso",
      token,
      usuario: {
        id: usuario.id,
        email: usuario.email,
        nombre: usuario.nombre,
        apellido: usuario.apellido,
        rol: usuario.rol,
        profesional: usuario.profesional,
      },
    });
  } catch (error: any) {
    console.error("Error en login:", error);
    res
      .status(500)
      .json({ error: "Error interno al procesar el inicio de sesión" });
  }
};

export const logout = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    const token = req.headers.authorization?.split(" ")[1];
    const pushToken =
      typeof req.body?.pushToken === "string" ? req.body.pushToken.trim() : "";

    if (token) {
      await prisma.sesion.deleteMany({ where: { token } });
    }

    if (pushToken) {
      await prisma.dispositivoPush
        .deleteMany({
          where: {
            token: pushToken,
            ...(req.user?.userId ? { userId: req.user.userId } : {}),
          },
        })
        .catch(() => {});
    }

    res.json({ mensaje: "Sesión cerrada correctamente" });
  } catch (error: any) {
    res
      .status(500)
      .json({ error: "Error interno al procesar el cierre de sesión" });
  }
};

export const updateProfile = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ error: "No autorizado" });
      return;
    }

    const { nombre, apellido, telefono, foto_perfil } = req.body;

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const file = req.file || files?.["foto_perfil"]?.[0] || files?.["foto"]?.[0];
    let finalFotoPerfil = foto_perfil;
    if (file) {
      finalFotoPerfil = await subirArchivo(file, "avatares");
    }

    const updatedUser = await prisma.usuario.update({
      where: { id: userId },
      data: {
        ...(nombre !== undefined && { nombre }),
        ...(apellido !== undefined && { apellido }),
        ...(telefono !== undefined && { telefono }),
        ...(finalFotoPerfil !== undefined && { foto_perfil: finalFotoPerfil }),
      },
    });

    res.json(updatedUser);
  } catch (error: any) {
    res.status(500).json({
      error: "Error al actualizar perfil",
      detalle: error.message || error,
    });
  }
};

export const forgotPassword = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { email } = req.body;

    if (!email) {
      res.status(400).json({ error: "El correo electrónico es requerido." });
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      res.status(400).json({
        error: "El formato del correo electrónico ingresado no es válido.",
      });
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    const usuario = await prisma.usuario.findUnique({
      where: { email: cleanEmail },
    });

    if (!usuario) {
      res.status(404).json({
        error:
          "No existe ninguna cuenta registrada con este correo electrónico.",
      });
      return;
    }

    const secret = getJwtSecret();
    const resetToken = jwt.sign(
      { userId: usuario.id, email: usuario.email, type: "password_reset" },
      secret,
      { expiresIn: "1h" },
    );

    const resetCode = crypto.randomInt(100000, 1000000).toString();
    const otpToken = buildResetOtpToken(usuario.id, resetCode);
    const otpExpiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await prisma.sesion.deleteMany({
      where: {
        usuario_id: usuario.id,
        plataforma: "PASSWORD_RESET_OTP",
      },
    });

    await prisma.sesion.create({
      data: {
        usuario_id: usuario.id,
        token: otpToken,
        plataforma: "PASSWORD_RESET_OTP",
        expiresAt: otpExpiresAt,
      },
    });

    const frontendUrl =
      process.env.FRONTEND_URL || "http://localhost:5173";
    const resetUrl = `${frontendUrl}/reset-password?token=${resetToken}`;

    await sendPasswordResetEmail(
      usuario.email,
      usuario.nombre,
      resetToken,
      resetUrl,
      resetCode,
    );

    res.status(200).json({
      mensaje:
        "Te enviamos un código de 6 dígitos a tu correo electrónico para restablecer tu contraseña.",
    });
  } catch (error: any) {
    console.error("Error en forgotPassword:", error);
    res.status(500).json({
      error: "Error interno al procesar la solicitud de recuperación.",
      detalle: error.message || error,
    });
  }
};

export const verifyResetCode = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { email, code } = req.body;

    if (!email || !code) {
      res.status(400).json({
        error: "El correo electrónico y el código de 6 dígitos son obligatorios.",
      });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanCode = String(code).trim();

    if (!/^\d{6}$/.test(cleanCode)) {
      res.status(400).json({
        error: "El código debe ser numérico de 6 dígitos.",
      });
      return;
    }

    const usuario = await prisma.usuario.findUnique({
      where: { email: cleanEmail },
    });

    if (!usuario) {
      res.status(400).json({
        error: "El código de verificación es incorrecto o ha expirado.",
      });
      return;
    }

    const expectedToken = buildResetOtpToken(usuario.id, cleanCode);
    const otpSession = await prisma.sesion.findFirst({
      where: {
        usuario_id: usuario.id,
        plataforma: "PASSWORD_RESET_OTP",
        token: expectedToken,
        expiresAt: { gt: new Date() },
      },
    });

    if (!otpSession) {
      res.status(400).json({
        error: "El código de verificación es incorrecto o ha expirado. Solicitá uno nuevo.",
      });
      return;
    }

    res.status(200).json({
      valido: true,
      mensaje: "Código verificado correctamente.",
    });
  } catch (error: any) {
    console.error("Error en verifyResetCode:", error);
    res.status(500).json({
      error: "Error interno al verificar el código.",
      detalle: error.message || error,
    });
  }
};

export const resetPassword = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { token, email, code, password } = req.body;

    if (!password || (!token && (!email || !code))) {
      res.status(400).json({
        error: "El código de verificación y la nueva contraseña son obligatorios.",
      });
      return;
    }

    const passwordError = validatePasswordStrength(String(password));
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    let userId: string | null = null;

    if (email && code) {
      const cleanEmail = String(email).trim().toLowerCase();
      const cleanCode = String(code).trim();

      if (!/^\d{6}$/.test(cleanCode)) {
        res.status(400).json({
          error: "El código debe ser numérico de 6 dígitos.",
        });
        return;
      }

      const usuarioByEmail = await prisma.usuario.findUnique({
        where: { email: cleanEmail },
      });

      if (!usuarioByEmail) {
        res.status(400).json({
          error: "El código de verificación es incorrecto o ha expirado. Solicitá uno nuevo.",
        });
        return;
      }

      const expectedToken = buildResetOtpToken(usuarioByEmail.id, cleanCode);
      const otpSession = await prisma.sesion.findFirst({
        where: {
          usuario_id: usuarioByEmail.id,
          plataforma: "PASSWORD_RESET_OTP",
          token: expectedToken,
          expiresAt: { gt: new Date() },
        },
      });

      if (!otpSession) {
        res.status(400).json({
          error: "El código de verificación es incorrecto o ha expirado. Solicitá uno nuevo.",
        });
        return;
      }

      userId = usuarioByEmail.id;
    } else if (token) {
      const secret = getJwtSecret();
      let decoded: any;
      try {
        decoded = jwt.verify(token, secret);
      } catch (jwtErr: any) {
        res.status(400).json({
          error:
            "El token de recuperación es inválido o ha expirado. Por favor solicita uno nuevo.",
        });
        return;
      }

      if (decoded.type !== "password_reset" || !decoded.userId) {
        res.status(400).json({
          error: "El token proporcionado no es válido para restablecer contraseña.",
        });
        return;
      }

      userId = decoded.userId;
    }

    const usuario = userId
      ? await prisma.usuario.findUnique({ where: { id: userId } })
      : null;

    if (!usuario) {
      res.status(404).json({
        error: "El usuario asociado a esta solicitud no existe.",
      });
      return;
    }

    const password_hash = await bcrypt.hash(password, 10);

    await prisma.usuario.update({
      where: { id: usuario.id },
      data: { password_hash },
    });

    // Invalida las sesiones existentes (y códigos OTP) del usuario por seguridad
    await prisma.sesion.deleteMany({
      where: { usuario_id: usuario.id },
    });

    res.status(200).json({
      mensaje:
        "Tu contraseña ha sido restablecida con éxito. Ya puedes iniciar sesión con tu nueva clave.",
    });
  } catch (error: any) {
    console.error("Error en resetPassword:", error);
    res.status(500).json({
      error: "Error interno al restablecer la contraseña.",
      detalle: error.message || error,
    });
  }
};

