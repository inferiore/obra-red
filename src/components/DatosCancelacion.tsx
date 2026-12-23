import { useEffect } from "react";
import { XCircle } from "lucide-react";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import { ROL_CANCELA_TEXTO } from "@/lib/cancelacion";
import type { Solicitud } from "@/types/solicitud";

// Bloque de solo lectura con quién, cuándo y por qué se canceló una solicitud.
export const DatosCancelacion = ({ solicitud }: { solicitud: Solicitud }) => {
  const motivos = useSolicitudesStore((s) => s.motivosCancelacion);
  const fetchMotivos = useSolicitudesStore((s) => s.fetchMotivosCancelacion);

  useEffect(() => {
    if (solicitud.estado === "cancelado" && !motivos) fetchMotivos().catch(() => undefined);
  }, [solicitud.estado, motivos, fetchMotivos]);

  if (solicitud.estado !== "cancelado") return null;

  const texto =
    (solicitud.canceladaRol && motivos?.[solicitud.canceladaRol]?.find(
      (m) => m.codigo === solicitud.motivoCancelacion
    )?.texto) ??
    solicitud.motivoCancelacion;

  return (
    <div
      className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm space-y-1"
      data-testid="datos-cancelacion"
    >
      <p className="font-semibold inline-flex items-center gap-1.5 text-destructive">
        <XCircle size={14} /> Solicitud cancelada
      </p>
      <p className="text-muted-foreground">
        Cancelada por{" "}
        {solicitud.canceladaRol ? ROL_CANCELA_TEXTO[solicitud.canceladaRol] : "—"}
        {solicitud.canceladaPor ? ` (${solicitud.canceladaPor})` : ""}
        {solicitud.canceladaAt
          ? ` el ${new Date(solicitud.canceladaAt).toLocaleDateString("es-CO", {
              day: "2-digit",
              month: "long",
              year: "numeric",
            })}`
          : ""}
        .
      </p>
      {texto && (
        <p>
          <span className="text-muted-foreground">Motivo:</span> {texto}
        </p>
      )}
      {solicitud.motivoCancelacionDetalle && (
        <p className="text-muted-foreground">"{solicitud.motivoCancelacionDetalle}"</p>
      )}
    </div>
  );
};
