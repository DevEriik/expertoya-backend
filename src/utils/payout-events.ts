import { EstadoPago, EstadoPayout } from "@prisma/client";
import { emitToRoom } from "../sockets/io";

interface PagoPayoutEvento {
  profesionalId: string;
  solicitudId: string;
  pagoId: string;
  payoutId: string;
  monto: string;
  moneda: string;
  pagadoEn: Date | null;
  estadoPago?: EstadoPago;
  estadoPayout: EstadoPayout;
}

const emitirAProfesional = (
  profesionalId: string,
  evento: string,
  payload: Omit<PagoPayoutEvento, "profesionalId">,
): void => {
  // Mismas salas que usa `pago:retenido` en payment.service.
  emitToRoom(`usuario_${profesionalId}`, evento, payload);
  emitToRoom(`user:${profesionalId}`, evento, payload);
};

/**
 * Notifica al profesional que el escrow fue liberado y se generó su payout.
 */
export const emitPagoLiberado = (evento: PagoPayoutEvento): void => {
  const { profesionalId, ...payload } = evento;
  emitirAProfesional(profesionalId, "pago:liberado", payload);
};

/**
 * Notifica al profesional que su payout fue acreditado/pagado.
 */
export const emitPagoAcreditado = (evento: PagoPayoutEvento): void => {
  const { profesionalId, ...payload } = evento;
  emitirAProfesional(profesionalId, "pago:acreditado", payload);
};
