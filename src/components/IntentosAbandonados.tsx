import { useEffect, useState } from "react";
import { useSolicitudesStore, type ArchivoAdjunto } from "@/store/solicitudesStore";
import { resolveFileUrl } from "@/lib/apiClient";
import type { Oferta } from "@/lib/ofertas";

const ETAPAS = ["antes", "durante", "despues"] as const;
const ETAPA_LABEL: Record<(typeof ETAPAS)[number], string> = {
  antes: "Antes",
  durante: "Durante",
  despues: "Después",
};

const IntentoAbandonado = ({ oferta }: { oferta: Oferta }) => {
  const motivos = useSolicitudesStore((s) => s.motivosCancelacion);
  const fetchMotivos = useSolicitudesStore((s) => s.fetchMotivosCancelacion);
  const fetchArchivos = useSolicitudesStore((s) => s.fetchArchivosPorObjeto);
  const [archivos, setArchivos] = useState<Record<string, ArchivoAdjunto[]>>({});

  useEffect(() => {
    if (!motivos) fetchMotivos().catch(() => undefined);
  }, [motivos, fetchMotivos]);

  useEffect(() => {
    let activo = true;
    Promise.all(
      ETAPAS.map((etapa) =>
        fetchArchivos(oferta.id, `abandonada-${etapa}`)
          .then((a) => [etapa, Array.isArray(a) ? a : []] as const)
          .catch(() => [etapa, [] as ArchivoAdjunto[]] as const)
      )
    ).then((pares) => activo && setArchivos(Object.fromEntries(pares)));
    return () => {
      activo = false;
    };
  }, [oferta.id, fetchArchivos]);

  const motivo =
    motivos?.trabajador?.find((m) => m.codigo === oferta.motivoAbandono)?.texto ??
    oferta.motivoAbandono;

  return (
    <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 space-y-2 text-sm">
      <p className="font-medium">
        {oferta.nombre}{" "}
        <span className="text-muted-foreground">({oferta.trabajadorUsername})</span>
      </p>
      {motivo && (
        <p>
          <span className="text-muted-foreground">Motivo del abandono:</span> {motivo}
        </p>
      )}
      {oferta.motivoAbandonoDetalle && (
        <p className="text-muted-foreground">"{oferta.motivoAbandonoDetalle}"</p>
      )}
      {oferta.abandonadaAt && (
        <p className="text-xs text-muted-foreground">
          {new Date(oferta.abandonadaAt).toLocaleDateString("es-CO", {
            day: "2-digit",
            month: "long",
            year: "numeric",
          })}
        </p>
      )}
      {oferta.evidenciaNota && (
        <p>
          <span className="text-muted-foreground">Nota de evidencia:</span> {oferta.evidenciaNota}
        </p>
      )}
      {ETAPAS.map((etapa) =>
        (archivos[etapa] ?? []).length > 0 ? (
          <div key={etapa}>
            <p className="text-xs font-medium mb-1">Evidencia: {ETAPA_LABEL[etapa]}</p>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {archivos[etapa].map((a) => (
                <img
                  key={a.id}
                  src={resolveFileUrl(a.path.startsWith("/") ? a.path : `/${a.path}`)}
                  alt={a.name}
                  className="w-full aspect-square object-cover rounded-md border"
                />
              ))}
            </div>
          </div>
        ) : null
      )}
    </div>
  );
};

// Sección "Intento anterior abandonado": visible solo para el cliente dueño y
// el admin (el backend no envía las ofertas `abandonada` a nadie más).
export const IntentosAbandonados = ({ ofertas }: { ofertas: Oferta[] }) => {
  const abandonadas = ofertas.filter((o) => o.estado === "abandonada");
  if (abandonadas.length === 0) return null;
  return (
    <section className="space-y-2" data-testid="intentos-abandonados">
      <h4 className="text-sm font-semibold">Intento anterior abandonado</h4>
      {abandonadas.map((o) => (
        <IntentoAbandonado key={o.id} oferta={o} />
      ))}
    </section>
  );
};
