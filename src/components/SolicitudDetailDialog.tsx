import { useEffect, useState } from "react";
import { DollarSign, MapPin, User, Calendar, Send, MessageSquare, Info, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EstadoBadge } from "@/components/EstadoBadge";
import { TIPOS_TRABAJO, type Solicitud } from "@/types/solicitud";
import { useToast } from "@/hooks/use-toast";
import { useOfertasStore } from "@/store/ofertasStore";
import { useAuthStore } from "@/store/authStore";
import { useSolicitudesStore, type ArchivoAdjunto } from "@/store/solicitudesStore";
import { ApiError, resolveFileUrl } from "@/lib/apiClient";
import { tieneOfertaPendiente } from "@/lib/ofertas";

const tipoLabel = (tipo: string) =>
  TIPOS_TRABAJO.find((t) => t.value === tipo)?.label ?? tipo;

const formatCOP = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

interface Props {
  solicitud: Solicitud | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOfertaEnviada?: (solicitudId: string) => void;
}

const hoyISO = () => new Date().toISOString().slice(0, 10);

const RESOLUCION_DISPUTA_TEXTO: Record<
  NonNullable<Solicitud["resolucionDisputa"]>,
  string
> = {
  trabajador: "Disputa resuelta: pago liberado al trabajador",
  cliente: "Disputa resuelta: pago devuelto al cliente",
  mitad: "Disputa resuelta: pago dividido 50/50",
};

