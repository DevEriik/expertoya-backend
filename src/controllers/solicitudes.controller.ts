import { Response } from "express";
import { AuthRequest } from "../middlewares/auth.middleware";
import { prisma } from "../config/prisma";
import { notificacionService } from "../services/notification.service";

export const crearSolicitud = async (req: AuthRequest, res: Response) => {
  try {
    const clienteId = req.user?.userId;
    const {
      profesionalId, 
      servicioId,
      descripcion,
      fechaTentativa,
      franjaHoraria,
    } = req.body;

    if (!profesionalId || !servicioId || !descripcion || !fechaTentativa) {
      return res
        .status(400)
        .json({ error: "Todos los campos obligatorios son requeridos" });
    }

    const nuevaSolicitud = await prisma.solicitudTrabajo.create({
      data: {
        cliente_id: clienteId!,
        servicio_id: servicioId,
        fecha_solicitada: new Date(fechaTentativa),
        estado_solicitud_trabajo: "PENDIENTE",
        descripcion: descripcion,
        franja_horaria: franjaHoraria || "A coordinar",
        expira_at: new Date(Date.now() + 48 * 60 * 60 * 1000), 
      },
      include: {
        cliente: {
          select: { nombre: true, apellido: true },
        },
        servicio: {
          include: {
            oficio: true,
          },
        },
      },
    });

    const nombreCliente = `${nuevaSolicitud.cliente?.nombre ?? "Un cliente"} ${nuevaSolicitud.cliente?.apellido ?? ""}`.trim();
    const tituloServicio = nuevaSolicitud.servicio?.titulo_servicio || "tu servicio";
    const receptorId = nuevaSolicitud.servicio?.profesional_id || profesionalId;

    if (receptorId) {
      notificacionService
        .sendPushNotification(
          receptorId,
          "Nueva solicitud de trabajo",
          `${nombreCliente} solicitó "${tituloServicio}"`,
          {
            type: "NUEVA_SOLICITUD",
            solicitudId: nuevaSolicitud.id,
            ruta: "/solicitudes",
            critica: true,
          },
        )
        .catch((err: any) =>
          console.error("[crearSolicitud] Error enviando push:", err?.message || err),
        );
    }

    return res.status(201).json({
      message: "Solicitud creada con éxito",
      data: nuevaSolicitud,
    });
  } catch (error) {
    console.error("Error al crear solicitud:", error);
    return res
      .status(500)
      .json({ error: "Error interno al procesar la solicitud" });
  }
};

export const obtenerSolicitudesCliente = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const clienteId = req.user?.userId;

    const solicitudes = await prisma.solicitudTrabajo.findMany({
      where: { cliente_id: clienteId },
      include: {
        resena: true,
        pagos: {
          select: {
            estado_pago: true,
          },
        },
        servicio: {
          include: {
            oficio: true,
            profesional: {
              include: {
                usuario: {
                  select: { nombre: true, apellido: true, foto_perfil: true },
                },
              },
            },
          },
        },
      },
      orderBy: { fecha_solicitada: "desc" },
    });

    const solicitudesMapeadas = solicitudes.map((sol) => ({
      _id: sol.id,
      id: sol.id,
      estado: sol.estado_solicitud_trabajo,
      fechaTentativa: sol.fecha_solicitada,
      createdAt: sol.actualizado_en,
      profesionalId: sol.servicio?.profesional_id,
      profesional: {
        id: sol.servicio?.profesional_id,
        usuario: {
          nombre: sol.servicio?.profesional?.usuario?.nombre || "Profesional",
          apellido: sol.servicio?.profesional?.usuario?.apellido || "",
          fotoPerfil: sol.servicio?.profesional?.usuario?.foto_perfil,
        },
      },
      descripcion: sol.descripcion || "",
      franjaHoraria: sol.franja_horaria || "A coordinar",
      pagoLiberado: sol.pagos.some(
        (p) => String(p.estado_pago).toUpperCase() === "LIBERADO"
      ),
      resena: sol.resena
        ? {
            id: sol.resena.id,
            calificacion: sol.resena.calificacion,
            comentario: sol.resena.comentario,
            fotosUrls: sol.resena.fotosUrls,
            respuestaProfesional: sol.resena.respuestaProfesional,
            fechaRespuesta: sol.resena.fechaRespuesta,
            createdAt: sol.resena.createdAt,
          }
        : null,
    }));

    return res.json({ data: solicitudesMapeadas });
  } catch (error) {
    console.error("Error al obtener solicitudes del cliente:", error);
    return res.status(500).json({ error: "Error al obtener el historial" });
  }
};

