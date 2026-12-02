import { useEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { SolicitudEstado } from "@/types/solicitud";
import { useSolicitudesStore, type ArchivoAdjunto } from "@/store/solicitudesStore";
import { resolveFileUrl } from "@/lib/apiClient";

const ETAPAS = [
  { key: "antes" as const, label: "Antes" },
  { key: "durante" as const, label: "Durante" },
  { key: "despues" as const, label: "Después" },
];

interface Props {
  solicitudId: string;
  estado: SolicitudEstado;
}

const FotosVacias = ({ texto }: { texto: string }) => (
  <div className="rounded-md bg-muted/40 py-6 flex flex-col items-center justify-center text-muted-foreground">
    <ImageIcon size={20} className="mb-1 opacity-60" />
    <span className="text-xs">{texto}</span>
  </div>
);

// El path que devuelve GET /files no trae el "/" inicial que sí incluye la
// respuesta de POST /files, así que se normaliza antes de resolveFileUrl.
const resolverRutaArchivo = (path: string) =>
  resolveFileUrl(path.startsWith("/") ? path : `/${path}`);

const FotosGrid = ({ archivos }: { archivos: ArchivoAdjunto[] }) =>
  archivos.length === 0 ? (
    <FotosVacias texto="Sin fotos en esta etapa" />
  ) : (
    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
      {archivos.map((archivo) => (
        <div key={archivo.id} className="relative aspect-square rounded-lg overflow-hidden border bg-muted">
          <img src={resolverRutaArchivo(archivo.path)} alt={archivo.name} className="w-full h-full object-cover" />
        </div>
      ))}
    </div>
  );

// Vista de solo lectura de la evidencia por fases (antes/durante/después +
// disputa), para el panel de administrador: mismas pestañas que
// EvidenciasUploadDialog pero sin ningún control de subida — el admin nunca
// sube evidencia. Hace su propio fetch a /files dado el id de la solicitud
// (ver spec migrar-evidencias-a-files): la evidencia ya no viene embebida en
// la solicitud, así que no tiene sentido que el padre la pida solo para
// pasarla por props.
export const EvidenciasReadOnly = ({ solicitudId, estado }: Props) => {
  const fetchArchivosPorObjeto = useSolicitudesStore((s) => s.fetchArchivosPorObjeto);
  const [archivos, setArchivos] = useState<{
    antes: ArchivoAdjunto[];
    durante: ArchivoAdjunto[];
    despues: ArchivoAdjunto[];
    disputa: ArchivoAdjunto[];
  }>({ antes: [], durante: [], despues: [], disputa: [] });

  useEffect(() => {
    if (!solicitudId) return;
    Promise.all([
      fetchArchivosPorObjeto(solicitudId, "evidencia-antes"),
      fetchArchivosPorObjeto(solicitudId, "evidencia-durante"),
      fetchArchivosPorObjeto(solicitudId, "evidencia-despues"),
      fetchArchivosPorObjeto(solicitudId, "evidencia-disputa"),
    ])
      .then(([antes, durante, despues, disputa]) =>
        setArchivos({
          antes: Array.isArray(antes) ? antes : [],
          durante: Array.isArray(durante) ? durante : [],
          despues: Array.isArray(despues) ? despues : [],
          disputa: Array.isArray(disputa) ? disputa : [],
        }),
      )
      .catch(() =>
        setArchivos({ antes: [], durante: [], despues: [], disputa: [] }),
      );
  }, [solicitudId, fetchArchivosPorObjeto]);

  const mostrarTabDisputa = estado === "disputa" || archivos.disputa.length > 0;

  return (
    <Tabs defaultValue="antes">
      <TabsList className={cn("grid w-full", mostrarTabDisputa ? "grid-cols-4" : "grid-cols-3")}>
        {ETAPAS.map((etapa) => (
          <TabsTrigger key={etapa.key} value={etapa.key}>
            {etapa.label}
          </TabsTrigger>
        ))}
        {mostrarTabDisputa && (
          <TabsTrigger value="disputa" className="text-red-600 data-[state=active]:text-red-700">
            Disputa
          </TabsTrigger>
        )}
      </TabsList>

      <TabsContent value="antes">
        <FotosGrid archivos={archivos.antes} />
      </TabsContent>
      <TabsContent value="durante">
        <FotosGrid archivos={archivos.durante} />
      </TabsContent>
      <TabsContent value="despues">
        <FotosGrid archivos={archivos.despues} />
      </TabsContent>

      {mostrarTabDisputa && (
        <TabsContent value="disputa">
          <FotosGrid archivos={archivos.disputa} />
        </TabsContent>
      )}
    </Tabs>
  );
};
