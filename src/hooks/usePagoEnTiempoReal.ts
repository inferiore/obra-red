import { useEffect, useRef, useState } from "react";
import { usePagosStore, type PagoEstado } from "@/store/pagosStore";
import { suscribirRealtime } from "@/store/realtimeStore";

const TARDANDO_MS = 60000;

const ESTADOS_APROBADOS: PagoEstado[] = ["retenido", "aprobado"];

interface Params {
  // Controla si se espera la resolución (ej. `step === "procesando"`).
  activo: boolean;
  pagoId: string | null;
  onAprobado: () => void;
  onRechazado: () => void;
}

// Resolución del pago sin polling: lectura inicial de GET /pagos/:id/estado,
// evento `pago:estado` del pagoId activo y relectura en cada (re)conexión del
// socket (los eventos perdidos no se reenvían). El webhook de Bold es la
// fuente de verdad; esto solo refleja lo que el backend ya decidió.
export const usePagoEnTiempoReal = ({ activo, pagoId, onAprobado, onRechazado }: Params) => {
  const consultarEstadoPago = usePagosStore((s) => s.consultarEstado);
  const [tardando, setTardando] = useState(false);
  const [sinConfirmar, setSinConfirmar] = useState(false);
  const callbacks = useRef({ onAprobado, onRechazado });
  callbacks.current = { onAprobado, onRechazado };

  useEffect(() => {
    if (!activo || !pagoId) return;

    let vivo = true;
    setTardando(false);
    setSinConfirmar(false);

    const timerTardando = setTimeout(() => {
      if (vivo) setTardando(true);
    }, TARDANDO_MS);

    const aplicar = (estado: PagoEstado) => {
      if (!vivo) return;
      if (ESTADOS_APROBADOS.includes(estado)) {
        vivo = false;
        clearTimeout(timerTardando);
        callbacks.current.onAprobado();
        return;
      }
      if (estado === "rechazado") {
        vivo = false;
        clearTimeout(timerTardando);
        callbacks.current.onRechazado();
        return;
      }
      // `sin_confirmar`: el webhook no llegó a tiempo; se sigue esperando una
      // resolución posterior (webhook tardío o resolución manual de un admin).
      setSinConfirmar(estado === "sin_confirmar");
    };

    const consultar = async () => {
      try {
        aplicar(await consultarEstadoPago(pagoId));
      } catch {
        // Error de red puntual: el evento o la próxima reconexión lo corrige.
      }
    };

    const desuscribirPago = suscribirRealtime("pago:estado", (p) => {
      if (p.pagoId === pagoId) aplicar(p.estado);
    });
    const desuscribirConexion = suscribirRealtime("connect", consultar);
    consultar();

    return () => {
      vivo = false;
      clearTimeout(timerTardando);
      desuscribirPago();
      desuscribirConexion();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activo, pagoId]);

  return { tardando, sinConfirmar };
};
