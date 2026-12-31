import { useEffect, useMemo, useState } from "react";
import {
  LogOut,
  Plus,
  Search,
  MapPin,
  DollarSign,
  CheckCircle2,
  Send,
  UserCircle,
  Eye,
  Users,
  Clock,
  Camera,
  Briefcase,
  PenIcon,
  Flag,
  ShieldCheck,
  IdCard,
  XCircle,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SolicitudDetailDialog } from "@/components/SolicitudDetailDialog";
import { OfertasDialog } from "@/components/OfertasDialog";
import { RevisionTrabajoDialog } from "@/components/RevisionTrabajoDialog";
import { ProgresoTrabajoDialog } from "@/components/ProgresoTrabajoDialog";
import { EvidenciasUploadDialog } from "@/components/EvidenciasUploadDialog";
import { CalificacionDialog } from "@/components/CalificacionDialog";
import { CarnetTrabajadorDialog } from "@/components/CarnetTrabajadorDialog";
import { puedeVerCarnet } from "@/lib/carnet";
import { NotificacionesMenu } from "@/components/NotificacionesMenu";
import { MensajesMenu } from "@/components/MensajesMenu";
import { Badge } from "@/components/ui/badge";
import logo from "@/assets/obrared-logo.png";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { CancelarSolicitudDialog } from "@/components/CancelarSolicitudDialog";
import { RetornoPagoBoldDialog } from "@/components/RetornoPagoBoldDialog";
import { DatosCancelacion } from "@/components/DatosCancelacion";
import { useAuthStore } from "@/store/authStore";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import { EstadoBadge } from "@/components/EstadoBadge";
import { SolicitudForm } from "@/components/SolicitudForm";
import {
  TIPOS_TRABAJO,
  ESTADO_LABELS,
  type Solicitud,
  type SolicitudEstado,
} from "@/types/solicitud";
import { useToast } from "@/hooks/use-toast";
import { tieneOfertaPendiente } from "@/lib/ofertas";
import { hayPagoRetenido, puedeAbandonar, puedeCancelarCliente } from "@/lib/cancelacion";

const tipoLabel = (tipo: string) =>
  TIPOS_TRABAJO.find((t) => t.value === tipo)?.label ?? tipo;

const formatCOP = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

const SolicitudCard = ({
  s,
  action,
  secondaryAction,
  onVerMas,
  onVerOfertas,
  onCancelar,
  onAbandonar,
  ofertasCount,
  showCliente = false,
}: {
  s: Solicitud;
  action?: { label: string; onClick: () => void; icon?: React.ReactNode };
  secondaryAction?: {
    label: string;
    onClick: () => void;
    icon?: React.ReactNode;
  };
  onVerMas?: () => void;
  onVerOfertas?: () => void;
  onCancelar?: () => void;
  onAbandonar?: () => void;
  ofertasCount?: number;
  showCliente?: boolean;
}) => (
  <Card className="hover:shadow-elevated transition-shadow">
    <CardHeader className="pb-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground uppercase tracking-wide font-medium">
            {tipoLabel(s.tipo)}
          </p>
          {showCliente && (
            <p className="text-xs text-muted-foreground mt-0.5">
              Cliente:{" "}
              <span className="font-medium text-foreground">
                {s.clienteNombre}
              </span>
            </p>
          )}
          <CardTitle className="text-base mt-1 line-clamp-1">
            {s.descripcion}
          </CardTitle>
        </div>
        <div className="flex items-start gap-1 shrink-0">
          <EstadoBadge estado={s.estado} />
          {onCancelar && (
            <Button
              onClick={onCancelar}
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
              aria-label="Cancelar solicitud"
            >
              <XCircle size={14} />
            </Button>
          )}
        </div>
      </div>
    </CardHeader>
    <CardContent className="space-y-3">
      <DatosCancelacion solicitud={s} />
      <p className="text-sm text-muted-foreground line-clamp-2">
        {s.descripcion}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <span className="inline-flex items-center gap-1 text-foreground font-semibold">
          <DollarSign size={14} className="text-primary" />
          {formatCOP(s.presupuesto)}
        </span>
        <span className="inline-flex items-center gap-1 text-muted-foreground min-w-0 max-w-full">
          <MapPin size={14} className="shrink-0" />
          <span className="line-clamp-1">{s.ubicacion}</span>
        </span>
        {typeof ofertasCount === "number" && ofertasCount > 0 && (
          <Badge variant="secondary" className="gap-1">
            <Users size={12} />
            {ofertasCount} {ofertasCount === 1 ? "oferta" : "ofertas"}
          </Badge>
        )}
      </div>
      <div className="flex flex-col gap-2 mt-2">
        {onVerOfertas && (
          <Button onClick={onVerOfertas} className="w-full" size="sm">
            <Users size={14} />
            Ver ofertas {ofertasCount ? `(${ofertasCount})` : ""}
          </Button>
        )}
        {onVerMas && (
          <Button
            onClick={onVerMas}
            variant="outline"
            size="sm"
            className="w-full"
          >
            <Eye size={14} />
            Ver más información
          </Button>
        )}
        {action && (
          <Button
            onClick={action.onClick}
            className="w-full"
            size="sm"
            variant={onVerOfertas ? "outline" : "default"}
          >
            {action.icon}
            {action.label}
          </Button>
        )}
        {secondaryAction && (
          <Button
            onClick={secondaryAction.onClick}
            variant="outline"
            size="sm"
            className="w-full"
          >
            {secondaryAction.icon}
            {secondaryAction.label}
          </Button>
        )}
        {onAbandonar && (
          <Button
            onClick={onAbandonar}
            variant="ghost"
            size="sm"
            className="w-full text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
          >
            Abandonar trabajo
          </Button>
        )}
      </div>
    </CardContent>
  </Card>
);

