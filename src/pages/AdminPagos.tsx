import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConciliarPagoDialog } from "@/components/ConciliarPagoDialog";
import { ConsultaBoldPago } from "@/components/ConsultaBoldPago";
import { COBRO_LABELS, etiquetaOrigen, lineasContexto } from "@/lib/conciliacion";
import { useEventoRealtime } from "@/hooks/useRealtime";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/apiClient";
import {
  usePagosStore,
  type PagoEstado,
  type PagoPorConciliar,
  type PagoPorResolver,
  type ResultadoManual,
} from "@/store/pagosStore";

const formatCOP = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

const METODO_LABELS: Record<PagoPorResolver["metodo"], string> = {
  api_pagos_en_linea: "API Pagos en Línea",
  boton: "Botón de pagos",
};

const ESTADO_LABELS: Partial<Record<PagoEstado, string>> = {
  sin_confirmar: "Sin confirmar",
  pendiente: "Pendiente",
};

const antiguedad = (createdAt: string): string => {
  const minutos = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000));
  if (minutos < 60) return `${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `${horas} h ${minutos % 60} min`;
  const dias = Math.floor(horas / 24);
  return `${dias} d ${horas % 24} h`;
};

const CONSECUENCIA: Record<ResultadoManual, string> = {
  aprobado:
    "Se aceptará la oferta y la solicitud pasará a ejecución, igual que si Bold hubiera confirmado el cobro.",
  rechazado:
    "El pago quedará rechazado y la oferta no se aceptará; el cliente será notificado.",
};

const AdminPagos = () => {
  const navigate = useNavigate();
  const { toast } = useToast();
  const fetchPorResolver = usePagosStore((s) => s.fetchPorResolver);
  const resolverManual = usePagosStore((s) => s.resolverManual);
  const fetchPorConciliar = usePagosStore((s) => s.fetchPorConciliar);

  const [pagos, setPagos] = useState<PagoPorResolver[]>([]);
  const [cargando, setCargando] = useState(true);
  const [pendiente, setPendiente] = useState<{ pago: PagoPorResolver; resultado: ResultadoManual } | null>(null);
  const [resolviendo, setResolviendo] = useState(false);
  const [porConciliar, setPorConciliar] = useState<PagoPorConciliar[]>([]);
  const [cargandoConciliar, setCargandoConciliar] = useState(true);
  const [conciliando, setConciliando] = useState<PagoPorConciliar | null>(null);
  // Sugerencia de Bold por pago (botón "Obtener datos de Bold"): solo resalta
  // la acción que coincide, nunca la aplica.
  const [sugerencias, setSugerencias] = useState<Record<string, ResultadoManual | null>>({});

  const cargar = useCallback(async () => {
    try {
      setPagos(await fetchPorResolver());
    } catch (err) {
      toast({
        title: "No se pudo cargar la lista de pagos",
        description: err instanceof ApiError ? err.message : undefined,
        variant: "destructive",
      });
    } finally {
      setCargando(false);
    }
  }, [fetchPorResolver, toast]);

  const cargarPorConciliar = useCallback(async () => {
    try {
      setPorConciliar(await fetchPorConciliar());
    } catch (err) {
      toast({
        title: "No se pudo cargar la lista por conciliar",
        description: err instanceof ApiError ? err.message : undefined,
        variant: "destructive",
      });
    } finally {
      setCargandoConciliar(false);
    }
  }, [fetchPorConciliar, toast]);

  useEffect(() => {
    cargar();
    cargarPorConciliar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresco silencioso por las señales globales de admin (sin spinner).
  useEventoRealtime("pago:estado", () => {
    cargar();
    cargarPorConciliar();
  });
  useEventoRealtime("solicitud:actualizada", () => {
    cargar();
    cargarPorConciliar();
  });

  const confirmar = async () => {
    if (!pendiente || resolviendo) return;
    const { pago, resultado } = pendiente;
    setResolviendo(true);
    try {
      const actualizado = await resolverManual(pago.id, resultado);
      if (actualizado.estado === "pendiente_reconciliacion_manual") {
        toast({
          title: "Pago marcado, pero requiere reconciliación manual",
          description:
            "No se pudo aceptar la oferta (por ejemplo, expiró). Revisa el caso y, si Bold cobró, gestiona la devolución en el panel de Bold.",
          variant: "destructive",
        });
      } else {
        toast({
          title: "Pago resuelto",
          description: `Estado resultante: ${actualizado.estado}.`,
        });
      }
    } catch (err) {
      toast({
        title: "No se pudo resolver el pago",
        description: err instanceof ApiError ? err.message : "Intenta de nuevo.",
        variant: "destructive",
      });
    } finally {
      setResolviendo(false);
      setPendiente(null);
      await Promise.all([cargar(), cargarPorConciliar()]);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-hero">
      <header className="bg-card border-b border-border sticky top-0 z-40">
        <div className="container mx-auto flex items-center gap-3 h-16 px-4">
          <Button variant="ghost" size="sm" onClick={() => navigate("/dashboard")}>
            <ArrowLeft size={16} />
            Volver
          </Button>
          <span className="text-lg font-bold">
            Panel de <span className="text-primary">administrador</span>
          </span>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6 md:py-10 space-y-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Pagos</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Desde aquí nunca se mueve dinero en Bold; solo se registran las decisiones.
          </p>
        </div>

        <Tabs defaultValue="sin-confirmar" className="space-y-4">
          <TabsList>
            <TabsTrigger value="sin-confirmar">Sin confirmar</TabsTrigger>
            <TabsTrigger value="por-conciliar">
              Por conciliar{!cargandoConciliar && ` (${porConciliar.length})`}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="sin-confirmar" className="space-y-4">
            <p className="text-muted-foreground text-sm">
              Pagos que llevan más de 10 minutos sin confirmación de Bold. Concilia contra el panel de
              Bold antes de resolver.
            </p>

        {cargando ? (
          <div className="flex justify-center py-16">
            <Loader2 className="animate-spin text-muted-foreground" />
          </div>
        ) : pagos.length === 0 ? (
          <Card>
            <CardContent className="py-16 text-center text-muted-foreground">
              No hay pagos por resolver
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="p-3">Antigüedad</th>
                    <th className="p-3">Monto</th>
                    <th className="p-3">Método</th>
                    <th className="p-3">Referencias</th>
                    <th className="p-3">Cliente</th>
                    <th className="p-3">Trabajador</th>
                    <th className="p-3">Estado</th>
                    <th className="p-3">Solicitud</th>
                    <th className="p-3">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {pagos.map((p) => (
                    <tr key={p.id} className="border-b last:border-0 align-top">
                      <td className="p-3 whitespace-nowrap">{antiguedad(p.createdAt)}</td>
                      <td className="p-3 whitespace-nowrap">
                        <div className="font-medium">{formatCOP(p.monto)}</div>
                        <div className="text-xs text-muted-foreground">
                          Base: {formatCOP(p.montoBase)}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Tarifa: {formatCOP(p.tarifaServicio)}
                        </div>
                      </td>
                      <td className="p-3">{METODO_LABELS[p.metodo] ?? p.metodo}</td>
                      <td className="p-3 text-xs break-all">
                        <div>Orden: {p.ordenId ?? "—"}</div>
                        <div>Bold: {p.boldReferenceId ?? "—"}</div>
                      </td>
                      <td className="p-3">{p.clienteUsername}</td>
                      <td className="p-3">{p.trabajadorUsername}</td>
                      <td className="p-3">
                        <Badge variant={p.estado === "sin_confirmar" ? "destructive" : "secondary"}>
                          {ESTADO_LABELS[p.estado] ?? p.estado}
                        </Badge>
                      </td>
                      <td className="p-3">
                        <Link
                          to={`/admin/solicitudes/${p.solicitudId}`}
                          className="text-primary underline"
                        >
                          Ver solicitud
                        </Link>
                      </td>
                      <td className="p-3 space-y-2">
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            className={sugerencias[p.id] === "aprobado" ? "ring-2 ring-green-600 ring-offset-2" : undefined}
                            onClick={() => setPendiente({ pago: p, resultado: "aprobado" })}
                          >
                            Marcar aprobado
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className={sugerencias[p.id] === "rechazado" ? "ring-2 ring-destructive ring-offset-2" : undefined}
                            onClick={() => setPendiente({ pago: p, resultado: "rechazado" })}
                          >
                            Marcar rechazado
                          </Button>
                        </div>
                        <ConsultaBoldPago
                          pagoId={p.id}
                          onDatos={(d) => setSugerencias((prev) => ({ ...prev, [p.id]: d.sugerencia }))}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}
          </TabsContent>

          <TabsContent value="por-conciliar" className="space-y-4">
            <p className="text-muted-foreground text-sm">
              Pagos que requieren una decisión humana sobre el dinero, del más antiguo al más nuevo.
            </p>
            {cargandoConciliar ? (
              <div className="flex justify-center py-16">
                <Loader2 className="animate-spin text-muted-foreground" />
              </div>
            ) : porConciliar.length === 0 ? (
              <Card>
                <CardContent className="py-16 text-center text-muted-foreground">
                  No hay pagos por conciliar
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="p-0 overflow-x-auto">
                  <table className="w-full text-sm" data-testid="tabla-por-conciliar">
                    <thead>
                      <tr className="border-b text-left text-xs text-muted-foreground">
                        <th className="p-3">Antigüedad</th>
                        <th className="p-3">Origen</th>
                        <th className="p-3">¿Bold cobró?</th>
                        <th className="p-3">Monto</th>
                        <th className="p-3">Referencias</th>
                        <th className="p-3">Partes</th>
                        <th className="p-3">Solicitud</th>
                        <th className="p-3">Acciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      {porConciliar.map((p) => (
                        <tr key={p.id} className="border-b last:border-0 align-top">
                          <td className="p-3 whitespace-nowrap">{antiguedad(p.createdAt)}</td>
                          <td className="p-3">
                            <div className="font-medium">{etiquetaOrigen(p.origenConciliacion)}</div>
                            {lineasContexto(p.contexto).map((linea) => (
                              <div key={linea} className="text-xs text-muted-foreground">
                                {linea}
                              </div>
                            ))}
                          </td>
                          <td className="p-3">
                            <Badge variant={p.cobroConfirmado === "si" ? "default" : "secondary"}>
                              {COBRO_LABELS[p.cobroConfirmado] ?? p.cobroConfirmado}
                            </Badge>
                          </td>
                          <td className="p-3 whitespace-nowrap">
                            <div className="font-medium">{formatCOP(p.monto)}</div>
                            <div className="text-xs text-muted-foreground">
                              Base: {formatCOP(p.montoBase)}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              Tarifa: {formatCOP(p.tarifaServicio)}
                            </div>
                          </td>
                          <td className="p-3 text-xs break-all">
                            <div>{METODO_LABELS[p.metodo] ?? p.metodo}</div>
                            <div>Orden: {p.ordenId ?? "—"}</div>
                            <div>Bold: {p.boldReferenceId ?? "—"}</div>
                          </td>
                          <td className="p-3">
                            <div>Cliente: {p.clienteUsername}</div>
                            <div>Trabajador: {p.trabajadorUsername}</div>
                          </td>
                          <td className="p-3">
                            {p.solicitudEliminada ? (
                              <span className="text-muted-foreground">Solicitud eliminada</span>
                            ) : (
                              <Link
                                to={`/admin/solicitudes/${p.solicitudId}`}
                                className="text-primary underline"
                              >
                                Ver solicitud
                              </Link>
                            )}
                          </td>
                          <td className="p-3 space-y-2">
                            <Button size="sm" onClick={() => setConciliando(p)}>
                              Registrar conciliación
                            </Button>
                            <ConsultaBoldPago pagoId={p.id} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            )}
          </TabsContent>
        </Tabs>
      </main>

      <ConciliarPagoDialog
        open={!!conciliando}
        onOpenChange={(v) => !v && setConciliando(null)}
        pago={conciliando}
        onConciliado={cargarPorConciliar}
      />

      <AlertDialog open={!!pendiente} onOpenChange={(v) => !v && !resolviendo && setPendiente(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendiente?.resultado === "aprobado" ? "Marcar pago como aprobado" : "Marcar pago como rechazado"}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  {pendiente && formatCOP(pendiente.pago.monto)} — cliente {pendiente?.pago.clienteUsername}.
                </p>
                <p>{pendiente && CONSECUENCIA[pendiente.resultado]}</p>
                <p>En ningún caso se mueve dinero en Bold desde aquí; cualquier devolución es manual.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resolviendo}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={resolviendo}
              onClick={(e) => {
                e.preventDefault();
                confirmar();
              }}
            >
              Confirmar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default AdminPagos;