export const SolicitudDetailDialog = ({ solicitud, open, onOpenChange, onOfertaEnviada }: Props) => {
  const { toast } = useToast();
  const crearOferta = useOfertasStore((s) => s.crear);
  const eliminarSolicitud = useSolicitudesStore((s) => s.eliminar);
  const fetchArchivosPorObjeto = useSolicitudesStore((s) => s.fetchArchivosPorObjeto);
  const username = useAuthStore((s) => s.user?.username);
  const [showOferta, setShowOferta] = useState(false);
  const [monto, setMonto] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [fechaInicio, setFechaInicio] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [confirmEliminar, setConfirmEliminar] = useState(false);
  const [fotos, setFotos] = useState<ArchivoAdjunto[]>([]);

  const solicitudId = solicitud?.id;

  // `fotos` ya no viene embebida en la solicitud (ver spec migrar-evidencias-a-files):
  // se consulta on-demand vía GET /files?object=solicitud, igual que el resto de
  // evidencias ya migradas a este patrón.
  useEffect(() => {
    if (!open || !solicitudId) {
      setFotos([]);
      return;
    }
    fetchArchivosPorObjeto(solicitudId, "solicitud")
      .then((archivos) => setFotos(Array.isArray(archivos) ? archivos : []))
      .catch(() => setFotos([]));
  }, [open, solicitudId, fetchArchivosPorObjeto]);

  if (!solicitud) return null;

  const yaTieneOfertaPendiente = tieneOfertaPendiente(solicitud, username);
  const puedeEliminar =
    username === solicitud.clienteUsername &&
    !solicitud.trabajadorAsignado &&
    !solicitud.ofertas?.some((o) => o.estado === "aceptada");

  const resetAndClose = () => {
    setShowOferta(false);
    setMonto("");
    setMensaje("");
    setFechaInicio("");
    onOpenChange(false);
  };

  const handleEliminar = async () => {
    await eliminarSolicitud(solicitud.id);
    toast({ title: "Solicitud eliminada" });
    setConfirmEliminar(false);
    onOpenChange(false);
  };

  const enviarOferta = async () => {
    const valor = Number(monto);
    if (!valor || valor <= 0) {
      toast({
        title: "Monto inválido",
        description: "Ingresa un valor mayor a cero.",
        variant: "destructive",
      });
      return;
    }
    if (mensaje.trim().length < 10) {
      toast({
        title: "Mensaje muy corto",
        description: "Describe brevemente tu propuesta (mínimo 10 caracteres).",
        variant: "destructive",
      });
      return;
    }
    if (!fechaInicio || fechaInicio < hoyISO()) {
      toast({
        title: "Fecha de inicio inválida",
        description: "Indica cuándo iniciarías la obra (no puede ser una fecha pasada).",
        variant: "destructive",
      });
      return;
    }
    setEnviando(true);
    try {
      await crearOferta({
        solicitudId: solicitud.id,
        precio: valor,
        mensaje: mensaje.trim(),
        fechaInicio,
      });
      toast({
        title: "Oferta enviada",
        description: `Tu propuesta de ${formatCOP(valor)} fue enviada al cliente.`,
      });
      onOfertaEnviada?.(solicitud.id);
      resetAndClose();
    } catch (e) {
      toast({
        title: "No se pudo enviar la oferta",
        description: e instanceof ApiError ? e.message : "Error de conexión con el servidor",
        variant: "destructive",
      });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => (!v ? resetAndClose() : onOpenChange(v))}>
        <DialogContent className="max-w-xl p-0 gap-0 overflow-hidden h-[85vh] sm:h-auto sm:max-h-[90vh] grid grid-rows-[auto_1fr_auto]">
          <DialogHeader className="px-6 pt-6 pb-4 border-b shrink-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground uppercase tracking-wide font-medium">
                  {tipoLabel(solicitud.tipo)}
                </p>
                <DialogTitle className="text-xl mt-1">Detalle de la solicitud</DialogTitle>
                <DialogDescription className="mt-1">
                  {solicitud.estado === "publicado"
                    ? "Revisa la información completa antes de enviar tu oferta."
                    : "Información completa de la solicitud."}
                </DialogDescription>
              </div>
              <EstadoBadge estado={solicitud.estado} />
            </div>
          </DialogHeader>

          <ScrollArea className="min-h-0 px-6 py-4">
            <div className="space-y-5">
              <section>
                <h4 className="text-sm font-semibold mb-2">Descripción</h4>
                <p className="text-sm text-muted-foreground whitespace-pre-line">
                  {solicitud.descripcion}
                </p>
              </section>

              {solicitud.resolucionDisputa && (
                <p className="text-sm font-medium text-primary">
                  {RESOLUCION_DISPUTA_TEXTO[solicitud.resolucionDisputa]}
                </p>
              )}

              <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                    <DollarSign size={12} /> Presupuesto del cliente
                  </p>
                  <p className="text-lg font-bold text-primary mt-1">
                    {formatCOP(solicitud.presupuesto)}
                  </p>
                </div>
                <div className="rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                    <Calendar size={12} /> Publicado
                  </p>
                  <p className="text-sm font-medium mt-1">
                    {new Date(solicitud.createdAt).toLocaleDateString("es-CO", {
                      day: "2-digit",
                      month: "long",
                      year: "numeric",
                    })}
                  </p>
                </div>
              </section>

              <section className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                  <MapPin size={12} /> Ubicación
                </p>
                <p className="text-sm mt-1">{solicitud.ubicacion}</p>
              </section>

              <section className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                  <User size={12} /> Cliente
                </p>
                <p className="text-sm mt-1 font-medium">{solicitud.clienteNombre}</p>
              </section>

              {fotos.length > 0 && (
                <section>
                  <h4 className="text-sm font-semibold mb-2">Fotos</h4>
                  <div className="grid grid-cols-3 gap-2">
                    {fotos.map((foto, i) => (
                      <img
                        key={foto.id}
                        src={resolveFileUrl(foto.path.startsWith("/") ? foto.path : `/${foto.path}`)}
                        alt={`foto-${i}`}
                        className="w-full h-24 object-cover rounded-md border"
                      />
                    ))}
                  </div>
                </section>
              )}

              {!showOferta && yaTieneOfertaPendiente && solicitud.estado === "publicado" && (
                <p className="text-sm text-muted-foreground">
                  Ya tienes una oferta pendiente en esta solicitud.
                </p>
              )}

              {showOferta && (
                <section className="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-3">
                  <h4 className="text-sm font-semibold flex items-center gap-1.5">
                    <MessageSquare size={14} className="text-primary" />
                    Tu propuesta
                  </h4>
                  <div className="space-y-2">
                    <Label htmlFor="monto">Monto de tu oferta (COP)</Label>
                    <Input
                      id="monto"
                      type="number"
                      inputMode="numeric"
                      placeholder="Ej: 230000"
                      value={monto}
                      onChange={(e) => setMonto(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="fechaInicio">Fecha en que iniciarías la obra</Label>
                    <Input
                      id="fechaInicio"
                      type="date"
                      min={hoyISO()}
                      value={fechaInicio}
                      onChange={(e) => setFechaInicio(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <Label htmlFor="mensaje">Mensaje al cliente</Label>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground"
                            aria-label="Ayuda sobre el mensaje al cliente"
                          >
                            <Info size={13} />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs">
                          Especifica claramente si el precio incluye materiales o solo mano de obra.
                        </TooltipContent>
                      </Tooltip>
                    </div>
                    <Textarea
                      id="mensaje"
                      placeholder="Cuéntale tu experiencia, materiales incluidos, tiempo estimado..."
                      rows={4}
                      maxLength={500}
                      value={mensaje}
                      onChange={(e) => setMensaje(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground text-right">
                      {mensaje.length}/500
                    </p>
                  </div>
                </section>
              )}
            </div>
          </ScrollArea>

          <div className="px-6 py-4 border-t bg-muted/20 shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            {showOferta ? (
              <>
                <Button variant="outline" onClick={() => setShowOferta(false)}>
                  Cancelar
                </Button>
                <Button onClick={enviarOferta} disabled={enviando}>
                  <Send size={14} />
                  {enviando ? "Enviando..." : "Enviar oferta"}
                </Button>
              </>
            ) : (
              <>
                {puedeEliminar && (
                  <Button
                    variant="ghost"
                    onClick={() => setConfirmEliminar(true)}
                    className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
                  >
                    <Trash2 size={14} />
                    Eliminar solicitud
                  </Button>
                )}
                <Button variant="outline" onClick={resetAndClose}>
                  Cerrar
                </Button>
                {solicitud.estado === "publicado" && !yaTieneOfertaPendiente && (
                  <Button onClick={() => setShowOferta(true)}>
                    <DollarSign size={14} />
                    Enviar oferta de valor
                  </Button>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmEliminar} onOpenChange={setConfirmEliminar}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar esta solicitud?</AlertDialogTitle>
            <AlertDialogDescription>
              Si tiene ofertas pendientes, se eliminarán junto con la
              solicitud. Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleEliminar}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              Sí, eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
