import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Upload,
  X,
  CheckCircle2,
  ImageIcon,
  Send,
  Flag,
  AlertTriangle,
  ShieldCheck,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { Solicitud, TipoTrabajo } from "@/types/solicitud";
import { useSolicitudesStore, type ArchivoAdjunto } from "@/store/solicitudesStore";
import { useAuthStore } from "@/store/authStore";
import { ApiError, resolveFileUrl } from "@/lib/apiClient";

const EXTENSIONES_VIDEO = [".mp4", ".mov", ".webm", ".avi", ".mkv"];

const esArchivoDeVideo = (path: string) =>
  EXTENSIONES_VIDEO.some((ext) => path.toLowerCase().endsWith(ext));

const ETAPAS = [
  { key: "antes" as const, label: "Antes", desc: "Estado inicial del lugar" },
  { key: "durante" as const, label: "Durante", desc: "Trabajo en progreso" },
  { key: "despues" as const, label: "Después", desc: "Resultado final" },
];

type Etapa = (typeof ETAPAS)[number]["key"];

// Checklist de EPP (equipo de protección personal): gate único, previo a la
// primera subida de evidencia de progreso de un trabajador para una
// solicitud dada — ver specs/2026-09-26-epp-checklist.md y
// specs/2026-10-24-epp-por-tipo-trabajo.md (básicos siempre obligatorios;
// casco/protección auditiva solo obligatorios para tipos de alto riesgo).
const EPP_ITEMS = [
  { key: "guantes" as const, label: "Guantes", obligatorioSiempre: true },
  { key: "botas" as const, label: "Botas de seguridad", obligatorioSiempre: true },
  { key: "gafas" as const, label: "Gafas", obligatorioSiempre: true },
  { key: "buzo" as const, label: "Suéteres tipo buzo", obligatorioSiempre: true },
  { key: "pantalones" as const, label: "Pantalones largos", obligatorioSiempre: true },
  { key: "cascos" as const, label: "Cascos", obligatorioSiempre: false },
  { key: "proteccionAuditiva" as const, label: "Protección auditiva", obligatorioSiempre: false },
] as const;

type EppItemKey = (typeof EPP_ITEMS)[number]["key"];

const EPP_CHECKS_INICIAL: Record<EppItemKey, boolean> = {
  guantes: false,
  botas: false,
  gafas: false,
  buzo: false,
  pantalones: false,
  cascos: false,
  proteccionAuditiva: false,
};

// Tipos de trabajo de mayor riesgo: para estos, casco y protección auditiva
// también son obligatorios (no solo opcionales) antes de continuar.
const TIPOS_ALTO_RIESGO: TipoTrabajo[] = ["albanileria", "demolicion", "techado", "soldadura"];

const eppSessionKey = (solicitudId: string) => `epp-confirmado-${solicitudId}`;

interface Props {
  solicitud: Solicitud | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onEnviado?: (id: string) => void;
}

const EVIDENCIA_OBJECT: Record<Etapa, string> = {
  antes: "evidencia-antes",
  durante: "evidencia-durante",
  despues: "evidencia-despues",
};

