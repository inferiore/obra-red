import { useEffect, useRef } from "react";
import { suscribirRealtime, type EventosRealtime, type NombreEvento } from "@/store/realtimeStore";

// Suscribe un handler a un evento en tiempo real mientras `activo`. El handler
// puede cambiar entre renders sin re-suscribir. El evento "connect" se emite
// en cada (re)conexión: úsalo para releer datos perdidos durante una caída.
export const useEventoRealtime = <E extends NombreEvento>(
  evento: E,
  handler: (payload: EventosRealtime[E]) => void,
  activo = true,
) => {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!activo) return;
    return suscribirRealtime(evento, (p) => ref.current(p));
  }, [evento, activo]);
};
