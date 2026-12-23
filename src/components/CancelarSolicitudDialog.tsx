import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import { useAuthStore } from "@/store/authStore";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/apiClient";
import type { Solicitud } from "@/types/solicitud";

interface Props {
  solicitudId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // "cancelar": cliente o admin. "abandonar": trabajador asignado.
  modo?: "cancelar" | "abandonar";
  // Hay dinero cobrado o en curso: se avisa que lo concilia el equipo.
  hayPago?: boolean;
  // Recibe la solicitud actualizada, o null si desapareció de la lista.
  onCompletado?: (solicitud: Solicitud | null) => void;
}

export const CancelarSolicitudDialog = ({
  solicitudId,
  open,
  onOpenChange,
  modo = "cancelar",
  hayPago = false,
  onCompletado,
}: Props) => {
  const { toast } = useToast();
  const role = useAuthStore((s) => s.user?.role);
  const motivosPorRol = useSolicitudesStore((s) => s.motivosCancelacion);
  const fetchMotivos = useSolicitudesStore((s) => s.fetchMotivosCancelacion);
  const cancelar = useSolicitudesStore((s) => s.cancelar);
  const abandonar = useSolicitudesStore((s) => s.abandonar);

  const [motivo, setMotivo] = useState("");
  const [detalle, setDetalle] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [errorMotivos, setErrorMotivos] = useState(false);

  useEffect(() => {
    if (!open) {
      setMotivo("");
      setDetalle("");
      return;
    }
    setErrorMotivos(false);
    fetchMotivos().catch(() => setErrorMotivos(true));
  }, [open, fetchMotivos]);

  const motivos = role && motivosPorRol ? motivosPorRol[role] ?? [] : [];
  const esOtro = motivo === "otro";
  const abandono = modo === "abandonar";
  const puedeConfirmar =
    !!motivo && (!esOtro || detalle.trim().length > 0) && !enviando;

  const handleConfirmar = async () => {
    if (!solicitudId || !puedeConfirmar) return;
    const texto = detalle.trim() || undefined;
    setEnviando(true);
    try {
      if (abandono) {
        const actualizada = await abandonar(solicitudId, motivo, texto);
        toast({
          title: "Abandonaste el trabajo",
          description: "La solicitud vuelve a publicarse para otros trabajadores.",
        });
        onCompletado?.(actualizada);
      } else {
        const resultado = await cancelar(solicitudId, motivo, texto);
        toast({ title: "Solicitud cancelada" });
        onCompletado?.(resultado);
      }
      onOpenChange(false);
    } catch (e) {
      toast({
        title: abandono ? "No se pudo abandonar el trabajo" : "No se pudo cancelar la solicitud",
        description: e instanceof ApiError ? e.message : "Error de conexión con el servidor",
        variant: "destructive",
      });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{abandono ? "Abandonar trabajo" : "Cancelar solicitud"}</DialogTitle>
          <DialogDescription>
            {abandono
              ? "Cuéntanos por qué abandonas este trabajo."
              : "Indica el motivo de la cancelación. Esta acción no se puede deshacer."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {abandono && (
            <p className="text-sm rounded-md bg-muted/50 p-3">
              La solicitud vuelve a publicarse para que otro trabajador la tome.
            </p>
          )}
          {hayPago && (
            <p className="text-sm rounded-md border border-warning/40 bg-warning/10 p-3">
              El dinero de esta solicitud lo revisa el equipo de ObraRed. No hay reembolso
              automático.
            </p>
          )}

          {errorMotivos ? (
            <p className="text-sm text-destructive">No se pudieron cargar los motivos.</p>
          ) : (
            <RadioGroup value={motivo} onValueChange={setMotivo} aria-label="Motivo">
              {motivos.map((m) => (
                <div key={m.codigo} className="flex items-center gap-2">
                  <RadioGroupItem value={m.codigo} id={`motivo-${m.codigo}`} />
                  <Label htmlFor={`motivo-${m.codigo}`} className="font-normal cursor-pointer">
                    {m.texto}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          )}

          {motivo && (
            <div className="space-y-1.5">
              <Label htmlFor="detalle-cancelacion">
                {esOtro ? "Cuéntanos el motivo (obligatorio)" : "Detalle (opcional)"}
              </Label>
              <Textarea
                id="detalle-cancelacion"
                rows={3}
                maxLength={500}
                value={detalle}
                onChange={(e) => setDetalle(e.target.value)}
              />
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={enviando}>
            Volver
          </Button>
          <Button variant="destructive" onClick={handleConfirmar} disabled={!puedeConfirmar}>
            {enviando
              ? "Enviando..."
              : abandono
              ? "Confirmar abandono"
              : "Confirmar cancelación"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
