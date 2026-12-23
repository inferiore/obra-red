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
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/apiClient";
import {
  usePagosStore,
  type PagoEstado,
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

  const [pagos, setPagos] = useState<PagoPorResolver[]>([]);
  const [cargando, setCargando] = useState(true);
  const [pendiente, setPendiente] = useState<{ pago: PagoPorResolver; resultado: ResultadoManual } | null>(null);
  const [resolviendo, setResolviendo] = useState(false);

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

  useEffect(() => {
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      await cargar();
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
          <h1 className="text-2xl md:text-3xl font-bold">Pagos sin confirmar</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Pagos que llevan más de 10 minutos sin confirmación de Bold. Concilia contra el panel de
            Bold antes de resolver; desde aquí nunca se mueve dinero en Bold.
          </p>
        </div>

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
                      <td className="p-3">
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            onClick={() => setPendiente({ pago: p, resultado: "aprobado" })}
                          >
                            Marcar aprobado
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setPendiente({ pago: p, resultado: "rechazado" })}
                          >
                            Marcar rechazado
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}
      </main>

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
