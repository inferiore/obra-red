import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/apiClient";
import { etiquetaOrigen, sugerirMontos, sumaMontos, validarConciliacion } from "@/lib/conciliacion";
import { usePagosStore, type PagoPorConciliar } from "@/store/pagosStore";

const formatCOP = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pago: PagoPorConciliar | null;
  // Se llama tras conciliar o ante un 409, para que el padre refresque la lista.
  onConciliado: () => void;
}

// Los montos viven como texto para poder borrar el campo; "" cuenta como 0.
const aNumero = (v: string): number => (v.trim() === "" ? 0 : Number(v));

export const ConciliarPagoDialog = ({ open, onOpenChange, pago, onConciliado }: Props) => {
  const { toast } = useToast();
  const conciliar = usePagosStore((s) => s.conciliar);

  const [huboCobro, setHuboCobro] = useState(true);
  const [devuelto, setDevuelto] = useState("0");
  const [pagado, setPagado] = useState("0");
  const [retenido, setRetenido] = useState("0");
  const [referencia, setReferencia] = useState("");
  const [nota, setNota] = useState("");
  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!open || !pago) return;
    const sug = sugerirMontos(pago);
    setHuboCobro(sug.huboCobro);
    setDevuelto(String(sug.montoDevueltoCliente));
    setPagado(String(sug.montoPagadoTrabajador));
    setRetenido(String(sug.montoRetenidoObraRed));
    setReferencia("");
    setNota("");
    setConfirmando(false);
  }, [open, pago]);

  if (!pago) return null;

  const montos = {
    montoDevueltoCliente: huboCobro ? aNumero(devuelto) : 0,
    montoPagadoTrabajador: huboCobro ? aNumero(pagado) : 0,
    montoRetenidoObraRed: huboCobro ? aNumero(retenido) : 0,
  };
  const suma = sumaMontos(montos);
  const error = validarConciliacion({ huboCobro, ...montos, referencia, nota }, pago.monto);
  const diferencia = pago.monto - suma;

  const guardar = async () => {
    if (error || enviando) return;
    setEnviando(true);
    try {
      await conciliar(pago.id, {
        huboCobro,
        ...montos,
        referencia: referencia.trim() || undefined,
        nota: nota.trim(),
      });
      toast({ title: "Conciliación registrada" });
      onOpenChange(false);
      onConciliado();
    } catch (err) {
      toast({
        title: "No se pudo registrar la conciliación",
        description: err instanceof ApiError ? err.message : "Intenta de nuevo.",
        variant: "destructive",
      });
      // 409: el pago ya no está por conciliar; se cierra y se refresca la lista.
      if (err instanceof ApiError && err.status === 409) {
        onOpenChange(false);
        onConciliado();
      }
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !enviando && onOpenChange(v)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Registrar conciliación</DialogTitle>
          <DialogDescription>
            {etiquetaOrigen(pago.origenConciliacion)}. Total cobrado: {formatCOP(pago.monto)}. Aquí solo
            se registra lo que ya hiciste en Bold o por transferencia; no se mueve dinero.
          </DialogDescription>
        </DialogHeader>

        {confirmando ? (
          <div className="space-y-2 text-sm" data-testid="resumen-conciliacion">
            <p className="font-medium">Confirma el resumen antes de guardar:</p>
            {huboCobro ? (
              <ul className="list-disc pl-5 space-y-1">
                <li>Devuelto al cliente: {formatCOP(montos.montoDevueltoCliente)}</li>
                <li>Pagado al trabajador: {formatCOP(montos.montoPagadoTrabajador)}</li>
                <li>Retenido por ObraRed: {formatCOP(montos.montoRetenidoObraRed)}</li>
              </ul>
            ) : (
              <p>Bold nunca cobró: no hubo movimiento de dinero.</p>
            )}
            {referencia.trim() && <p>Referencia: {referencia.trim()}</p>}
            <p>Nota: {nota.trim()}</p>
            <p className="text-muted-foreground">
              El pago quedará como conciliado y no podrá editarse desde la app.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Switch id="hubo-cobro" checked={huboCobro} onCheckedChange={setHuboCobro} />
              <Label htmlFor="hubo-cobro">Hubo cobro</Label>
            </div>

            {huboCobro ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setDevuelto(String(pago.monto));
                      setPagado("0");
                      setRetenido("0");
                    }}
                  >
                    Todo al cliente
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setDevuelto("0");
                      setPagado(String(pago.montoBase));
                      setRetenido(String(pago.monto - pago.montoBase));
                    }}
                  >
                    Precio al trabajador + tarifa a ObraRed
                  </Button>
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="monto-devuelto">Devuelto al cliente</Label>
                  <Input
                    id="monto-devuelto"
                    type="number"
                    min={0}
                    step={1}
                    value={devuelto}
                    onChange={(e) => setDevuelto(e.target.value)}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="monto-pagado">Pagado al trabajador</Label>
                  <Input
                    id="monto-pagado"
                    type="number"
                    min={0}
                    step={1}
                    value={pagado}
                    onChange={(e) => setPagado(e.target.value)}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="monto-retenido">Retenido por ObraRed</Label>
                  <Input
                    id="monto-retenido"
                    type="number"
                    min={0}
                    step={1}
                    value={retenido}
                    onChange={(e) => setRetenido(e.target.value)}
                  />
                </div>
                <p
                  data-testid="suma-montos"
                  className={`text-sm ${diferencia === 0 ? "text-muted-foreground" : "text-destructive"}`}
                >
                  Suma: {formatCOP(suma)} de {formatCOP(pago.monto)}
                  {diferencia !== 0 &&
                    (diferencia > 0
                      ? ` (faltan ${formatCOP(diferencia)})`
                      : ` (sobran ${formatCOP(-diferencia)})`)}
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                Bold nunca cobró: los tres montos quedan en $0.
              </p>
            )}

            <div className="grid gap-1">
              <Label htmlFor="referencia-conciliacion">
                Referencia (reembolso o transferencia)
                {huboCobro && montos.montoDevueltoCliente + montos.montoPagadoTrabajador > 0 ? " *" : ""}
              </Label>
              <Input
                id="referencia-conciliacion"
                value={referencia}
                onChange={(e) => setReferencia(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="nota-conciliacion">Nota interna *</Label>
              <Textarea
                id="nota-conciliacion"
                maxLength={1000}
                value={nota}
                onChange={(e) => setNota(e.target.value)}
              />
            </div>
            {error && (
              <p className="text-xs text-destructive" role="status">
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {confirmando ? (
            <>
              <Button variant="outline" disabled={enviando} onClick={() => setConfirmando(false)}>
                Volver
              </Button>
              <Button disabled={enviando || !!error} onClick={guardar}>
                {enviando && <Loader2 className="animate-spin" size={14} />}
                Confirmar y guardar
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancelar
              </Button>
              <Button disabled={!!error} onClick={() => setConfirmando(true)}>
                Revisar
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
