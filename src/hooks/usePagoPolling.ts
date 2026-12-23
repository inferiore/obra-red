import { useEffect, useState } from "react";
import { usePagosStore, type PagoEstado } from "@/store/pagosStore";

const INTERVALO_POLLING_MS = 3500;
const TARDANDO_MS = 60000;

const ESTADOS_APROBADOS: PagoEstado[] = ["retenido", "aprobado"];

interface Params {
  // Controla si el polling debe estar corriendo (ej. `step === "procesando"`).
  activo: boolean;
  pagoId: string | null;
  onAprobado: () => void;
  onRechazado: () => void;
}

// Polling a GET /pagos/:id/estado (mismo patrón que ChatSolicitudDialog):
// llamada inmediata + setInterval, con cleanup en el return. El webhook de
// Bold es la fuente de verdad del estado real; esto solo refleja lo que el
// backend ya decidió, nunca llama a Bold directamente.
//
// Extraído de PagoFlowDialog (que lo usaba inline) para que BotonPagoBoldDialog
// lo reuse sin duplicar la lógica de polling/timeout.
export const usePagoPolling = ({ activo, pagoId, onAprobado, onRechazado }: Params) => {
  const consultarEstadoPago = usePagosStore((s) => s.consultarEstado);
  const [tardando, setTardando] = useState(false);
  const [sinConfirmar, setSinConfirmar] = useState(false);

  useEffect(() => {
    if (!activo || !pagoId) return;

    let vivo = true;
    const inicio = Date.now();
    setTardando(false);
    setSinConfirmar(false);

    const consultar = async () => {
      try {
        const estado = await consultarEstadoPago(pagoId);
        if (!vivo) return;

        if (ESTADOS_APROBADOS.includes(estado)) {
          vivo = false;
          clearInterval(intervalo);
          onAprobado();
          return;
        }

        if (estado === "rechazado") {
          vivo = false;
          clearInterval(intervalo);
          onRechazado();
          return;
        }

        // `sin_confirmar`: el backend no recibió el webhook a tiempo. Se sigue
        // haciendo polling para captar una resolución posterior (webhook
        // tardío o resolución manual de un admin).
        setSinConfirmar(estado === "sin_confirmar");

        // Sigue "pendiente" (u otro estado transitorio): seguimos esperando,
        // sin cancelar el pago — Bold ya lo está procesando igual.
        if (Date.now() - inicio >= TARDANDO_MS) setTardando(true);
      } catch {
        // Error de red consultando el estado: se reintenta en el próximo
        // tick, no se interrumpe el polling por una falla puntual.
      }
    };

    const intervalo = setInterval(consultar, INTERVALO_POLLING_MS);
    consultar();

    return () => {
      vivo = false;
      clearInterval(intervalo);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activo, pagoId]);

  return { tardando, sinConfirmar };
};
