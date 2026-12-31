import { useEffect, useState } from "react";
import { useEventoRealtime } from "@/hooks/useRealtime";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  DollarSign,
  MapPin,
  MessageCircle,
  ShieldCheck,
  Star,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EstadoBadge } from "@/components/EstadoBadge";
import { EvidenciasReadOnly } from "@/components/EvidenciasReadOnly";
import { ChatSolicitudDialog } from "@/components/ChatSolicitudDialog";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import { useOfertasStore } from "@/store/ofertasStore";
import { usePagosStore, type PagoDeSolicitudAdmin } from "@/store/pagosStore";
import { useMensajesStore, type Mensaje } from "@/store/mensajesStore";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/apiClient";
import { CancelarSolicitudDialog } from "@/components/CancelarSolicitudDialog";
import { DatosCancelacion } from "@/components/DatosCancelacion";
import { IntentosAbandonados } from "@/components/IntentosAbandonados";
import { RESULTADO_CONCILIACION_LABELS } from "@/lib/conciliacion";
import { hayPagoRetenido, puedeCancelarAdmin } from "@/lib/cancelacion";
import { TIPOS_TRABAJO } from "@/types/solicitud";
import type { Oferta } from "@/lib/ofertas";

const EMPTY_OFERTAS: Oferta[] = [];
const EMPTY_MENSAJES: Mensaje[] = [];

const tipoLabel = (tipo: string) =>
  TIPOS_TRABAJO.find((t) => t.value === tipo)?.label ?? tipo;

const formatCOP = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

const OFERTA_ESTADO_VARIANT: Record<Oferta["estado"], "default" | "secondary" | "outline"> = {
  aceptada: "default",
  pendiente: "secondary",
  rechazada: "outline",
  abandonada: "outline",
};

