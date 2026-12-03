import { Router } from "express";
import multer from "multer";
import {
  getProfile,
  updateProfile,
  submitOnboarding,
  getOficios,
  getPublicProfessionals,
  getPublicProfessionalById,
  getAvailability,
  updateAvailability,
  getMyServices,
  getPublicServicesByProfessionalId,
  createService,
  updateService,
  deleteService,
} from "../controllers/professional.controller";
import { verifyToken } from "../middlewares/auth.middleware";
import { buscarProfesionales } from "../controllers/search.controller";
import { obtenerResenasProfesional } from "../controllers/review.controller";

const router = Router();

router.get("/oficios", getOficios);
router.get("/public", getPublicProfessionals);
router.get("/buscar", buscarProfesionales);
router.get("/public/:id/services", getPublicServicesByProfessionalId);
router.get("/public/:id/reviews", obtenerResenasProfesional);
router.get("/public/:id", getPublicProfessionalById);
router.get("/:id/reviews", obtenerResenasProfesional);

const storage = multer.memoryStorage();

const fileFilter = (
  req: any,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback,
) => {
  const imageMimes = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
  const docMimes = ["application/pdf"];

  const isImageExt = /\.(jpe?g|png|webp)$/i.test(file.originalname);
  const isDocExt = /\.(pdf)$/i.test(file.originalname);

  const isImage =
    imageMimes.includes(file.mimetype.toLowerCase()) || isImageExt;
  const isDoc = docMimes.includes(file.mimetype.toLowerCase()) || isDocExt;

  const imageOnlyFields = ["dni_frente", "dni_dorso", "selfie_biometrica"];

  if (imageOnlyFields.includes(file.fieldname)) {
    if (isImage) {
      cb(null, true);
    } else {
      console.log(
        `[Multer Rechazó] Campo: ${file.fieldname} | MimeType que llegó: "${file.mimetype}" | Nombre: "${file.originalname}"`,
      );
      cb(
        new Error(
          `Formato inválido: El campo ${file.fieldname} solo admite imágenes (JPG, PNG).`,
        ),
      );
    }
  } else {
    if (isDoc || isImage) {
      cb(null, true);
    } else {
      console.log(
        `[Multer Rechazó] Campo: ${file.fieldname} | MimeType que llegó: "${file.mimetype}" | Nombre: "${file.originalname}"`,
      );
      cb(
        new Error(
          `Formato inválido: El campo ${file.fieldname} solo admite documentos PDF o imágenes (JPG, PNG).`,
        ),
      );
    }
  }
};

const upload = multer({
  storage: storage,
  fileFilter: fileFilter,
  limits: {
    fileSize: 8 * 1024 * 1024,
  },
});

router.use(verifyToken);

router.get("/profile", getProfile);
router.put(
  "/profile",
  upload.fields([
    { name: "matricula_documento", maxCount: 5 },
    { name: "foto_perfil", maxCount: 1 },
    { name: "foto", maxCount: 1 },
  ]),
  updateProfile,
);
router.get("/availability", getAvailability);
router.put("/availability", updateAvailability);

router.get("/services", getMyServices);
router.post("/services", createService);
router.put("/services/:id", updateService);
router.delete("/services/:id", deleteService);

router.post(
  "/onboarding",
  upload.fields([
    { name: "dni_frente", maxCount: 1 },
    { name: "dni_dorso", maxCount: 1 },
    { name: "selfie_biometrica", maxCount: 1 },
    { name: "antecedentes_penales", maxCount: 1 },
    { name: "certificado_no_deudor", maxCount: 1 },
    { name: "constancia_afip", maxCount: 1 },
    { name: "matricula_documento", maxCount: 5 },
  ]),
  submitOnboarding,
);

export default router;