const Dashboard = () => {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const solicitudes = useSolicitudesStore((s) => s.solicitudes);
  const fetchAllSolicitudes = useSolicitudesStore((s) => s.fetchAll);
  const porUsuario = useSolicitudesStore((s) => s.porUsuario);
  const publicar = useSolicitudesStore((s) => s.publicar);
  const aprobar = useSolicitudesStore((s) => s.aprobar);
  const navigate = useNavigate();
  const { toast } = useToast();
  const [openForm, setOpenForm] = useState(false);
  const [vistaTrabajador, setVistaTrabajador] = useState<"disponibles" | "historial">(
    "disponibles"
  );
  const [filter, setFilter] = useState<SolicitudEstado | "todas">("todas");
  const [tipoFilter, setTipoFilter] = useState<string>("todas");
  const [search, setSearch] = useState("");
  const [detalle, setDetalle] = useState<Solicitud | null>(null);
  const [ofertasOf, setOfertasOf] = useState<Solicitud | null>(null);
  const [revisionOfId, setRevisionOfId] = useState<string | null>(null);
  const revisionOf = solicitudes.find((s) => s.id === revisionOfId) ?? null;
  const [progresoOf, setProgresoOf] = useState<Solicitud | null>(null);
  const [evidenciasOfId, setEvidenciasOfId] = useState<string | null>(null);
  const evidenciasOf = solicitudes.find((s) => s.id === evidenciasOfId) ?? null;
  const [calificarOf, setCalificarOf] = useState<Solicitud | null>(null);
  const [solicitud, setSolicitud] = useState<Solicitud | null>(null);
  const [carnetOf, setCarnetOf] = useState<Solicitud | null>(null);
  const [cancelarOf, setCancelarOf] = useState<Solicitud | null>(null);
  const [abandonarOf, setAbandonarOf] = useState<Solicitud | null>(null);

  useEffect(() => {
    fetchAllSolicitudes();
  }, [fetchAllSolicitudes]);

  const handleOfertaEnviada = () => {
    setDetalle(null);
  };

  const handleActualizar = (s: Solicitud) => {
    setSolicitud(s);
    setOpenForm(true);
  };

  // Al cerrar se limpia la solicitud en edición: "Nueva solicitud" siempre
  // abre un formulario vacío que crea.
  const handleFormOpenChange = (v: boolean) => {
    setOpenForm(v);
    if (!v) setSolicitud(null);
  };

  const isCliente = user?.role === "cliente";
  const isTrabajador = user?.role === "trabajador";
  const isAdmin = user?.role === "admin";
  const username = user?.username ?? "";

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  const finalizar = async (s: Solicitud) => {
    await aprobar(s.id);
    toast({
      title: "Pago liberado al trabajador",
      description: "El trabajo se marcó como completado. Califica el servicio.",
    });
    setRevisionOfId(null);
    setCalificarOf({ ...s, estado: "finalizado" });
  };

  // ids de solicitudes a las que el trabajador actual ya envió una oferta
  // pendiente (una rechazada no bloquea reofertar)
  const misOfertasSolicitudIds = useMemo(() => {
    if (!isTrabajador) return [];
    return solicitudes
      .filter((s) => tieneOfertaPendiente(s, username))
      .map((s) => s.id);
  }, [isTrabajador, solicitudes, username]);

  // Trabajador: el backend ya devuelve solo lo visible (feed publicado +
  // asignadas + historial donde ofertó). "Disponibles" = publicadas sin oferta
  // pendiente propia + sus trabajos asignados; el resto es historial de solo
  // lectura (sin duplicar entre ambas listas).
  const { disponiblesTrabajador, historialTrabajador } = useMemo(() => {
    if (!isTrabajador) return { disponiblesTrabajador: [], historialTrabajador: [] };
    const disponibles: Solicitud[] = [];
    const historial: Solicitud[] = [];
    for (const s of solicitudes) {
      const esDisponible =
        (s.estado === "publicado" && !misOfertasSolicitudIds.includes(s.id)) ||
        (s.trabajadorAsignado === username && s.estado !== "borrador");
      (esDisponible ? disponibles : historial).push(s);
    }
    return { disponiblesTrabajador: disponibles, historialTrabajador: historial };
  }, [isTrabajador, solicitudes, username, misOfertasSolicitudIds]);

  const enHistorial = isTrabajador && vistaTrabajador === "historial";

  const baseList = useMemo(() => {
    if (!user) return [];
    if (isCliente) return porUsuario(username);
    if (isTrabajador) {
      return vistaTrabajador === "historial"
        ? historialTrabajador
        : disponiblesTrabajador;
    }
    return solicitudes;
  }, [
    user,
    isCliente,
    isTrabajador,
    porUsuario,
    solicitudes,
    username,
    vistaTrabajador,
    disponiblesTrabajador,
    historialTrabajador,
  ]);

  const filtered = useMemo(() => {
    return baseList.filter((s) => {
      const matchEstado = filter === "todas" || s.estado === filter;
      const matchTipo = tipoFilter === "todas" || s.tipo === tipoFilter;
      const q = search.trim().toLowerCase();
      const matchSearch =
        !q ||
        s.descripcion.toLowerCase().includes(q) ||
        tipoLabel(s.tipo).toLowerCase().includes(q);
      return matchEstado && matchTipo && matchSearch;
    });
  }, [baseList, filter, tipoFilter, search]);

  const stats: Record<SolicitudEstado, number> = {
    borrador: baseList.filter((s) => s.estado === "borrador").length,
    publicado: baseList.filter((s) => s.estado === "publicado").length,
    ejecucion: baseList.filter((s) => s.estado === "ejecucion").length,
    revision: baseList.filter((s) => s.estado === "revision").length,
    corrigiendo: baseList.filter((s) => s.estado === "corrigiendo").length,
    disputa: baseList.filter((s) => s.estado === "disputa").length,
    finalizado: baseList.filter((s) => s.estado === "finalizado").length,
    cancelado: baseList.filter((s) => s.estado === "cancelado").length,
  };

  if (!user) {
    return <div />;
  }

  return (
    <div className="min-h-screen bg-gradient-hero">
      {/* Header */}
      <header className="bg-card border-b border-border sticky top-0 z-40">
        <div className="container mx-auto flex items-center justify-between h-16 px-4">
          <button
            onClick={() => navigate("/")}
            className="flex items-center gap-2"
          >
            <img
              src={logo}
              alt="ObraRed"
              className="w-9 h-9 rounded-lg object-cover"
            />
            <span className="text-lg font-bold">
              Obra<span className="text-primary">Red</span>
            </span>
          </button>
          <div className="flex items-center gap-2">
            <NotificacionesMenu />
            <MensajesMenu />
            <button
              onClick={() => navigate("/perfil")}
              className="hidden sm:flex flex-col items-end text-right hover:opacity-80 transition-opacity"
            >
              <span className="text-sm font-medium leading-tight">
                {user.name}
              </span>
              <span className="text-xs text-muted-foreground capitalize">
                {user.role}
              </span>
            </button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate("/perfil")}
            >
              <UserCircle size={16} />
              <span className="hidden sm:inline">Mi perfil</span>
            </Button>
            <Button variant="ghost" size="sm" onClick={handleLogout}>
              <LogOut size={16} />
              <span className="hidden sm:inline">Salir</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6 md:py-10 space-y-6">
        {isAdmin ? (
          <Card className="max-w-xl mx-auto shadow-elevated">
            <CardContent className="py-12 text-center space-y-4">
              <div className="mx-auto h-14 w-14 rounded-full bg-primary/10 text-primary flex items-center justify-center">
                <ShieldCheck size={28} />
              </div>
              <div>
                <h1 className="text-xl font-bold">Panel de administrador</h1>
                <p className="text-muted-foreground text-sm mt-1">
                  Revisa la trazabilidad completa de cualquier solicitud, media en disputas por
                  chat y resuélvelas.
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 justify-center">
                <Button size="lg" onClick={() => navigate("/admin/solicitudes")}>
                  Ir al panel de solicitudes
                </Button>
                <Button size="lg" variant="outline" onClick={() => navigate("/admin/pagos")}>
                  Pagos sin confirmar
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
        {/* Title + CTA */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold">
              {isCliente
                ? "Mis solicitudes"
                : isTrabajador
                ? "Trabajos disponibles"
                : "Todas las solicitudes"}
            </h1>
            <p className="text-muted-foreground text-sm mt-1">
              {isCliente
                ? "Publica trabajos y recibe ofertas de profesionales verificados."
                : isTrabajador
                ? "Encuentra trabajos publicados por clientes y envía tu oferta."
                : "Vista global de todas las solicitudes en la plataforma."}
            </p>
          </div>

          {isCliente && (
            <Dialog open={openForm} onOpenChange={handleFormOpenChange}>
              <DialogTrigger asChild>
                <Button size="lg" className="shadow-elevated">
                  <Plus size={18} />
                  Nueva solicitud
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>
                    {solicitud ? "Editar solicitud" : "Nueva solicitud"}
                  </DialogTitle>
                  <DialogDescription>
                    {solicitud
                      ? "Actualiza los datos de tu solicitud."
                      : "Completa los datos. Puedes guardar como borrador o publicar de inmediato."}
                  </DialogDescription>
                </DialogHeader>
                <SolicitudForm
                  key={solicitud?.id ?? "nueva"}
                  onClose={() => handleFormOpenChange(false)}
                  solicitud={solicitud}
                />
              </DialogContent>
            </Dialog>
          )}
        </div>

        {isTrabajador && (
          <Tabs
            value={vistaTrabajador}
            onValueChange={(v) => {
              setVistaTrabajador(v as "disponibles" | "historial");
              setFilter("todas");
            }}
          >
            <TabsList>
              <TabsTrigger value="disponibles">Disponibles y mis trabajos</TabsTrigger>
              <TabsTrigger value="historial">Historial de ofertas</TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
          {(Object.keys(stats) as SolicitudEstado[]).map((e) => (
            <Card key={e} className="shadow-soft">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground uppercase tracking-wide">
                  {ESTADO_LABELS[e]}
                </p>
                <p className="text-2xl font-bold mt-1">{stats[e]}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Filters */}
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search
              size={18}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              placeholder="Buscar por descripción o tipo..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-10 h-11"
            />
          </div>
          <Tabs
            value={filter}
            onValueChange={(v) => setFilter(v as SolicitudEstado | "todas")}
          >
            <TabsList className="grid grid-cols-4 sm:grid-cols-8 w-full md:w-auto">
              <TabsTrigger value="todas">Todas</TabsTrigger>
              <TabsTrigger value="borrador">Borr.</TabsTrigger>
              <TabsTrigger value="publicado">Public.</TabsTrigger>
              <TabsTrigger value="ejecucion">Ejec.</TabsTrigger>
              <TabsTrigger value="revision">Revis.</TabsTrigger>
              <TabsTrigger value="corrigiendo">Correc.</TabsTrigger>
              <TabsTrigger value="finalizado">Final.</TabsTrigger>
              <TabsTrigger value="cancelado">Canc.</TabsTrigger>
            </TabsList>
            <TabsContent value={filter} />
          </Tabs>
          {isTrabajador && (
            <Select value={tipoFilter} onValueChange={setTipoFilter}>
              <SelectTrigger className="h-11 w-full md:w-56">
                <Briefcase size={16} className="text-muted-foreground" />
                <SelectValue placeholder="Especialidad" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todas">Todas las especialidades</SelectItem>
                {TIPOS_TRABAJO.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* List */}
        {filtered.length === 0 ? (
          <Card>
            <CardContent className="py-16 text-center">
              <p className="text-muted-foreground">
                No hay solicitudes que coincidan.
              </p>
              {isCliente && (
                <Button className="mt-4" onClick={() => setOpenForm(true)}>
                  <Plus size={16} />
                  Crear primera solicitud
                </Button>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((s) => {
              let action: Parameters<typeof SolicitudCard>[0]["action"];
              let secondaryAction: Parameters<
                typeof SolicitudCard
              >[0]["secondaryAction"];

              if (enHistorial) {
                // Historial de solo lectura: sin acciones.
              } else if (
                isTrabajador &&
                (s.estado === "ejecucion" || s.estado === "corrigiendo")
              ) {
                action = {
                  label:
                    s.estado === "corrigiendo" ? "Corregir y reenviar" : "Subir evidencias",
                  onClick: () => setEvidenciasOfId(s.id),
                  icon: <Camera size={14} />,
                };
              } else if (isTrabajador && s.estado === "disputa") {
                action = {
                  label: "Subir evidencia de disputa",
                  onClick: () => setEvidenciasOfId(s.id),
                  icon: <Flag size={14} />,
                };
              } else if (
                isCliente &&
                (s.estado === "ejecucion" || s.estado === "corrigiendo")
              ) {
                action = {
                  label: "Ver progreso",
                  onClick: () => setProgresoOf(s),
                  icon: <Clock size={14} />,
                };
              } else if (isCliente && s.estado === "disputa") {
                action = {
                  label: "Ver disputa",
                  onClick: () => setProgresoOf(s),
                  icon: <Flag size={14} />,
                };
              } else if (isCliente && s.estado === "revision") {
                action = {
                  label: "Revisar y aprobar trabajo",
                  onClick: () => setRevisionOfId(s.id),
                  icon: <CheckCircle2 size={14} />,
                };
                secondaryAction = {
                  label: "Ver progreso",
                  onClick: () => setProgresoOf(s),
                  icon: <Clock size={14} />,
                };
              } else if (
                isCliente &&
                s.estado === "publicado" &&
                (s.ofertas?.length ?? 0) === 0
              ) {
                action = {
                  label: "Actualizar",
                  onClick: () => handleActualizar(s),
                  icon: <PenIcon size={14} />,
                };
              } else if (isCliente && s.estado === "borrador") {
                action = {
                  label: "Publicar ahora",
                  onClick: () => {
                    publicar(s.id);
                    toast({ title: "Solicitud publicada" });
                  },
                  icon: <Send size={14} />,
                };
                secondaryAction = {
                  label: "Actualizar",
                  onClick: () => handleActualizar(s),
                  icon: <PenIcon size={14} />,
                };
              } else if (isCliente && s.estado === "finalizado") {
                action = {
                  label: "Calificar servicio",
                  onClick: () => setCalificarOf(s),
                  icon: <CheckCircle2 size={14} />,
                };
              }

              // "Ver carnet" para el trabajador asignado, en cualquier estado
              // activo (ejecucion/revision/corrigiendo/disputa) que no tenga
              // ya ocupados ambos slots de acción de la tarjeta.
              if (
                !enHistorial &&
                isTrabajador &&
                s.trabajadorAsignado === username &&
                puedeVerCarnet(s)
              ) {
                const verCarnetAction = {
                  label: "Ver carnet",
                  onClick: () => setCarnetOf(s),
                  icon: <IdCard size={14} />,
                };
                if (!secondaryAction) secondaryAction = verCarnetAction;
                else if (!action) action = verCarnetAction;
              }

              const ofertasCount =
                isCliente &&
                (s.estado === "publicado" || s.estado === "ejecucion")
                  ? s.ofertas?.filter((o) => o.estado !== "abandonada").length
                  : undefined;

              return (
                <SolicitudCard
                  key={s.id}
                  s={s}
                  action={action}
                  secondaryAction={secondaryAction}
                  showCliente={!isCliente}
                  onVerMas={() => setDetalle(s)}
                  onVerOfertas={
                    isCliente && s.estado === "publicado"
                      ? () => setOfertasOf(s)
                      : undefined
                  }
                  onCancelar={
                    isCliente && puedeCancelarCliente(s, username)
                      ? () => setCancelarOf(s)
                      : undefined
                  }
                  onAbandonar={
                    isTrabajador && !enHistorial && puedeAbandonar(s, username)
                      ? () => setAbandonarOf(s)
                      : undefined
                  }
                  ofertasCount={ofertasCount}
                />
              );
            })}
          </div>
        )}
          </>
        )}
      </main>

      <SolicitudDetailDialog
        solicitud={detalle}
        open={!!detalle}
        onOpenChange={(v) => !v && setDetalle(null)}
        onOfertaEnviada={handleOfertaEnviada}
      />
      <OfertasDialog
        solicitud={ofertasOf}
        open={!!ofertasOf}
        onOpenChange={(v) => !v && setOfertasOf(null)}
        onAceptar={() => fetchAllSolicitudes()}
      />
      <RevisionTrabajoDialog
        solicitud={revisionOf}
        open={!!revisionOfId}
        onOpenChange={(v) => !v && setRevisionOfId(null)}
        onAprobar={() => revisionOf && finalizar(revisionOf)}
      />
      <ProgresoTrabajoDialog
        solicitud={progresoOf}
        open={!!progresoOf}
        onOpenChange={(v) => !v && setProgresoOf(null)}
        onAbrirEvidenciaDisputa={(id) => {
          setProgresoOf(null);
          setEvidenciasOfId(id);
        }}
      />
      <EvidenciasUploadDialog
        solicitud={evidenciasOf}
        open={!!evidenciasOfId}
        onOpenChange={(v) => !v && setEvidenciasOfId(null)}
      />
      <CalificacionDialog
        solicitud={calificarOf}
        open={!!calificarOf}
        onOpenChange={(v) => !v && setCalificarOf(null)}
      />
      <CarnetTrabajadorDialog
        solicitud={carnetOf}
        trabajadorUsername={carnetOf?.trabajadorAsignado ?? null}
        open={!!carnetOf}
        onOpenChange={(v) => !v && setCarnetOf(null)}
      />

      <CancelarSolicitudDialog
        solicitudId={cancelarOf?.id ?? null}
        open={!!cancelarOf}
        onOpenChange={(v) => !v && setCancelarOf(null)}
        modo="cancelar"
        hayPago={!!cancelarOf && hayPagoRetenido(cancelarOf)}
      />
      <CancelarSolicitudDialog
        solicitudId={abandonarOf?.id ?? null}
        open={!!abandonarOf}
        onOpenChange={(v) => !v && setAbandonarOf(null)}
        modo="abandonar"
        hayPago
      />

      <RetornoPagoBoldDialog onAprobado={() => fetchAllSolicitudes()} />
    </div>
  );
};

export default Dashboard;