const OfertaResumen = ({ oferta }: { oferta: Oferta }) => (
  <div className="rounded-lg border p-3 flex items-start justify-between gap-3">
    <div className="min-w-0">
      <p className="font-medium text-sm truncate">
        {oferta.nombre} <span className="text-muted-foreground">({oferta.trabajadorUsername})</span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">{formatCOP(oferta.precio)}</span>
        <span className="inline-flex items-center gap-1">
          <Star size={11} className="fill-yellow-400 text-yellow-400" />
          {oferta.calificacion.toFixed(1)}
        </span>
        {oferta.verificado && (
          <span className="inline-flex items-center gap-1 text-emerald-600 font-medium">
            <ShieldCheck size={11} /> Verificado
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mt-1.5 line-clamp-2">"{oferta.mensaje}"</p>
    </div>
    <Badge variant={OFERTA_ESTADO_VARIANT[oferta.estado]} className="shrink-0 capitalize">
      {oferta.estado}
    </Badge>
  </div>
);

const AdminSolicitudDetail = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();

  const solicitud = useSolicitudesStore((s) => s.solicitudes.find((sol) => sol.id === id));
  const fetchOne = useSolicitudesStore((s) => s.fetchOne);
  const resolverDisputa = useSolicitudesStore((s) => s.resolverDisputa);

  const ofertas = useOfertasStore((s) => (id ? s.bySolicitud[id] ?? EMPTY_OFERTAS : EMPTY_OFERTAS));
  const fetchOfertas = useOfertasStore((s) => s.fetchBySolicitud);

  const mensajes = useMensajesStore((s) => (id ? s.bySolicitud[id] ?? EMPTY_MENSAJES : EMPTY_MENSAJES));
  const fetchMensajes = useMensajesStore((s) => s.fetchBySolicitud);

  const fetchPagoAdmin = usePagosStore((s) => s.fetchPagoDeSolicitudAdmin);
  const [pago, setPago] = useState<PagoDeSolicitudAdmin | null>(null);
  const [pagoCargado, setPagoCargado] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [noEncontrada, setNoEncontrada] = useState(false);
  const [resolviendo, setResolviendo] = useState(false);
  const [chatAbierto, setChatAbierto] = useState(false);
  const [cancelando, setCancelando] = useState(false);

  useEffect(() => {
    if (!id) return;
    setCargando(true);
    setNoEncontrada(false);
    Promise.all([fetchOne(id), fetchOfertas(id), fetchMensajes(id)])
      .catch(() => setNoEncontrada(true))
      .finally(() => setCargando(false));
  }, [id, fetchOne, fetchOfertas, fetchMensajes]);

  useEffect(() => {
    if (!id) return;
    setPagoCargado(false);
    fetchPagoAdmin(id)
      .then((p) => setPago(p ?? null))
      .catch(() => setPago(null))
      .finally(() => setPagoCargado(true));
  }, [id, fetchPagoAdmin]);

  // Refresco silencioso (sin spinner) por señales en tiempo real de esta solicitud.
  useEventoRealtime("solicitud:actualizada", (p) => {
    if (!id || p.solicitudId !== id) return;
    Promise.all([fetchOne(id), fetchOfertas(id)]).catch(() => {});
    fetchPagoAdmin(id).then((x) => setPago(x ?? null)).catch(() => {});
  });
  useEventoRealtime("pago:estado", (p) => {
    if (!id || p.solicitudId !== id) return;
    fetchPagoAdmin(id).then((x) => setPago(x ?? null)).catch(() => {});
  });

  const handleResolver = async (
    resolucion: "reanudar" | "trabajador" | "cliente" | "mitad"
  ) => {
    if (!id) return;
    setResolviendo(true);
    try {
      await resolverDisputa(id, resolucion);
      const titulos: Record<typeof resolucion, string> = {
        reanudar: "Trabajo reanudado",
        trabajador: "Pago liberado al trabajador",
        cliente: "Pago devuelto al cliente",
        mitad: "Pago dividido 50/50",
      };
      const descripciones: Record<typeof resolucion, string> = {
        reanudar: "Se notificó a ambas partes que el trabajo continúa en ejecución.",
        trabajador: "Se notificó a ambas partes que el pago se liberó al trabajador.",
        cliente: "Se notificó a ambas partes que el pago se devolvió al cliente.",
        mitad: "Se notificó a ambas partes que el pago se dividió 50/50.",
      };
      toast({
        title: titulos[resolucion],
        description: descripciones[resolucion],
      });
    } catch (e) {
      toast({
        title: "No se pudo resolver la disputa",
        description: e instanceof ApiError ? e.message : "Error de conexión con el servidor",
        variant: "destructive",
      });
    } finally {
      setResolviendo(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-hero">
      <header className="bg-card border-b border-border sticky top-0 z-40">
        <div className="container mx-auto flex items-center gap-3 h-16 px-4">
          <Button variant="ghost" size="sm" onClick={() => navigate("/admin/solicitudes")}>
            <ArrowLeft size={16} />
            Volver
          </Button>
          <span className="text-lg font-bold">
            Panel de <span className="text-primary">administrador</span>
          </span>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6 md:py-10 space-y-4 max-w-3xl">
        {cargando ? (
          <Card>
            <CardContent className="py-16 text-center text-muted-foreground">
              Cargando solicitud...
            </CardContent>
          </Card>
        ) : noEncontrada || !solicitud ? (
          <Card>
            <CardContent className="py-16 text-center text-muted-foreground">
              No se encontró esta solicitud.
            </CardContent>
          </Card>
        ) : (
          <>
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs text-muted-foreground uppercase tracking-wide font-medium">
                      {tipoLabel(solicitud.tipo)}
                    </p>
                    <CardTitle className="text-lg mt-1">{solicitud.descripcion}</CardTitle>
                  </div>
                  <EstadoBadge estado={solicitud.estado} />
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <DollarSign size={14} className="text-primary" />
                    {formatCOP(solicitud.presupuesto)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <MapPin size={14} />
                    {solicitud.ubicacion}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
                  <div className="rounded-lg bg-muted/40 p-3">
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Cliente</p>
                    <p className="font-medium mt-0.5">
                      {solicitud.clienteNombre}{" "}
                      <span className="text-muted-foreground">({solicitud.clienteUsername})</span>
                    </p>
                  </div>
                  <div className="rounded-lg bg-muted/40 p-3">
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Trabajador</p>
                    <p className="font-medium mt-0.5">
                      {solicitud.trabajadorAsignado ?? "Sin asignar"}
                    </p>
                  </div>
                </div>

                <DatosCancelacion solicitud={solicitud} />

                {pagoCargado && (
                  <div className="rounded-lg border p-4 space-y-1 text-sm" data-testid="pago-desglose">
                    <p className="text-sm font-semibold">Pago</p>
                    {pago ? (
                      <>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Precio base</span>
                          <span>{formatCOP(pago.montoBase)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Tarifa de servicio</span>
                          <span>{formatCOP(pago.tarifaServicio)}</span>
                        </div>
                        <div className="flex justify-between font-semibold">
                          <span>Total</span>
                          <span>{formatCOP(pago.monto)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Estado del pago</span>
                          <span data-testid="pago-estado">{pago.estado}</span>
                        </div>
                        {pago.estado === "conciliado" && (
                          <div className="mt-2 border-t pt-2 space-y-1" data-testid="pago-conciliacion">
                            <p className="font-semibold">
                              Conciliación: {pago.resultadoConciliacion ? RESULTADO_CONCILIACION_LABELS[pago.resultadoConciliacion] ?? pago.resultadoConciliacion : "—"}
                            </p>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Devuelto al cliente</span>
                              <span>{formatCOP(pago.montoDevueltoCliente ?? 0)}</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Pagado al trabajador</span>
                              <span>{formatCOP(pago.montoPagadoTrabajador ?? 0)}</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Retenido por ObraRed</span>
                              <span>{formatCOP(pago.montoRetenidoObraRed ?? 0)}</span>
                            </div>
                            <p className="text-muted-foreground">
                              Por {pago.conciliadoPor ?? "—"}
                              {pago.conciliadoEn ? ` el ${new Date(pago.conciliadoEn).toLocaleString("es-CO")}` : ""}
                            </p>
                            {pago.referenciaConciliacion && <p>Referencia: {pago.referenciaConciliacion}</p>}
                            {pago.notaConciliacion && <p>Nota: {pago.notaConciliacion}</p>}
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="text-muted-foreground">Sin pago registrado</p>
                    )}
                  </div>
                )}

                {puedeCancelarAdmin(solicitud) && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive border-destructive/40"
                    onClick={() => setCancelando(true)}
                  >
                    Cancelar solicitud
                  </Button>
                )}

                {solicitud.estado === "disputa" && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 space-y-3">
                    <p className="text-sm font-semibold text-destructive">Resolver disputa</p>
                    <p className="text-xs text-muted-foreground">
                      Elige uno de los cuatro desenlaces. Ambas partes serán notificadas.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleResolver("reanudar")}
                        disabled={resolviendo}
                      >
                        Reanudar trabajo
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleResolver("trabajador")}
                        disabled={resolviendo}
                      >
                        Pagar 100% al trabajador
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleResolver("cliente")}
                        disabled={resolviendo}
                      >
                        Devolver 100% al cliente
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleResolver("mitad")}
                        disabled={resolviendo}
                      >
                        Dividir 50/50
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  Ofertas {ofertas.length > 0 ? `(${ofertas.length})` : ""}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {ofertas.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Esta solicitud no tiene ofertas.</p>
                ) : (
                  ofertas.map((o) => <OfertaResumen key={o.id} oferta={o} />)
                )}
              </CardContent>
            </Card>

            {ofertas.some((o) => o.estado === "abandonada") && (
              <Card>
                <CardContent className="pt-6">
                  <IntentosAbandonados ofertas={ofertas} />
                </CardContent>
              </Card>
            )}

            <CancelarSolicitudDialog
              solicitudId={solicitud.id}
              open={cancelando}
              onOpenChange={setCancelando}
              modo="cancelar"
              hayPago={hayPagoRetenido(solicitud)}
              onCompletado={(resultado) => {
                // 204: la solicitud desapareció de la lista (borrado/soft delete).
                if (!resultado) navigate("/admin/solicitudes");
              }}
            />

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Evidencia</CardTitle>
              </CardHeader>
              <CardContent>
                <EvidenciasReadOnly solicitudId={solicitud.id} estado={solicitud.estado} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  Chat {mensajes.length > 0 ? `(${mensajes.length} mensajes)` : ""}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Button variant="outline" onClick={() => setChatAbierto(true)}>
                  <MessageCircle size={14} />
                  Ver conversación
                </Button>
              </CardContent>
            </Card>

            <ChatSolicitudDialog
              solicitudId={solicitud.id}
              open={chatAbierto}
              onOpenChange={setChatAbierto}
              estado={solicitud.estado}
            />
          </>
        )}
      </main>
    </div>
  );
};

export default AdminSolicitudDetail;
