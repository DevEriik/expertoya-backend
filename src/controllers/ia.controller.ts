import { Request, Response } from "express";
import { GoogleGenAI } from "@google/genai";

let aiInstance: GoogleGenAI | null = null;
function getAIClient(): GoogleGenAI {
  if (!aiInstance) {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      throw new Error(
        "GEMINI_API_KEY no está configurada en las variables de entorno del servidor.",
      );
    }
    aiInstance = new GoogleGenAI({ apiKey });
  }
  return aiInstance;
}

const MODELOS: string[] = (
  process.env.GEMINI_MODELS ??
  process.env.GEMINI_MODEL ??
  "gemini-2.5-flash-lite,gemini-2.5-flash"
)
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

function conTimeout<T>(
  promesa: Promise<T>,
  ms: number,
  mensaje: string,
): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromesa = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err: any = new Error(mensaje);
      err.code = "ETIMEDOUT";
      reject(err);
    }, ms);
  });
  return Promise.race([promesa, timeoutPromesa]).finally(() =>
    clearTimeout(timer),
  );
}

async function generarConFallback(
  partsToSend: any[],
  temperature: number = 0.3,
  timeoutPorIntentoMs: number = 8000,
  maxIntentosPorModelo: number = 2,
) {
  let ultimoError: any = null;
  const ai = getAIClient();

  for (const model of MODELOS) {
    for (let intento = 1; intento <= maxIntentosPorModelo; intento++) {
      try {
        console.log(
          `Enviando consulta a Gemini (${model}), intento ${intento}...`,
        );
        return await conTimeout(
          ai.models.generateContent({
            model,
            contents: [{ role: "user", parts: partsToSend }],
            config: { responseMimeType: "application/json", temperature },
          }),
          timeoutPorIntentoMs,
          `Timeout de ${timeoutPorIntentoMs}ms en modelo ${model}`,
        );
      } catch (e: any) {
        ultimoError = e;
        const status = e?.status ?? e?.code;
        console.error(
          `Error Gemini (${model}) -> status: ${status} | ${e?.message}`,
        );

        if (status === 404 || status === 429 || status === "ETIMEDOUT") break;
        if (status === 503 || status === 500) {
          if (intento < maxIntentosPorModelo) await dormir(800);
          continue;
        }
        break;
      }
    }
  }
  throw ultimoError;
}

const construirEnlace = (oficio: string) =>
  `/busqueda?oficio=${encodeURIComponent(oficio)}`;

function analizarProblemaLocal(descripcion: string): {
  resumen: string;
  oficios: string[];
  urgente: boolean;
  advertencia: string;
} {
  const norm = descripcion
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const reglas: { oficio: string; keywords: RegExp }[] = [
    {
      oficio: "Gasista",
      keywords: /\b(gas|estufa|calefactor|termotanque|calefon|hornalla|piloto|caldera)\b/,
    },
    {
      oficio: "Plomero",
      keywords: /\b(agua|cano|canos|canilla|grifo|filtracion|perdida|inodoro|bano|cloaca|desague|tanque|ducha|pileta|destapacion)\b/,
    },
    {
      oficio: "Electricista",
      keywords: /\b(luz|cable|cables|enchufe|toma|cortocircuito|termica|disyuntor|tablero|chispa|chispas|corriente|lampara|foco|electrico|electrica)\b/,
    },
    {
      oficio: "Refrigeración",
      keywords: /\b(aire|acondicionado|split|heladera|freezer|frio|compresor)\b/,
    },
    {
      oficio: "Cerrajero",
      keywords: /\b(llave|llaves|cerradura|traba|trabada|candado|picaporte)\b/,
    },
    {
      oficio: "Pintor",
      keywords: /\b(pintura|pintar|latex|barniz|empapelar|descascarado)\b/,
    },
    {
      oficio: "Albañil",
      keywords: /\b(pared|revoque|piso|ceramico|azulejo|techo|grieta|humedad|ladrillo|cemento|losa|filtraciones)\b/,
    },
    {
      oficio: "Carpintero",
      keywords: /\b(madera|mueble|placard|bisagra|cajon|puerta|ventana|ropero)\b/,
    },
  ];

  const matched = reglas
    .filter((r) => r.keywords.test(norm))
    .map((r) => r.oficio)
    .slice(0, 3);

  const oficios = matched.length > 0 ? matched : ["Albañil", "Plomero", "Electricista"];
  const urgente =
    /\b(olor a gas|chispa|chispas|cortocircuito|cable expuesto|cables expuestos|inundacion|fuego|humo)\b/.test(
      norm,
    );

  return {
    resumen:
      matched.length > 0
        ? `Según tu descripción, te recomendamos consultar con: ${oficios.join(", ")}.`
        : "No detectamos un rubro específico en el texto, pero estos especialistas pueden ayudarte.",
    oficios,
    urgente,
    advertencia: urgente
      ? "Posible situación de riesgo: cortá el suministro eléctrico o la llave de gas si corresponde antes de manipular la zona."
      : "",
  };
}

