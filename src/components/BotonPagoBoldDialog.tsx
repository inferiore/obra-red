import { useEffect, useRef, useState } from "react";
import {
  Lock,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Loader2,
  ArrowRight,
  Sparkles,
  IdCard,
  RotateCcw,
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
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/apiClient";
import { usePagosStore, type DatosBotonPago } from "@/store/pagosStore";
import { usePagoEnTiempoReal } from "@/hooks/usePagoEnTiempoReal";
import { AvisoSinConexionRealtime } from "@/components/AvisoSinConexionRealtime";
import { guardarOrdenBold, urlRetornoBold } from "@/lib/retornoBold";
import type { Solicitud } from "@/types/solicitud";
import type { Oferta } from "@/lib/ofertas";
import { TIPOS_TRABAJO } from "@/types/solicitud";

const BOLD_SCRIPT_SRC = "https://checkout.bold.co/library/boldPaymentButton.js";

const formatCOP = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

const formatPorcentaje = (n: number) =>
  new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(n);

const tipoLabel = (tipo: string) =>
  TIPOS_TRABAJO.find((t) => t.value === tipo)?.label ?? tipo;

interface Props {
  solicitud: Solicitud | null;
  oferta: Oferta | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onPagoCompletado: (solicitudId: string, oferta: Oferta) => void;
  onIrAlSeguimiento?: () => void;
  onVerCarnet?: () => void;
}

// Pantalla de pago alternativa a PagoFlowDialog, usada en vez de ella cuando
// VITE_FEATURE_BOTON_PAGOS === "true" (ver src/lib/featureFlags.ts). A
// diferencia de PagoFlowDialog, no captura datos de tarjeta propios: el
// cobro ocurre siempre dentro de la UI de Bold, embebida vía el script
// boldPaymentButton.js con atributos data-* que el backend calcula
// (incluida la firma de integridad). Mismos 4 steps y mismo shape de props
// que PagoFlowDialog para que OfertasDialog pueda intercambiarlos.
export const BotonPagoBoldDialog = ({
  solicitud,
  oferta,
  open,
  onOpenChange,
  onPagoCompletado,
  onIrAlSeguimiento,
  onVerCarnet,
}: Props) => {
  const { toast } = useToast();
  const crearPagoBoton = usePagosStore((s) => s.crearPagoBoton);

  const [step, setStep] = useState<"pago" | "procesando" | "exito" | "error">("pago");
  const [datos, setDatos] = useState<DatosBotonPago | null>(null);
  const [pagoId, setPagoId] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const contenedorBotonRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setStep("pago");
      setDatos(null);
      setPagoId(null);
      setCargando(false);
    }
  }, [open]);

  // Al abrir (o al reintentar) pide al backend los datos del botón: un nuevo
  // `Pago` (estado pendiente) y la firma de integridad ya calculada con la
  // llave secreta de Botón de pagos, que nunca llega al frontend.
  useEffect(() => {
    if (!open || step !== "pago" || datos || cargando || !oferta) return;

    setCargando(true);
    crearPagoBoton(oferta.id)
      .then((d) => {
        // Las tres actualizaciones en el mismo callback quedan en un solo
        // commit de React (automatic batching) — importante porque el
        // contenedor del botón solo se muestra cuando `cargando` es false y
        // el efecto que inyecta el script de Bold depende de `datos`; si
        // `cargando` se limpiara en un tick aparte (ej. un .finally()
        // separado), el contenedor se mostraría un commit después de que el
        // efecto ya corrió, y el script nunca se inyectaría.
        setDatos(d);
        setPagoId(d.pagoId);
        setCargando(false);
      })
      .catch((err) => {
        const mensaje =
          err instanceof ApiError ? err.message : "No se pudo iniciar el pago. Intenta de nuevo.";
        toast({
          title: "Error al iniciar el pago",
          description: mensaje,
          variant: "destructive",
        });
        setCargando(false);
        onOpenChange(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, datos, cargando, oferta?.id]);

  // Inyecta el script de Bold con los atributos data-* una vez que tenemos
  // los datos del botón. Bold reemplaza/rellena este nodo con su propio
  // botón embebido (data-render-mode="embedded") — no es JSX declarativo.
  // El cleanup limpia el contenedor al cerrar/reintentar para que, si el
  // diálogo se reabre con un `Pago`/orderId nuevo, no quede un botón viejo.
  useEffect(() => {
    if (step !== "pago" || !datos || !contenedorBotonRef.current) return;

    const contenedor = contenedorBotonRef.current;
    if (contenedor.querySelector("script")) return;

    const script = document.createElement("script");
    script.src = BOLD_SCRIPT_SRC;
    // Sin este atributo Bold no renderiza nada: su librería solo procesa
    // `script[data-bold-button]`. El valor es el estilo del botón (tema-tamaño).
    script.setAttribute("data-bold-button", "dark-L");
    script.setAttribute("data-api-key", datos.apiKey);
    script.setAttribute("data-order-id", datos.orderId);
    script.setAttribute("data-currency", datos.currency || "COP");
    script.setAttribute("data-amount", String(datos.amount));
    script.setAttribute("data-integrity-signature", datos.integritySignature);
    script.setAttribute("data-description", datos.description);
    script.setAttribute("data-render-mode", "embedded");
    // Al terminar, Bold redirige la pestaña a esta URL (con bold-order-id);
    // RetornoPagoBoldDialog, en el Dashboard, retoma el seguimiento del pago.
    const urlRetorno = urlRetornoBold(window.location.origin);
    if (urlRetorno) script.setAttribute("data-redirection-url", urlRetorno);
    guardarOrdenBold(datos.orderId, datos.pagoId);
    contenedor.appendChild(script);

    return () => {
      contenedor.innerHTML = "";
    };
  }, [step, datos]);

  const { tardando, sinConfirmar } = usePagoEnTiempoReal({
    activo: step === "procesando",
    pagoId,
    onAprobado: () => {
      setStep("exito");
      if (solicitud && oferta) onPagoCompletado(solicitud.id, oferta);
    },
    onRechazado: () => setStep("error"),
  });

  if (!solicitud || !oferta) return null;

  // Montos calculados por el backend; coincide con el amount de POST /pagos/boton.
  const total = oferta.totalCliente ?? oferta.precio;
  const tieneTarifa = (oferta.tarifaServicio ?? 0) > 0;

  // El clic en el botón embebido de Bold abre su propio checkout; desde
  // aquí no sabemos si el cliente completó el pago dentro de esa UI, así
  // que simplemente empezamos a esperar la confirmación real (el webhook de
  // Bold, reflejado en GET /pagos/:id/estado vía usePagoEnTiempoReal).
  const handleClicBotonBold = () => {
    if (!pagoId) return;
    setStep("procesando");
  };

  const handleReintentar = () => {
    // A diferencia de PagoFlowDialog (que reusa los datos de tarjeta ya
    // digitados), aquí no hay datos propios que conservar: un reintento
    // simplemente pide un `Pago`/orden nueva a Bold.
    setPagoId(null);
    setDatos(null);
    setStep("pago");
  };

  const handleSeguimiento = () => {
    onOpenChange(false);
    onIrAlSeguimiento?.();
  };

  return (
    <Dialog open={open} onOpenChange={(v) => step !== "procesando" && onOpenChange(v)}>
      <DialogContent className="max-w-xl p-0 gap-0 overflow-hidden h-[100dvh] sm:h-auto sm:max-h-[92vh] w-screen sm:w-full sm:rounded-lg rounded-none grid grid-rows-[auto_1fr_auto]">
        {step === "pago" && (
          <>
            <DialogHeader className="px-5 sm:px-6 pt-6 pb-4 border-b shrink-0 bg-gradient-to-br from-primary/5 to-transparent">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Lock size={20} />
                </div>
                <div className="min-w-0">
                  <DialogTitle className="text-lg sm:text-xl">Pago con Bold</DialogTitle>
                  <DialogDescription>
                    Bold procesa el cobro. El trabajo inicia cuando el pago quede aprobado.
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <ScrollArea className="min-h-0">
              <div className="px-5 sm:px-6 py-5 space-y-4">
                {/* Resumen */}
                <div className="rounded-xl border bg-card p-4 shadow-soft">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold mb-2">
                    Resumen del servicio
                  </p>
                  <p className="text-xs text-muted-foreground">{tipoLabel(solicitud.tipo)}</p>
                  <p className="font-semibold line-clamp-2">{solicitud.descripcion}</p>
                  <p className="text-xs text-muted-foreground mt-1">Trabajador: {oferta.nombre}</p>

                  <Separator className="my-3" />

                  {tieneTarifa && (
                    <div className="space-y-1 mb-3 text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Precio del trabajador</span>
                        <span>{formatCOP(oferta.precio)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">
                          Tarifa de servicio ObraRed ({formatPorcentaje(oferta.tarifaServicioPorcentaje)}%)
                        </span>
                        <span>{formatCOP(oferta.tarifaServicio)}</span>
                      </div>
                    </div>
                  )}

                  <div className="flex items-end justify-between">
                    <span className="text-sm text-muted-foreground">{tieneTarifa ? "Total" : "Total a pagar"}</span>
                    <span className="text-2xl sm:text-3xl font-bold text-primary">
                      {formatCOP(total)}
                    </span>
                  </div>
                </div>

                {/* Botón embebido de Bold */}
                <div className="rounded-xl border bg-card p-4 min-h-[88px] flex items-center justify-center">
                  {cargando || !datos ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 size={16} className="animate-spin" />
                      Preparando el botón de pago...
                    </div>
                  ) : (
                    <div
                      ref={contenedorBotonRef}
                      className="w-full flex justify-center"
                      onClick={handleClicBotonBold}
                      data-testid="bold-boton-pago-contenedor"
                    />
                  )}
                </div>

                {/* Confianza (sin escrow/fondos retenidos/monto asegurado: no hay
                    retención real en Bold, solo lógica interna de ObraRed) */}
                <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 space-y-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck size={16} className="text-emerald-600" />
                    <p className="font-semibold text-sm text-emerald-700">Pago seguro con Bold</p>
                  </div>
                  <ul className="space-y-1.5 text-xs text-foreground/80">
                    <li>• ObraRed no libera el pago al trabajador hasta que apruebes el trabajo.</li>
                    <li>• Bold procesa el cobro dentro de su propia ventana segura.</li>
                    <li>• Puedes solicitar correcciones o abrir disputa antes de aprobar.</li>
                  </ul>
                </div>
              </div>
            </ScrollArea>

            <div className="border-t bg-background/95 backdrop-blur px-5 sm:px-6 py-4 shrink-0">
              <Button variant="outline" className="w-full" onClick={() => onOpenChange(false)}>
                Cancelar
              </Button>
            </div>
          </>
        )}

        {step === "procesando" && (
          <div className="row-span-3 flex flex-col items-center justify-center px-6 py-16 text-center gap-4">
            <Loader2 size={48} className="text-primary animate-spin" />
            <p className="text-lg font-semibold">Procesando tu pago...</p>
            <p className="text-sm text-muted-foreground max-w-sm">
              No cierres esta ventana. Estamos confirmando el pago con Bold.
            </p>
            {sinConfirmar ? (
              <p className="text-sm text-amber-600 max-w-sm">
                Estamos verificando tu pago con la pasarela. No lo reintentes para evitar un doble cobro; te avisaremos cuando se confirme.
              </p>
            ) : (
              tardando && (
              <p className="text-sm text-amber-600 max-w-sm">
                Esto está tardando más de lo normal. Tu pago sigue en proceso, no lo canceles cerrando esta
                ventana — puede tardar un poco más en confirmarse.
              </p>
              )
            )}
            <AvisoSinConexionRealtime />
          </div>
        )}

        {step === "error" && (
          <div className="row-span-3 flex flex-col items-center justify-center px-6 py-16 text-center gap-4">
            <div className="h-16 w-16 rounded-full bg-destructive/10 text-destructive flex items-center justify-center">
              <XCircle size={32} />
            </div>
            <p className="text-lg font-semibold">No pudimos procesar tu pago</p>
            <p className="text-sm text-muted-foreground max-w-sm">
              Bold rechazó el pago. Verifica los datos de tu tarjeta en la ventana de Bold o intenta de nuevo.
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancelar
              </Button>
              <Button onClick={handleReintentar}>
                <RotateCcw size={16} />
                Reintentar
              </Button>
            </div>
          </div>
        )}

        {step === "exito" && (
          <>
            <DialogHeader className="px-5 sm:px-6 pt-6 pb-4 border-b shrink-0 bg-gradient-to-br from-emerald-500/10 to-transparent">
              <div className="flex items-start gap-3">
                <div className="h-12 w-12 rounded-full bg-emerald-500/15 text-emerald-600 flex items-center justify-center shrink-0">
                  <CheckCircle2 size={26} />
                </div>
                <div className="min-w-0">
                  <DialogTitle className="text-lg sm:text-xl">Pago confirmado</DialogTitle>
                  <DialogDescription>
                    Bold aprobó el pago. ObraRed retiene la aceptación del trabajo hasta que lo apruebes.
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <ScrollArea className="min-h-0">
              <div className="px-5 sm:px-6 py-5 space-y-4">
                <div className="rounded-xl border-2 border-emerald-500/30 bg-emerald-500/5 p-4">
                  <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white gap-1 mb-3">
                    <Lock size={12} />
                    Pago aprobado
                  </Badge>
                  <p className="text-xs text-muted-foreground">Total pagado</p>
                  <p className="text-3xl font-bold text-emerald-700 mt-0.5">
                    {formatCOP(total)}
                  </p>
                </div>

                <div className="rounded-xl border bg-card p-4 space-y-2">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
                    Detalles
                  </p>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Servicio</span>
                    <span className="font-medium text-right line-clamp-1 max-w-[60%]">
                      {tipoLabel(solicitud.tipo)}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Trabajador</span>
                    <span className="font-medium">{oferta.nombre}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Inicia el</span>
                    <span className="font-medium">
                      {oferta.fechaInicio
                        ? new Date(`${oferta.fechaInicio}T00:00:00`).toLocaleDateString("es-CO", {
                            day: "2-digit",
                            month: "long",
                            year: "numeric",
                          })
                        : "A confirmar"}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                  <div className="flex items-center gap-2 mb-1">
                    <Sparkles size={14} className="text-primary" />
                    <p className="text-sm font-semibold">¿Qué sigue?</p>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    El trabajador iniciará el servicio. ObraRed no libera el pago al trabajador hasta que
                    apruebes el trabajo en el seguimiento.
                  </p>
                </div>
              </div>
            </ScrollArea>

            <div className="border-t bg-background/95 backdrop-blur px-5 sm:px-6 py-4 shrink-0 space-y-2">
              {onVerCarnet && (
                <Button variant="outline" className="w-full" onClick={onVerCarnet}>
                  <IdCard size={16} />
                  Ver carnet del trabajador
                </Button>
              )}
              <Button
                className="w-full bg-primary hover:bg-primary/90 shadow-elevated"
                onClick={handleSeguimiento}
              >
                Ir al seguimiento
                <ArrowRight size={16} />
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