export const obtenerSolicitudesProfesional = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const usuarioId = req.user?.userId;

    const profesional = await prisma.profesional.findUnique({
      where: { id: usuarioId },
    });

    if (!profesional) {
      return res
        .status(404)
        .json({ error: "Perfil de profesional no encontrado" });
    }

    const serviciosDelPro = await prisma.servicioPublicado.findMany({
      where: { profesional_id: profesional.id },
      select: { id: true },
    });

    const servicioIds = serviciosDelPro.map((s: { id: string }) => s.id);

    const solicitudes = await prisma.solicitudTrabajo.findMany({
      where: { servicio_id: { in: servicioIds } },
      include: {
        cliente: {
          select: {
            nombre: true,
            apellido: true,
            telefono: true,
            foto_perfil: true,
          },
        },
        servicio: true,
      },
      orderBy: { actualizado_en: "desc" },
    });

    const solicitudesMapeadas = solicitudes.map((sol) => ({
      id: sol.id,
      _id: sol.id,
      estado: sol.estado_solicitud_trabajo,
      fechaTentativa: sol.fecha_solicitada,
      createdAt: sol.actualizado_en,
      cliente: {
        usuario: {
          nombre: sol.cliente?.nombre || "Cliente",
          apellido: sol.cliente?.apellido || "",
          telefono: sol.cliente?.telefono,
          fotoPerfil: sol.cliente?.foto_perfil,
        },
      },
      servicio: {
        titulo_servicio: sol.servicio?.titulo_servicio || "Servicio General",
      },
      descripcion: sol.descripcion || "Sin descripción",
      franjaHoraria: sol.franja_horaria || "A coordinar",
    }));

    return res.json({ data: solicitudesMapeadas });
  } catch (error) {
    console.error("Error al obtener solicitudes recibidas:", error);
    return res.status(500).json({ error: "Error al obtener las solicitudes" });
  }
};

export const responderSolicitud = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { accion } = req.body; 

    if (!["ACEPTADO", "RECHAZADO"].includes(accion)) {
      return res.status(400).json({ error: "Acción no válida" });
    }

    const solicitudActualizada = await prisma.solicitudTrabajo.update({
      where: { id },
      data: {
        estado_solicitud_trabajo: accion,
      },
      include: {
        servicio: {
          select: {
            titulo_servicio: true,
            profesional: {
              select: {
                usuario: { select: { nombre: true, apellido: true } },
              },
            },
          },
        },
      },
    });

    const nombrePro = `${solicitudActualizada.servicio?.profesional?.usuario?.nombre ?? "El profesional"} ${solicitudActualizada.servicio?.profesional?.usuario?.apellido ?? ""}`.trim();
    const tituloServicio = solicitudActualizada.servicio?.titulo_servicio || "tu solicitud";
    const esAceptada = accion === "ACEPTADO";

    notificacionService
      .sendPushNotification(
        solicitudActualizada.cliente_id,
        esAceptada ? "¡Solicitud aceptada!" : "Solicitud rechazada",
        esAceptada
          ? `${nombrePro} aceptó tu solicitud para "${tituloServicio}".`
          : `${nombrePro} no pudo tomar tu solicitud para "${tituloServicio}".`,
        {
          type: esAceptada ? "SOLICITUD_ACEPTADA" : "SOLICITUD_RECHAZADA",
          solicitudId: solicitudActualizada.id,
          ruta: esAceptada ? `/chat/${solicitudActualizada.id}` : "/mis-solicitudes",
          critica: esAceptada,
        },
      )
      .catch((err: any) =>
        console.error("[responderSolicitud] Error enviando push:", err?.message || err),
      );

    return res.json({
      message: `Solicitud actualizada con éxito`,
      data: solicitudActualizada,
    });
  } catch (error) {
    console.error("Error al responder la solicitud:", error);
    return res
      .status(500)
      .json({ error: "Error interno al procesar la respuesta" });
  }
};