export const analizarProblemaVisual = async (req: Request, res: Response) => {
  const imagen = req.file;
  const descripcion: string = (req.body?.descripcion ?? req.body?.texto ?? "")
    .toString()
    .trim();

  try {
    if (!imagen && !descripcion) {
      return res
        .status(400)
        .json({ error: "Por favor, adjunta una foto o describe el problema." });
    }

    const apiKey = (
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      ""
    ).trim();

    if (!apiKey) {
      if (!descripcion) {
        return res.status(400).json({
          error:
            "El análisis automático de imágenes no está disponible en este momento. Describí el problema por escrito para ayudarte al instante.",
        });
      }
      const local = analizarProblemaLocal(descripcion);
      return res.status(200).json({
        oficios_sugeridos: local.oficios,
        oficios: local.oficios.map((nombre) => ({
          nombre,
          enlace: construirEnlace(nombre),
        })),
        resumen: local.resumen,
        urgente: local.urgente,
        advertencia: local.advertencia || null,
        motor: "contingencia",
      });
    }

    const contextoUsuario = descripcion
      ? `El usuario describe el problema así: "${descripcion}".\n`
      : "";

    const prompt = `Actúa como un experto en oficios y reparaciones domésticas de Argentina.
${contextoUsuario}
Analiza la situación (imagen, texto o ambos) y determina qué profesionales podrían resolverla.

Reglas estrictas:
1. Si hay una imagen y está borrosa, movida, demasiado oscura o tapada, y el texto no alcanza para entender el problema, devuelve EXACTAMENTE: {"error": "imagen_borrosa"}
2. Si no es un problema doméstico o no hay información útil, devuelve EXACTAMENTE: {"error": "imagen_invalida"}
3. En cualquier otro caso devuelve un JSON con esta forma:
{"resumen": "descripción breve del problema en una frase", "oficios": ["Plomero", "Albañil"], "urgente": false, "advertencia": ""}
- "oficios": entre 1 y 3 oficios, del más al menos probable. Usa nombres simples como Plomero, Electricista, Gasista, Albañil, Pintor, Carpintero, Cerrajero, Techista, Herrero, Técnico en aire acondicionado, Jardinero.
- "urgente": true solo si hay riesgo (olor a gas, chispas, cables expuestos, filtración grave). En ese caso "advertencia" explica brevemente qué hacer de inmediato.
Devuelve SOLO JSON válido, sin texto extra.`;

    const partsToSend: any[] = [];

    if (imagen) {
      partsToSend.push({
        inlineData: {
          mimeType: imagen.mimetype,
          data: imagen.buffer.toString("base64"),
        },
      });
    }
    partsToSend.push({ text: prompt });

    const response = await generarConFallback(partsToSend, 0.3, 4500, 1);

    let parsedResponse: any;
    try {
      const rawText = (response.text || "").trim();
      const cleaned = rawText
        .replace(/^```json/i, "")
        .replace(/^```/, "")
        .replace(/```$/, "")
        .trim();
      parsedResponse = JSON.parse(cleaned || "{}");
    } catch {
      if (descripcion) {
        const local = analizarProblemaLocal(descripcion);
        return res.status(200).json({
          oficios_sugeridos: local.oficios,
          oficios: local.oficios.map((nombre) => ({
            nombre,
            enlace: construirEnlace(nombre),
          })),
          resumen: local.resumen,
          urgente: local.urgente,
          advertencia: local.advertencia || null,
          motor: "contingencia",
        });
      }
      return res
        .status(502)
        .json({ error: "La IA devolvió una respuesta inválida." });
    }

    if (parsedResponse.error === "imagen_borrosa") {
      return res.status(400).json({
        codigo: "imagen_borrosa",
        error:
          "La foto salió borrosa u oscura. Probá de nuevo con más luz, más cerca del problema y sin mover el celular.",
      });
    }
    if (parsedResponse.error) {
      return res.status(400).json({
        codigo: "imagen_invalida",
        error:
          "No pudimos identificar un problema doméstico en la foto. Probá con otra imagen o describí qué está pasando.",
      });
    }

    const oficios: string[] = Array.from(
      new Set(
        (Array.isArray(parsedResponse.oficios) ? parsedResponse.oficios : [])
          .map((o: unknown) => String(o).trim())
          .filter(Boolean),
      ),
    ).slice(0, 3) as string[];

    if (oficios.length === 0) {
      return res.status(400).json({
        codigo: "imagen_invalida",
        error:
          "No pudimos identificar qué oficio necesitás. Probá con otra foto o describí el problema.",
      });
    }

    return res.status(200).json({
      oficios_sugeridos: oficios,
      oficios: oficios.map((nombre) => ({
        nombre,
        enlace: construirEnlace(nombre),
      })),
      resumen: parsedResponse.resumen ?? null,
      urgente: !!parsedResponse.urgente,
      advertencia: parsedResponse.advertencia || null,
    });
  } catch (error: any) {
    console.error(
      "Error Gemini -> status:",
      error?.status,
      "| mensaje:",
      error?.message,
    );

    if (descripcion) {
      const local = analizarProblemaLocal(descripcion);
      return res.status(200).json({
        oficios_sugeridos: local.oficios,
        oficios: local.oficios.map((nombre) => ({
          nombre,
          enlace: construirEnlace(nombre),
        })),
        resumen: local.resumen,
        urgente: local.urgente,
        advertencia: local.advertencia || null,
        motor: "contingencia",
      });
    }

    if (error?.status === 429) {
      return res.status(429).json({
        error:
          "La IA está recibiendo muchas consultas en este momento. Probá de nuevo en un minuto.",
      });
    }
    if (error?.status === 503) {
      return res.status(503).json({
        error: "La IA está saturada. Probá de nuevo en unos minutos.",
      });
    }
    if (error?.status === 404 || error?.message?.includes("not found")) {
      return res.status(502).json({
        error: "Servicio de IA temporalmente no disponible (Error 404).",
      });
    }

    return res
      .status(500)
      .json({ error: "Error interno analizando la imagen." });
  } finally {
    if (imagen) (imagen as any).buffer = null;
  }
};

/**
 * Lista de términos ofensivos, discriminatorios o inapropiados para filtro previo.
 */
const PALABRAS_OFENSIVAS = [
  "mierda",
  "pelotudo",
  "pelotuda",
  "boludo de mierda",
  "hijo de puta",
  "hija de puta",
  "puto",
  "puta",
  "concha de tu madre",
  "conchudo",
  "conchuda",
  "forro",
  "forra",
  "tarado",
  "tarada",
  "imbecil",
  "estafador",
  "estafadora",
  "estafa",
  "robo",
  "droga",
  "cocaina",
  "marihuana",
  "armas",
  "sicario",
  "matar",
  "asesinar",
  "violacion",
  "nazi",
  "racista",
  "discriminacion",
  "odio",
];

function contieneTerminosInapropiados(texto: string): boolean {
  const normalizado = texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  return PALABRAS_OFENSIVAS.some((palabra) => {
    const palabraNorm = palabra
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    return normalizado.includes(palabraNorm);
  });
}

/**
 * Motor de redacción comercial dinámico de contingencia.
 * Genera textos comerciales persuasivos y variados cuando la API de Gemini no cuenta con clave configurada o está temporalmente saturada.
 */
function generarDescripcionComercialLocal(
  titulo: string,
  categoria: string,
  descripcionActual: string = "",
): string {
  const opciones = [
    `¿Buscás una solución definitiva y garantizada para ${titulo}? Como profesionales especializados en ${categoria}, cuidamos cada detalle para ofrecerte un trabajo prolijo, puntual y con materiales de primera línea. Contactanos hoy mismo para coordinar una visita y resolverlo sin demoras.`,
    `Servicio profesional y calificado de ${titulo}:\n• Diagnóstico honesto y evaluación detallada.\n• Materiales de alta resistencia y herramientas de precisión.\n• Cumplimiento estricto de normas de seguridad en ${categoria}.\n¡Escribinos y coordinamos el horario que te quede más cómodo!`,
    `Especialistas en ${categoria}: llevamos a cabo trabajos de ${titulo} con amplia trayectoria en el rubro. Nos enfocamos en diagnósticos certeros que van a la raíz del problema, asegurando terminaciones impecables y resultados que perduran en el tiempo. Atención personalizada y garantía de satisfacción.`,
    `Tu tranquilidad y la de tu hogar son nuestra prioridad. Brindamos servicio integral de ${titulo} con máxima prolijidad, orden y respeto por tus espacios. Brindamos asesoramiento claro de principio a fin para que tomes la mejor decisión sin sobrecostos. Consultanos sin compromiso.`,
    `¿Necesitás resolver ${titulo} de forma ágil, segura y con mano de obra experta? Brindamos cobertura rápida en trabajos de ${categoria}, garantizando puntualidad y ejecución impecable bajo los más exigentes estándares técnicos. ¡Escribinos para agendar tu servicio a la brevedad!`,
    `Garantizá el óptimo funcionamiento de tus instalaciones con nuestro servicio de ${titulo}. Nos caracterizamos por la dedicación en cada terminación y el uso exclusivo de insumos homologados en ${categoria}. Trabajo 100% garantizado por escrito y presupuesto accesible.`,
    `Evitá dolores de cabeza futuros: realizamos ${titulo} con evaluación técnica exhaustiva. Detectamos y resolvemos cada detalle con herramientas profesionales para asegurar una intervención segura, eficiente y duradera en ${categoria}. ¡Escribinos para coordinar tu consulta hoy mismo!`,
  ];

  const opcionesDisponibles = opciones.filter(
    (opc) =>
      opc.trim().toLowerCase() !== descripcionActual.trim().toLowerCase(),
  );
  const listaFinal =
    opcionesDisponibles.length > 0 ? opcionesDisponibles : opciones;

  return listaFinal[Math.floor(Math.random() * listaFinal.length)];
}

/**
 * POST /api/ia/generate-description
 * Endpoint para generar propuestas de redacción comercial persuasivas para servicios de ExpertoYa.
 */
export const generateDescription = async (req: Request, res: Response) => {
  let tituloLimpio = "";
  let categoriaLimpia = "";
  let descripcionActualLimpia = "";

  try {
    const { titulo, categoria, descripcion_actual } = req.body || {};

    if (!titulo || typeof titulo !== "string" || !titulo.trim()) {
      return res.status(400).json({
        error:
          "El título del servicio es requerido para redactar la descripción.",
      });
    }

    if (!categoria || typeof categoria !== "string" || !categoria.trim()) {
      return res.status(400).json({
        error:
          "La categoría del servicio es requerida para contextualizar la propuesta.",
      });
    }

    tituloLimpio = titulo.trim();
    categoriaLimpia = categoria.trim();
    descripcionActualLimpia =
      typeof descripcion_actual === "string" ? descripcion_actual.trim() : "";

    const textoCompleto = `${tituloLimpio} ${categoriaLimpia}`;
    if (contieneTerminosInapropiados(textoCompleto)) {
      return res.status(400).json({
        error:
          "El contenido ingresado contiene términos ofensivos, inapropiados o discriminatorios no permitidos.",
      });
    }

    const apiKey = (
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      ""
    ).trim();

    if (!apiKey) {
      console.warn(
        "Aviso: GEMINI_API_KEY no detectada en .env. Utilizando generador comercial dinámico de respaldo.",
      );
      const fallbackLocal = generarDescripcionComercialLocal(
        tituloLimpio,
        categoriaLimpia,
        descripcionActualLimpia,
      );
      return res.status(200).json({
        descripcion: fallbackLocal,
        motor: "contingencia",
      });
    }

    const contextoVariacion = descripcionActualLimpia
      ? `\nREGLA DE VARIACIÓN OBLIGATORIA: El usuario ya tiene este texto en pantalla: "${descripcionActualLimpia}". Genera una propuesta RADICALMENTE DIFERENTE en gancho, estructura y palabras de apertura para que tenga una alternativa fresca.\n`
      : "";

    const prompt = `Actúa como un redactor publicitario senior y especialista en marketing digital para "ExpertoYa", la plataforma líder de oficios y servicios técnicos en Argentina.

Tu objetivo es crear una propuesta de descripción comercial, persuasiva y convincente para el siguiente servicio publicado por un profesional:
- Título del servicio: "${tituloLimpio}"
- Categoría / Oficio: "${categoriaLimpia}"${contextoVariacion}

REGLAS ESTRICTAS DE REDACCIÓN Y SEGURIDAD:
1. ENFOQUE COMERCIAL Y PERSUASIVO:
  - Redacta un texto vendedor, claro y profesional que genere máxima confianza e invite al cliente a contratar de inmediato.
  - Enfatiza experiencia, puntualidad, diagnóstico riguroso, uso de herramientas profesionales y garantía de trabajo bien hecho.
  - REGLA ESTRICTA: NO incluyas montos numéricos, tarifas ni precios en el texto de la descripción. El precio ya se visualiza por separado en la interfaz.
2. ALEATORIO Y NO ESTÁTICO (DIVERSIDAD CREATIVA):
  - Cada redacción debe ser única y original. Varía la estructura y los ganchos comerciales. Evita plantillas repetitivas o acartonadas.
3. CALIDAD LINGÜÍSTICA:
  - Español natural (estilo rioplatense/latinoamericano profesional). Absolutamente libre de faltas ortográficas o problemas de concordancia.
  - Longitud ideal: 2 a 3 oraciones contundentes o 1 párrafo de entre 50 y 85 palabras.
4. FILTRO ESTRICTO DE SEGURIDAD (TOLERANCIA CERO):
  - Prohibido de manera explícita e intransigente incluir lenguaje vulgar, soez, ofensivo, difamatorio, violento o discriminatorio por motivos de raza, género, religión o nacionalidad.
  - Si los datos provistos denotan contenido inapropiado o ilícito, responde ÚNICAMENTE: {"error": "contenido_inapropiado"}
5. FORMATO DE SALIDA ESTRICTO:
  - Responde EXCLUSIVAMENTE con un JSON válido con la siguiente clave:
   {"descripcion": "texto de la propuesta comercial aquí"}
   No agregues explicaciones adicionales, ni introducciones ni código Markdown fuera del JSON.`;

    const partsToSend = [{ text: prompt }];

    const response = await generarConFallback(partsToSend, 0.75, 2500, 1);

    let parsedResponse: any;
    try {
      const rawText = (response.text || "").trim();
      const cleaned = rawText
        .replace(/^```json/i, "")
        .replace(/^```/, "")
        .replace(/```$/, "")
        .trim();
      parsedResponse = JSON.parse(cleaned);
    } catch (parseError) {
      console.warn(
        "No se pudo parsear como JSON directo, usando texto limpio:",
        parseError,
      );
      if (response.text && response.text.trim().length > 10) {
        const fallbackText = response.text
          .replace(/[{}"\\]/g, "")
          .replace(/^descripcion:\s*/i, "")
          .trim();
        return res.status(200).json({ descripcion: fallbackText });
      }
      return res.status(500).json({
        error: "No fue posible estructurar la respuesta del asistente de IA.",
      });
    }

    if (parsedResponse.error === "contenido_inapropiado") {
      return res.status(400).json({
        error:
          "El servicio no cumple con las normas de seguridad de contenido de ExpertoYa.",
      });
    }

    const descripcionFinal =
      parsedResponse.descripcion ||
      parsedResponse.description ||
      parsedResponse.texto;

    if (
      !descripcionFinal ||
      typeof descripcionFinal !== "string" ||
      !descripcionFinal.trim()
    ) {
      return res.status(500).json({
        error:
          "La IA no pudo generar una descripción adecuada en este intento.",
      });
    }

    return res.status(200).json({
      descripcion: descripcionFinal.trim(),
    });
  } catch (error: any) {
    console.error(
      "Error en generateDescription ->",
      error?.status || error?.code,
      error?.message || error,
    );

    if (tituloLimpio && categoriaLimpia) {
      console.warn(
        "Recurriendo al generador de contingencia tras fallo en API de Gemini.",
      );
      const fallbackLocal = generarDescripcionComercialLocal(
        tituloLimpio,
        categoriaLimpia,
        descripcionActualLimpia,
      );
      return res.status(200).json({
        descripcion: fallbackLocal,
        aviso:
          "Propuesta generada mediante motor de respaldo por saturación de servicio externo.",
      });
    }

    if (error?.status === 429) {
      return res.status(429).json({
        error:
          "El asistente de IA se encuentra momentáneamente saturado. Por favor intenta en un instante.",
      });
    }

    return res.status(500).json({
      error:
        "Error interno en el servicio de IA al generar la propuesta comercial.",
    });
  }
};

function generarBiografiaComercialLocal(
  oficiosLista: string[],
  aniosExp: number | null,
  bioActual: string = "",
  nombreCompleto: string = "",
  evitar: string[] = []
): string {
  const oficiosTexto =
    oficiosLista.length > 1
      ? `${oficiosLista.slice(0, -1).join(", ")} y ${oficiosLista[oficiosLista.length - 1]}`
      : oficiosLista[0] || "oficios generales";

  const expTexto =
    aniosExp !== null && aniosExp > 0
      ? ` con ${aniosExp} ${aniosExp === 1 ? "año" : "años"} de experiencia`
      : " con sólida trayectoria";

  const expFrase =
    aniosExp !== null && aniosExp > 0
      ? `${aniosExp} ${aniosExp === 1 ? "año" : "años"} de experiencia`
      : "sólida trayectoria";

  const saludoNombre = nombreCompleto ? `Soy ${nombreCompleto}, especialista` : "Especialista";
  const prefijoNombre = nombreCompleto ? `${nombreCompleto} — ` : "";

  const opciones = [
    `${saludoNombre} en ${oficiosTexto}${expTexto}. Trabajo con prolijidad, puntualidad y materiales de primera calidad para brindarte soluciones seguras y duraderas. ¡Consultame sin compromiso!`,
    `${prefijoNombre}Profesional en ${oficiosTexto}${expTexto} en el rubro. Diagnósticos claros, terminaciones impecables y atención personalizada para resolver tus necesidades en tiempo y forma.`,
    `¿Buscás un servicio confiable en ${oficiosTexto}? ${nombreCompleto ? `Soy ${nombreCompleto} y cuento` : "Cuento"}${expTexto} ofreciendo trabajos garantizados, asesoramiento honesto y máxima dedicación en cada detalle.`,
    `${prefijoNombre}Experto en ${oficiosTexto} (${expFrase}). Me destaco por la responsabilidad, el orden en cada espacio y resultados duraderos bajo las mejores prácticas técnicas. ¡Coordinemos tu visita!`,
    `Más de ${expFrase} realizando trabajos de ${oficiosTexto}${nombreCompleto ? ` junto a ${nombreCompleto}` : ""}. Presupuestos transparentes, cumplimiento en los plazos y garantía real en cada proyecto.`,
  ];

  const bloqueados = new Set(
    [bioActual, ...evitar]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const disponibles = opciones.filter(
    (o) => !bloqueados.has(o.slice(0, 300).trim().toLowerCase())
  );
  const pool = disponibles.length > 0 ? disponibles : opciones;
  const elegida = pool[Math.floor(Math.random() * pool.length)];
  return elegida.slice(0, 300);
}

/**
 * POST /api/ia/generate-bio
 * Genera una biografía profesional y vendedora ("Sobre mí") usando nombre, apellido, oficios y años de experiencia.
 */
export const generateBio = async (req: Request, res: Response) => {
  let oficiosLimpios: string[] = [];
  let aniosExpNum: number | null = null;
  let bioActualLimpia = "";
  let nombreCompleto = "";
  let evitarLista: string[] = [];

  try {
    const {
      oficios,
      experiencia,
      anios_experiencia,
      bio_actual,
      nombre,
      apellido,
      evitar,
    } = req.body || {};

    if (Array.isArray(oficios)) {
      oficiosLimpios = oficios
        .map((o) => String(o).trim())
        .filter(Boolean);
    } else if (typeof oficios === "string" && oficios.trim()) {
      oficiosLimpios = oficios
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean);
    }

    if (oficiosLimpios.length === 0) {
      return res.status(400).json({
        error: "Seleccioná al menos un oficio para redactar tu biografía con IA.",
      });
    }

    const rawExp = experiencia !== undefined ? experiencia : anios_experiencia;
    if (rawExp !== undefined && rawExp !== null && String(rawExp).trim() !== "") {
      const parsed = parseInt(String(rawExp).trim(), 10);
      if (!isNaN(parsed) && parsed >= 0) {
        aniosExpNum = parsed;
      }
    }

    bioActualLimpia =
      typeof bio_actual === "string" ? bio_actual.trim() : "";
    const nombreLimpio = typeof nombre === "string" ? nombre.trim() : "";
    const apellidoLimpio = typeof apellido === "string" ? apellido.trim() : "";
    nombreCompleto = [nombreLimpio, apellidoLimpio].filter(Boolean).join(" ");

    if (Array.isArray(evitar)) {
      evitarLista = evitar
        .map((item) => String(item).trim())
        .filter(Boolean)
        .slice(-5);
    }

    const textoValidar = `${oficiosLimpios.join(" ")} ${nombreCompleto}`;
    if (contieneTerminosInapropiados(textoValidar)) {
      return res.status(400).json({
        error:
          "Los datos ingresados contienen términos inapropiados no permitidos.",
      });
    }

    const apiKey = (
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      ""
    ).trim();

    if (!apiKey) {
      const fallbackLocal = generarBiografiaComercialLocal(
        oficiosLimpios,
        aniosExpNum,
        bioActualLimpia,
        nombreCompleto,
        evitarLista
      );
      return res.status(200).json({
        biografia: fallbackLocal,
        motor: "contingencia",
      });
    }

    const expContexto =
      aniosExpNum !== null
        ? aniosExpNum === 0
          ? "Recién comienza su trayectoria profesional pero con gran formación y compromiso"
          : `${aniosExpNum} ${aniosExpNum === 1 ? "año" : "años"} de experiencia comprobable`
        : "Experiencia no especificada (enfocate en profesionalismo y calidad)";

    const textosAEvitar = [bioActualLimpia, ...evitarLista].filter(Boolean);
    const variacionContexto =
      textosAEvitar.length > 0
        ? `\nREGLA DE VARIACIÓN OBLIGATORIA: El profesional ya vio o tiene estas versiones: ${textosAEvitar
            .map((t, i) => `(${i + 1}) "${t}"`)
            .join(" | ")}. Redactá una alternativa RADICALMENTE DIFERENTE en gancho, tono y palabras de apertura.`
        : "";

    const prompt = `Actúa como un redactor comercial experto para "ExpertoYa", plataforma de oficios y servicios técnicos en Argentina.

Redactá una biografía ("Sobre mí") en primera persona, profesional, cercana y vendedora para el perfil público de este profesional:
- Oficios / Especialidades: ${oficiosLimpios.join(", ")}
- Años de experiencia: ${expContexto}${nombreCompleto ? `\n- Nombre y apellido: ${nombreCompleto} (incluilo de forma natural para generar cercanía y confianza)` : ""}${variacionContexto}

REGLAS ESTRICTAS:
1. LONGITUD MÁXIMA OBLIGATORIA: Máximo 280 caracteres (con espacios incluidos). Debe entrar en un campo de 300 caracteres sin cortarse.
2. ENFOQUE VENDEDOR: Transmití confianza, puntualidad, prolijidad, garantía de trabajo bien hecho e invitá a consultar o contratar.
3. NO incluyas precios, tarifas ni datos de contacto (teléfonos, emails, redes).
4. Español natural (estilo rioplatense/argentino profesional), sin faltas ortográficas.
5. Si los datos contienen contenido ofensivo o ilícito, respondé ÚNICAMENTE: {"error": "contenido_inapropiado"}
6. Respondé EXCLUSIVAMENTE con un JSON válido:
{"biografia": "texto de la biografía aquí"}`;

    const response = await generarConFallback([{ text: prompt }], 0.85, 2500, 1);

    let parsedResponse: any;
    try {
      const rawText = (response.text || "").trim();
      const cleaned = rawText
        .replace(/^```json/i, "")
        .replace(/^```/, "")
        .replace(/```$/, "")
        .trim();
      parsedResponse = JSON.parse(cleaned);
    } catch {
      if (response.text && response.text.trim().length > 10) {
        const fallbackText = response.text
          .replace(/[{}"\\]/g, "")
          .replace(/^biografia:\s*/i, "")
          .trim()
          .slice(0, 300);
        return res.status(200).json({ biografia: fallbackText });
      }
      const fallbackLocal = generarBiografiaComercialLocal(
        oficiosLimpios,
        aniosExpNum,
        bioActualLimpia,
        nombreCompleto,
        evitarLista
      );
      return res.status(200).json({ biografia: fallbackLocal, motor: "contingencia" });
    }

    if (parsedResponse.error === "contenido_inapropiado") {
      return res.status(400).json({
        error: "Los datos no cumplen con las normas de seguridad de ExpertoYa.",
      });
    }

    const bioFinal =
      parsedResponse.biografia ||
      parsedResponse.descripcion ||
      parsedResponse.texto;

    if (!bioFinal || typeof bioFinal !== "string" || !bioFinal.trim()) {
      const fallbackLocal = generarBiografiaComercialLocal(
        oficiosLimpios,
        aniosExpNum,
        bioActualLimpia,
        nombreCompleto,
        evitarLista
      );
      return res.status(200).json({ biografia: fallbackLocal, motor: "contingencia" });
    }

    return res.status(200).json({
      biografia: bioFinal.trim().slice(0, 300),
    });
  } catch (error: any) {
    console.error("Error en generateBio ->", error?.status || error?.code, error?.message || error);

    if (oficiosLimpios.length > 0) {
      const fallbackLocal = generarBiografiaComercialLocal(
        oficiosLimpios,
        aniosExpNum,
        bioActualLimpia,
        nombreCompleto,
        evitarLista
      );
      return res.status(200).json({
        biografia: fallbackLocal,
        motor: "contingencia",
      });
    }

    return res.status(500).json({
      error: "Error interno al generar la biografía con IA.",
    });
  }
};
