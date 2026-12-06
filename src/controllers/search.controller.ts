import { Request, Response } from "express";
import { prisma } from "../config/prisma";
import { haversineKm, estaDentroDeCobertura } from "../utils/geo";

export const buscarProfesionales = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const { nombre, lat, lng, direccion, profesion, precioMin, precioMax, sort } =
    req.query as Record<string, string>;

  const latNum = lat ? Number(lat) : null;
  const lngNum = lng ? Number(lng) : null;
  const tieneCoords =
    latNum !== null && lngNum !== null && !isNaN(latNum) && !isNaN(lngNum);

  if (tieneCoords && !estaDentroDeCobertura(latNum!, lngNum!)) {
    res.status(200).json({
      fueraDeCobertura: true,
      mensaje:
        "Estás fuera de la zona de cobertura (Neuquén, Plottier, Cipolletti).",
      data: [],
    });
    return;
  }

  const where: any = {
    estado_validado: true,
    estado_auditoria: "APROBADO",
    disponible: true,
  };

  if (nombre && nombre.trim()) {
    const term = nombre.trim();
    const tokens = term.split(/\s+/).filter(Boolean);
    const orConditions: any[] = [
      { usuario: { nombre: { contains: term, mode: "insensitive" } } },
      { usuario: { apellido: { contains: term, mode: "insensitive" } } },
      { descripcion_perfil: { contains: term, mode: "insensitive" } },
      {
        oficios: {
          some: { nombre_oficio: { contains: term, mode: "insensitive" } },
        },
      },
    ];
    if (tokens.length > 1) {
      orConditions.push({
        AND: tokens.map((token) => ({
          OR: [
            { usuario: { nombre: { contains: token, mode: "insensitive" } } },
            { usuario: { apellido: { contains: token, mode: "insensitive" } } },
          ],
        })),
      });
    }
    where.OR = orConditions;
  }
  if (direccion && !tieneCoords) {
    const rawDireccion = direccion.trim();
    const normalized = rawDireccion
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    const knownCities: { pattern: RegExp; variants: string[] }[] = [
      { pattern: /neuquen/, variants: ["Neuquén", "Neuquen"] },
      { pattern: /plottier/, variants: ["Plottier"] },
      { pattern: /cipolletti/, variants: ["Cipolletti"] },
      { pattern: /centenario/, variants: ["Centenario"] },
      { pattern: /senillosa/, variants: ["Senillosa"] },
      { pattern: /\ballen\b/, variants: ["Allen"] },
      { pattern: /roca/, variants: ["General Roca", "Roca"] },
      { pattern: /fernandez oro/, variants: ["Fernández Oro", "Fernandez Oro"] },
      { pattern: /cinco saltos/, variants: ["Cinco Saltos"] },
    ];

    const matchedVariants = knownCities
      .filter((c) => c.pattern.test(normalized))
      .flatMap((c) => c.variants);

    const searchTokens =
      matchedVariants.length > 0
        ? matchedVariants
        : [
            rawDireccion,
            ...rawDireccion
              .split(",")
              .map((part) => part.trim())
              .filter((part) => part.length >= 3),
          ];

    const uniqueTokens = Array.from(new Set(searchTokens));
    where.AND = [
      ...(where.AND || []),
      {
        OR: uniqueTokens.map((token) => ({
          ubicacion_geografica: { contains: token, mode: "insensitive" },
        })),
      },
    ];
  }
  if (profesion) {
    const idNum = Number(profesion);
    where.oficios =
      profesion.trim() !== "" && !isNaN(idNum)
        ? { some: { id: idNum } }
        : {
            some: {
              nombre_oficio: { contains: profesion, mode: "insensitive" },
            },
          };
  }
  if (precioMin || precioMax) {
    where.servicios_publicados = {
      some: {
        servicio_activo: true,
        costo_estimado: {
          ...(precioMin ? { gte: Number(precioMin) } : {}),
          ...(precioMax ? { lte: Number(precioMax) } : {}),
        },
      },
    };
  }

  const profesionales = await prisma.profesional.findMany({
    where,
    include: {
      usuario: {
        select: { id: true, nombre: true, apellido: true, foto_perfil: true },
      },
      oficios: true,
      disponibilidades: {
        orderBy: { dia_semana: "asc" },
      },
      servicios_publicados: {
        where: { servicio_activo: true },
        select: { costo_estimado: true },
      },
    },
  });

  let items = profesionales.map((p: any) => {
    const costos = (p.servicios_publicados ?? []).map((s: any) =>
      parseFloat(String(s.costo_estimado)),
    );
    const tarifaBase = costos.length ? Math.min(...costos) : null;
    const distanciaKm =
      tieneCoords && p.latitud != null && p.longitud != null
        ? haversineKm(latNum!, lngNum!, p.latitud, p.longitud)
        : null;
    return {
      _id: p.id,
      usuario: {
        _id: p.usuario.id,
        nombre: p.usuario.nombre,
        apellido: p.usuario.apellido,
        fotoPerfil: p.usuario.foto_perfil,
        calificacionPromedio: (p as any).calificacionPromedio ?? (p as any).calificacion_promedio ?? 0,
        ubicacion: { direccion: p.ubicacion_geografica },
      },
      profesiones: (p.oficios ?? []).map((o: any) => ({
        _id: o.id,
        nombre: o.nombre_oficio,
      })),
      descripcion: p.descripcion_perfil,
      descripcion_perfil: p.descripcion_perfil,
      experiencia: p.experiencia,
      aniosExperiencia: p.experiencia,
      horarios: (p.disponibilidades ?? []).map((d: any) => ({
        id: d.id,
        dia_semana: d.dia_semana,
        hora_inicio: d.hora_inicio.toISOString().substring(11, 16),
        hora_fin: d.hora_fin.toISOString().substring(11, 16),
      })),
      tarifaBase,
      distanciaKm:
        distanciaKm !== null ? Number(distanciaKm.toFixed(2)) : undefined,
      latitud: p.latitud ?? undefined,
      longitud: p.longitud ?? undefined,
    };
  });

  items = items.filter((item: any) => {
    const orig = profesionales.find((x: any) => x.id === item._id) as any;
    if (orig.latitud == null || orig.longitud == null) return !tieneCoords;
    return estaDentroDeCobertura(orig.latitud, orig.longitud);
  });

  if (sort === "precio_asc") {
    items.sort(
      (a: any, b: any) =>
        (a.tarifaBase ?? Infinity) - (b.tarifaBase ?? Infinity),
    );
  } else {
    items.sort(
      (a: any, b: any) =>
        (a.distanciaKm ?? Infinity) - (b.distanciaKm ?? Infinity),
    );
  }

  res.status(200).json({ data: items, fueraDeCobertura: false });
};

export const listarProfesiones = async (
  _req: Request,
  res: Response,
): Promise<void> => {
  const oficios = await prisma.oficio.findMany({ orderBy: { id: "asc" } });
  res.status(200).json({
    data: oficios.map((o) => ({
      _id: o.id,
      nombre: o.nombre_oficio,
      descripcion: o.descripcion_oficio,
    })),
  });
};