export const EvidenciasUploadDialog = ({
  solicitud,
  open,
  onOpenChange,
  onEnviado,
}: Props) => {
  const { toast } = useToast();
  const username = useAuthStore((s) => s.user?.username);
  const subirEvidencias = useSolicitudesStore((s) => s.subirEvidencias);
  const subirEvidenciaDisputa = useSolicitudesStore((s) => s.subirEvidenciaDisputa);
  const abrirDisputa = useSolicitudesStore((s) => s.abrirDisputa);
  const fetchOne = useSolicitudesStore((s) => s.fetchOne);
  const adjuntarFotos = useSolicitudesStore((s) => s.adjuntarFotos);
  const fetchArchivosPorObjeto = useSolicitudesStore((s) => s.fetchArchivosPorObjeto);
  const [archivosCorreccion, setArchivosCorreccion] = useState<ArchivoAdjunto[]>([]);
  // Fotos/video YA subidos por el trabajador en una sesión anterior (o por
  // cualquiera de las dos partes en disputa) — ya no vienen embebidos en la
  // solicitud (ver spec migrar-evidencias-a-files), se consultan on-demand.
  const [archivosExistentes, setArchivosExistentes] = useState<Record<Etapa, ArchivoAdjunto[]>>({
    antes: [],
    durante: [],
    despues: [],
  });
  const [archivosDisputaExistentes, setArchivosDisputaExistentes] = useState<ArchivoAdjunto[]>([]);
  const [cargandoEvidenciaExistente, setCargandoEvidenciaExistente] = useState(false);
  // Fotos recién seleccionadas por el trabajador, pendientes de subir — ya no
  // se convierten a base64 (FileReader), se mandan como File[] directo a
  // /files (adjuntarFotos) recién al confirmar el envío.
  const [evidencias, setEvidencias] = useState<Record<Etapa, File[]>>({
    antes: [],
    durante: [],
    despues: [],
  });
  const [nota, setNota] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [showDisputa, setShowDisputa] = useState(false);
  const [comentarioDisputa, setComentarioDisputa] = useState("");
  const [enviandoDisputa, setEnviandoDisputa] = useState(false);
  const [tab, setTab] = useState<string>("antes");
  const [disputaFotos, setDisputaFotos] = useState<File[]>([]);
  const [subiendoDisputaFotos, setSubiendoDisputaFotos] = useState(false);
  const [cargandoDetalle, setCargandoDetalle] = useState(false);
  const [eppConfirmado, setEppConfirmado] = useState(false);
  const [eppChecks, setEppChecks] = useState<Record<EppItemKey, boolean>>(EPP_CHECKS_INICIAL);

  // URLs de previsualización para fotos seleccionadas pero aún no subidas
  // (antes/durante/después y disputa) — se cachean por referencia de File
  // para no regenerar una URL nueva en cada render, y se revocan todas al
  // cerrar el diálogo o desmontar, para no filtrar memoria.
  const previewUrlsRef = useRef<Map<File, string>>(new Map());
  const getPreviewUrl = (file: File) => {
    let url = previewUrlsRef.current.get(file);
    if (!url) {
      url = URL.createObjectURL(file);
      previewUrlsRef.current.set(file, url);
    }
    return url;
  };
  const revokePreviewUrls = () => {
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrlsRef.current.clear();
  };
  useEffect(() => () => revokePreviewUrls(), []);

  const solicitudId = solicitud?.id;

  useEffect(() => {
    if (open) {
      setEvidencias({ antes: [], durante: [], despues: [] });
      setNota("");
      setShowDisputa(false);
      setComentarioDisputa("");
      setDisputaFotos([]);
      setTab(solicitud?.estado === "disputa" ? "disputa" : "antes");
      setEppChecks(EPP_CHECKS_INICIAL);
      setEppConfirmado(false);
    } else {
      revokePreviewUrls();
    }
    // Solo reiniciar al abrir el diálogo, no en cada cambio de `solicitud`
    // (que se actualiza al refetch tras cada subida).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // El resto de los datos de la solicitud (correcciones, evidenciaNota,
  // trabajadorAsignado, etc.) no vienen en el listado (GET /solicitudes) por
  // peso; se piden al abrir, igual que en RevisionTrabajoDialog.
  useEffect(() => {
    if (open && solicitudId) {
      setCargandoDetalle(true);
      fetchOne(solicitudId).finally(() => setCargandoDetalle(false));
    }
  }, [open, solicitudId, fetchOne]);

  // Evidencia de antes/durante/después y de disputa ya no vienen embebidas en
  // la solicitud — se consultan on-demand vía GET /files (ver spec
  // migrar-evidencias-a-files), igual que ya hace RevisionTrabajoDialog.
  useEffect(() => {
    if (!open || !solicitudId) {
      setArchivosExistentes({ antes: [], durante: [], despues: [] });
      setArchivosDisputaExistentes([]);
      return;
    }
    setCargandoEvidenciaExistente(true);
    Promise.all([
      fetchArchivosPorObjeto(solicitudId, "evidencia-antes"),
      fetchArchivosPorObjeto(solicitudId, "evidencia-durante"),
      fetchArchivosPorObjeto(solicitudId, "evidencia-despues"),
      fetchArchivosPorObjeto(solicitudId, "evidencia-disputa"),
    ])
      .then(([antes, durante, despues, disputa]) => {
        setArchivosExistentes({
          antes: Array.isArray(antes) ? antes : [],
          durante: Array.isArray(durante) ? durante : [],
          despues: Array.isArray(despues) ? despues : [],
        });
        setArchivosDisputaExistentes(Array.isArray(disputa) ? disputa : []);
      })
      .catch(() => {
        setArchivosExistentes({ antes: [], durante: [], despues: [] });
        setArchivosDisputaExistentes([]);
      })
      .finally(() => setCargandoEvidenciaExistente(false));
  }, [open, solicitudId, fetchArchivosPorObjeto]);

  // Fotos/video que el cliente adjuntó al pedir la corrección (vía /files,
  // object=correccion) — solo aplican mientras la solicitud está en
  // "corrigiendo", que es cuando se muestra el bloque de comentarios arriba.
  useEffect(() => {
    if (!open || !solicitudId || solicitud?.estado !== "corrigiendo") {
      setArchivosCorreccion([]);
      return;
    }
    fetchArchivosPorObjeto(solicitudId, "correccion")
      .then((archivos) => setArchivosCorreccion(Array.isArray(archivos) ? archivos : []))
      .catch(() => setArchivosCorreccion([]));
  }, [open, solicitudId, solicitud?.estado, fetchArchivosPorObjeto]);

  // Deriva si el gate de EPP debe mostrarse: "primera vez" no se guarda en un
  // flag propio, se deriva de si ya existe evidencia real (ver spec). Ya
  // habiendo evidencia real, el checklist no vuelve a aparecer nunca para
  // esta solicitud; mientras no exista, se recuerda por sesión de navegador
  // para no re-preguntar al reabrir el diálogo (mismo patrón que authStore).
  // Nota: esta derivación SÍ puede esperar a `cargandoEvidenciaExistente`
  // (decide una sola vez, no condiciona el render del checklist en sí, que
  // ya solo depende de `eppConfirmado` — ver mostrarChecklistEpp más abajo,
  // para no reintroducir el parpadeo que se corrigió aparte).
  useEffect(() => {
    if (!open || !solicitudId || cargandoEvidenciaExistente) return;
    const tieneEvidenciaPrevia =
      archivosExistentes.antes.length > 0 ||
      archivosExistentes.durante.length > 0 ||
      archivosExistentes.despues.length > 0;
    if (tieneEvidenciaPrevia) {
      setEppConfirmado(true);
      return;
    }
    setEppConfirmado(sessionStorage.getItem(eppSessionKey(solicitudId)) === "1");
  }, [open, solicitudId, cargandoEvidenciaExistente, archivosExistentes]);

  if (!solicitud) return null;

  const esCliente = !!username && username === solicitud.clienteUsername;
  const esTrabajador = !!username && username === solicitud.trabajadorAsignado;

  // Antes/Durante/Después: exclusivo del trabajador, solo desde
  // ejecucion/corrigiendo — comportamiento sin cambios respecto al original,
  // solo hecho explícito para poder mostrar el resto como solo lectura.
  const puedeSubirNormal =
    esTrabajador &&
    (solicitud.estado === "ejecucion" || solicitud.estado === "corrigiendo");

  // Disputa: ambas partes pueden subir, solo mientras la solicitud sigue en
  // disputa (el backend rechaza fuera de ese estado).
  const puedeSubirDisputa =
    (esCliente || esTrabajador) && solicitud.estado === "disputa";

  const mostrarTabDisputa =
    solicitud.estado === "disputa" || archivosDisputaExistentes.length > 0;

  // El path que devuelve GET /files no trae el "/" inicial que sí incluye la
  // respuesta de POST /files (ver server/src/files/files.service.ts), así que
  // se normaliza antes de pasarlo a resolveFileUrl.
  const resolverRutaArchivo = (path: string) =>
    resolveFileUrl(path.startsWith("/") ? path : `/${path}`);
  const fotosCorreccion = archivosCorreccion.filter(
    (archivo) => !esArchivoDeVideo(archivo.path)
  );
  const videoCorreccion = archivosCorreccion.find((archivo) =>
    esArchivoDeVideo(archivo.path)
  );

  // Gate de EPP: solo aplica en el flujo normal del trabajador y mientras no
  // se haya confirmado (ver efecto de arriba para cómo se deriva/recuerda).
  // No se gatea además por `cargandoDetalle`: el valor por defecto de
  // `eppConfirmado` (false, reseteado al abrir) ya es la suposición correcta
  // mientras se carga — si el fetch luego revela que ya hay evidencia previa,
  // el efecto de arriba lo corrige una sola vez. Gatear también acá producía
  // un parpadeo (se muestra, se oculta mientras carga, se vuelve a mostrar).
  const mostrarChecklistEpp = puedeSubirNormal && !eppConfirmado;
  const esAltoRiesgo = solicitud ? TIPOS_ALTO_RIESGO.includes(solicitud.tipo) : false;
  const todosEppMarcados = EPP_ITEMS.every((item) =>
    item.obligatorioSiempre || esAltoRiesgo ? eppChecks[item.key] : true,
  );

  const handleConfirmarEpp = () => {
    if (!todosEppMarcados || !solicitudId) return;
    sessionStorage.setItem(eppSessionKey(solicitudId), "1");
    setEppConfirmado(true);
  };

  const handleFile = (etapa: Etapa, files: FileList | null) => {
    if (!files) return;
    const arr = Array.from(files).slice(0, 5 - evidencias[etapa].length);
    setEvidencias((prev) => ({ ...prev, [etapa]: [...prev[etapa], ...arr] }));
  };

  const remove = (etapa: Etapa, i: number) => {
    setEvidencias((prev) => ({
      ...prev,
      [etapa]: prev[etapa].filter((_, idx) => idx !== i),
    }));
  };

  const handleFileDisputa = (files: FileList | null) => {
    if (!files) return;
    const arr = Array.from(files).slice(0, 5 - disputaFotos.length);
    setDisputaFotos((prev) => [...prev, ...arr]);
  };

  const removeDisputaFoto = (i: number) => {
    setDisputaFotos((prev) => prev.filter((_, idx) => idx !== i));
  };

  const totalEv = evidencias.antes.length + evidencias.durante.length + evidencias.despues.length;
  const completo =
    evidencias.despues.length > 0 || archivosExistentes.despues.length > 0;

  const handleEnviar = async () => {
    if (!completo) {
      toast({
        title: "Falta evidencia final",
        description: "Sube al menos una foto del resultado final.",
        variant: "destructive",
      });
      return;
    }
    setEnviando(true);
    try {
      // Las fotos se suben primero a /files (una llamada por etapa, solo las
      // que tengan archivos seleccionados), y recién después se confirma el
      // envío — mismo patrón de dos pasos ya usado para fotos/video de
      // corrección en RevisionTrabajoDialog.
      await Promise.all(
        (Object.keys(evidencias) as Etapa[])
          .filter((etapa) => evidencias[etapa].length > 0)
          .map((etapa) =>
            adjuntarFotos(solicitud.id, EVIDENCIA_OBJECT[etapa], evidencias[etapa]),
          ),
      );
      await subirEvidencias(solicitud.id, { nota: nota.trim() || undefined });
      toast({
        title: "Evidencias enviadas",
        description: "El cliente revisará el trabajo y aprobará la liberación del pago.",
      });
      onEnviado?.(solicitud.id);
      onOpenChange(false);
    } catch (e) {
      toast({
        title: "No se pudieron enviar las evidencias",
        description: e instanceof ApiError ? e.message : "Error de conexión con el servidor",
        variant: "destructive",
      });
    } finally {
      setEnviando(false);
    }
  };

  const handleEnviarDisputa = async () => {
    if (disputaFotos.length === 0) {
      toast({
        title: "Selecciona al menos una foto",
        description: "Sube evidencia fotográfica para sustentar la disputa.",
        variant: "destructive",
      });
      return;
    }
    setSubiendoDisputaFotos(true);
    try {
      await adjuntarFotos(solicitud.id, "evidencia-disputa", disputaFotos);
      await subirEvidenciaDisputa(solicitud.id);
      toast({
        title: "Evidencia de disputa subida",
        description: "Quedó registrada para que nuestro equipo la revise.",
      });
      setDisputaFotos([]);
      // Refresca lo ya subido para que la nueva evidencia aparezca de una vez.
      if (solicitudId) {
        fetchArchivosPorObjeto(solicitudId, "evidencia-disputa")
          .then((archivos) => setArchivosDisputaExistentes(Array.isArray(archivos) ? archivos : []))
          .catch(() => undefined);
      }
    } catch (e) {
      toast({
        title: "No se pudo subir la evidencia",
        description: e instanceof ApiError ? e.message : "Error de conexión con el servidor",
        variant: "destructive",
      });
    } finally {
      setSubiendoDisputaFotos(false);
    }
  };

  const puedeAbrirDisputa =
    esTrabajador &&
    (solicitud.estado === "ejecucion" ||
      solicitud.estado === "revision" ||
      solicitud.estado === "corrigiendo");

  const handleAbrirDisputa = async () => {
    if (comentarioDisputa.trim().length < 10) {
      toast({
        title: "Comentario muy corto",
        description: "Describe con detalle el motivo de la disputa (mínimo 10 caracteres).",
        variant: "destructive",
      });
      return;
    }
    setEnviandoDisputa(true);
    try {
      await abrirDisputa(solicitud.id, comentarioDisputa.trim());
      toast({
        title: "Disputa abierta",
        description: "Nuestro equipo revisará el caso y mediará entre ambas partes.",
      });
      setShowDisputa(false);
      setComentarioDisputa("");
      onOpenChange(false);
    } catch (e) {
      toast({
        title: "No se pudo abrir la disputa",
        description: e instanceof ApiError ? e.message : "Error de conexión con el servidor",
        variant: "destructive",
      });
    } finally {
      setEnviandoDisputa(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0 gap-0 overflow-hidden h-[100dvh] sm:h-auto sm:max-h-[92vh] w-screen sm:w-full sm:rounded-lg rounded-none grid grid-rows-[auto_1fr_auto]">
        <DialogHeader className="px-5 sm:px-6 pt-6 pb-4 border-b shrink-0">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Camera size={20} />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-lg sm:text-xl">
                {solicitud.estado === "disputa"
                  ? "Evidencia de disputa"
                  : solicitud.estado === "corrigiendo"
                  ? "Corregir y reenviar evidencias"
                  : "Subir evidencias"}
              </DialogTitle>
              <DialogDescription>
                {puedeSubirNormal
                  ? "Documenta el trabajo en cada etapa para activar la liberación del pago."
                  : "Revisa cómo evolucionó el trabajo por etapa."}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <ScrollArea className="min-h-0">
          <div className="px-5 sm:px-6 py-5 space-y-4">
            {solicitud.estado === "corrigiendo" && solicitud.correcciones?.length > 0 && (
              <div className="rounded-lg border border-orange-300 dark:border-orange-500/40 bg-orange-50 dark:bg-orange-500/10 p-4 space-y-2">
                <p className="text-xs font-semibold text-orange-800 dark:text-orange-300 uppercase tracking-wide">
                  El cliente pidió corregir
                </p>
                {solicitud.correcciones.map((comentario, i) => (
                  <p
                    key={i}
                    className="text-sm text-orange-900/90 dark:text-orange-200/90 whitespace-pre-line"
                  >
                    {comentario}
                  </p>
                ))}

                {(fotosCorreccion.length > 0 || videoCorreccion) && (
                  <div className="pt-2 border-t border-orange-200 dark:border-orange-500/30 space-y-2">
                    <p className="text-[10px] uppercase tracking-wide font-semibold text-orange-800/80 dark:text-orange-300/80">
                      Fotos y video adjuntos por el cliente
                    </p>
                    {fotosCorreccion.length > 0 && (
                      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                        {fotosCorreccion.map((foto) => (
                          <img
                            key={foto.id}
                            src={resolverRutaArchivo(foto.path)}
                            alt={foto.name}
                            className="aspect-square rounded-lg border bg-muted object-cover w-full h-full"
                          />
                        ))}
                      </div>
                    )}
                    {videoCorreccion && (
                      <video
                        controls
                        src={resolverRutaArchivo(videoCorreccion.path)}
                        className="w-full max-h-64 rounded-lg border bg-muted"
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {mostrarChecklistEpp ? (
              <div className="rounded-xl border bg-card p-4 shadow-soft space-y-4">
                <div className="flex items-start gap-3">
                  <div className="h-9 w-9 rounded-full bg-amber-100 dark:bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <ShieldCheck size={18} />
                  </div>
                  <div className="min-w-0">
                    <p className="font-semibold text-sm">Antes de subir evidencias</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Por tu seguridad, confirma que estás usando tu dotación de protección
                      personal antes de continuar.
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  {EPP_ITEMS.map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 text-sm cursor-pointer"
                    >
                      <Checkbox
                        checked={eppChecks[item.key]}
                        onCheckedChange={(checked) =>
                          setEppChecks((prev) => ({ ...prev, [item.key]: checked === true }))
                        }
                      />
                      {item.label}
                      {!item.obligatorioSiempre && !esAltoRiesgo && (
                        <span className="text-xs text-muted-foreground">
                          (opcional para este tipo de trabajo)
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <Tabs value={tab} onValueChange={setTab}>
                <TabsList
                  className={cn(
                    "grid w-full",
                    mostrarTabDisputa ? "grid-cols-4" : "grid-cols-3",
                  )}
                >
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

                {ETAPAS.map((etapa) => {
                  const pendientes = evidencias[etapa.key];
                  const existentes = archivosExistentes[etapa.key];
                  const fotosCount = puedeSubirNormal ? pendientes.length : existentes.length;
                  return (
                    <TabsContent key={etapa.key} value={etapa.key}>
                      <div className="rounded-xl border bg-card p-4 shadow-soft">
                        <div className="flex items-center justify-between mb-2">
                          <div>
                            <p className="font-semibold text-sm">{etapa.label}</p>
                            <p className="text-xs text-muted-foreground">{etapa.desc}</p>
                          </div>
                          {puedeSubirNormal && (
                            <Badge variant={fotosCount > 0 ? "default" : "outline"}>
                              {fotosCount}/5
                            </Badge>
                          )}
                        </div>

                        {!puedeSubirNormal && cargandoEvidenciaExistente ? (
                          <div className="rounded-md bg-muted/40 py-6 flex flex-col items-center justify-center text-muted-foreground">
                            <ImageIcon size={20} className="mb-1 opacity-60 animate-pulse" />
                            <span className="text-xs">Cargando evidencia...</span>
                          </div>
                        ) : !puedeSubirNormal && existentes.length === 0 ? (
                          <div className="rounded-md bg-muted/40 py-6 flex flex-col items-center justify-center text-muted-foreground">
                            <ImageIcon size={20} className="mb-1 opacity-60" />
                            <span className="text-xs">Sin fotos en esta etapa</span>
                          </div>
                        ) : !puedeSubirNormal ? (
                          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mt-3">
                            {existentes.map((archivo) => (
                              <div
                                key={archivo.id}
                                className="relative aspect-square rounded-lg overflow-hidden border bg-muted"
                              >
                                <img
                                  src={resolverRutaArchivo(archivo.path)}
                                  alt={archivo.name}
                                  className="w-full h-full object-cover"
                                />
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mt-3">
                            {pendientes.map((file, i) => (
                              <div
                                key={`${file.name}-${file.lastModified}-${i}`}
                                className="relative aspect-square rounded-lg overflow-hidden border bg-muted group"
                              >
                                <img
                                  src={getPreviewUrl(file)}
                                  alt={`${etapa.label} ${i + 1}`}
                                  className="w-full h-full object-cover"
                                />
                                <button
                                  type="button"
                                  onClick={() => remove(etapa.key, i)}
                                  className="absolute top-1 right-1 h-6 w-6 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                                  aria-label="Eliminar"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            ))}

                            {pendientes.length < 5 && (
                              <label
                                className={cn(
                                  "aspect-square rounded-lg border-2 border-dashed flex flex-col items-center justify-center gap-1 cursor-pointer hover:bg-muted/40 transition-colors",
                                  "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                <Upload size={18} />
                                <span className="text-[10px] text-center px-1">Subir foto</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  multiple
                                  className="hidden"
                                  onChange={(e) => handleFile(etapa.key, e.target.files)}
                                />
                              </label>
                            )}
                          </div>
                        )}
                      </div>
                    </TabsContent>
                  );
                })}

                {mostrarTabDisputa && (
                  <TabsContent value="disputa">
                    <div className="rounded-xl border border-red-200 dark:border-red-500/30 bg-card p-4 shadow-soft space-y-3">
                      <div>
                        <p className="font-semibold text-sm text-red-900 dark:text-red-200">Disputa</p>
                        <p className="text-xs text-muted-foreground">
                          Evidencia subida por el cliente y el trabajador mientras dura la disputa.
                        </p>
                      </div>

                      {cargandoEvidenciaExistente ? (
                        <div className="rounded-md bg-muted/40 py-6 flex flex-col items-center justify-center text-muted-foreground">
                          <ImageIcon size={20} className="mb-1 opacity-60 animate-pulse" />
                          <span className="text-xs">Cargando evidencia de disputa...</span>
                        </div>
                      ) : archivosDisputaExistentes.length === 0 ? (
                        <div className="rounded-md bg-muted/40 py-6 flex flex-col items-center justify-center text-muted-foreground">
                          <ImageIcon size={20} className="mb-1 opacity-60" />
                          <span className="text-xs">Aún no hay evidencia de disputa</span>
                        </div>
                      ) : (
                        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                          {archivosDisputaExistentes.map((archivo) => (
                            <div
                              key={archivo.id}
                              className="relative aspect-square rounded-lg overflow-hidden border bg-muted"
                            >
                              <img
                                src={resolverRutaArchivo(archivo.path)}
                                alt={archivo.name}
                                className="w-full h-full object-cover"
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      {puedeSubirDisputa && (
                        <div className="space-y-2 pt-2 border-t">
                          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                            {disputaFotos.map((file, i) => (
                              <div
                                key={`${file.name}-${file.lastModified}-${i}`}
                                className="relative aspect-square rounded-lg overflow-hidden border bg-muted group"
                              >
                                <img src={getPreviewUrl(file)} alt={`Nueva evidencia ${i + 1}`} className="w-full h-full object-cover" />
                                <button
                                  type="button"
                                  onClick={() => removeDisputaFoto(i)}
                                  className="absolute top-1 right-1 h-6 w-6 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                                  aria-label="Eliminar"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            ))}

                            {disputaFotos.length < 5 && (
                              <label
                                className={cn(
                                  "aspect-square rounded-lg border-2 border-dashed flex flex-col items-center justify-center gap-1 cursor-pointer hover:bg-muted/40 transition-colors",
                                  "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                <Upload size={18} />
                                <span className="text-[10px] text-center px-1">Subir foto</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  multiple
                                  className="hidden"
                                  onChange={(e) => handleFileDisputa(e.target.files)}
                                />
                              </label>
                            )}
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            className="w-full bg-red-600 hover:bg-red-700 text-white"
                            onClick={handleEnviarDisputa}
                            disabled={disputaFotos.length === 0 || subiendoDisputaFotos}
                          >
                            {subiendoDisputaFotos ? "Subiendo..." : "Subir evidencia de disputa"}
                          </Button>
                        </div>
                      )}
                    </div>
                  </TabsContent>
                )}
              </Tabs>
            )}

            {puedeSubirNormal && !mostrarChecklistEpp && (
              <>
                <div className="rounded-xl border bg-card p-4">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold mb-2">
                    Nota para el cliente (opcional)
                  </p>
                  <Textarea
                    placeholder="Describe brevemente el trabajo realizado..."
                    value={nota}
                    onChange={(e) => setNota(e.target.value)}
                    rows={3}
                  />
                </div>

                <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/40 rounded-lg px-3 py-2">
                  <ImageIcon size={14} />
                  <span>{totalEv} {totalEv === 1 ? "foto subida" : "fotos subidas"} en total</span>
                </div>
              </>
            )}

            {puedeAbrirDisputa && (
              <div className="rounded-xl border border-red-200 dark:border-red-500/30 bg-card p-4 space-y-3">
                {!showDisputa ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowDisputa(true)}
                    className="w-full text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
                  >
                    <Flag size={14} />
                    Abrir disputa
                  </Button>
                ) : (
                  <>
                    <div>
                      <h3 className="font-semibold text-red-900 dark:text-red-200 flex items-center gap-2">
                        <AlertTriangle size={16} />
                        Abrir disputa
                      </h3>
                      <p className="text-xs text-red-800/80 dark:text-red-200/80 mt-1">
                        Explica por qué no estás de acuerdo con lo solicitado. Nuestro equipo
                        mediará entre ambas partes.
                      </p>
                    </div>
                    <Textarea
                      placeholder="Describe el motivo de la disputa..."
                      value={comentarioDisputa}
                      onChange={(e) => setComentarioDisputa(e.target.value)}
                      rows={4}
                    />
                    <div className="flex flex-col sm:flex-row gap-2 sm:justify-end">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowDisputa(false)}
                        disabled={enviandoDisputa}
                      >
                        Cancelar
                      </Button>
                      <Button
                        size="sm"
                        onClick={handleAbrirDisputa}
                        disabled={enviandoDisputa}
                        className="bg-red-600 hover:bg-red-700 text-white"
                      >
                        {enviandoDisputa ? "Enviando..." : "Enviar y abrir disputa"}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </ScrollArea>

        <div className="border-t bg-background/95 backdrop-blur px-5 sm:px-6 py-4 shrink-0 flex flex-col-reverse sm:flex-row gap-2 sm:gap-3">
          {puedeSubirNormal && mostrarChecklistEpp ? (
            <>
              <Button
                variant="outline"
                className="sm:flex-1"
                onClick={() => onOpenChange(false)}
              >
                Cancelar
              </Button>
              <Button
                className="sm:flex-[2] bg-emerald-600 hover:bg-emerald-700 text-white shadow-elevated"
                onClick={handleConfirmarEpp}
                disabled={!todosEppMarcados}
              >
                <ShieldCheck size={16} />
                Confirmar y continuar
              </Button>
            </>
          ) : puedeSubirNormal ? (
            <>
              <Button
                variant="outline"
                className="sm:flex-1"
                onClick={() => onOpenChange(false)}
                disabled={enviando}
              >
                Cancelar
              </Button>
              <Button
                className="sm:flex-[2] bg-emerald-600 hover:bg-emerald-700 text-white shadow-elevated"
                onClick={handleEnviar}
                disabled={!completo || enviando}
              >
                {completo ? <CheckCircle2 size={16} /> : <Send size={16} />}
                {enviando ? "Enviando..." : "Enviar para revisión del cliente"}
              </Button>
            </>
          ) : (
            <Button variant="outline" className="w-full" onClick={() => onOpenChange(false)}>
              Cerrar
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
