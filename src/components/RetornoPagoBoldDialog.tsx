import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { usePagoEnTiempoReal } from "@/hooks/usePagoEnTiempoReal";
import { PARAM_ESTADO_BOLD, PARAM_ORDEN_BOLD, borrarOrdenBold, leerOrdenBold } from "@/lib/retornoBold";

type Resultado = "verificando" | "aprobado" | "rechazado";

interface Props {
  // Se llama cuando el pago queda aprobado, para refrescar la lista.
  onAprobado?: () => void;
}

// Retorno desde el checkout de Bold: Bold redirige a /dashboard con
// ?bold-order-id=...&bold-tx-status=.... El estado que se muestra es el del
// backend (GET /pagos/:id/estado + evento pago:estado), nunca bold-tx-status.
export const RetornoPagoBoldDialog = ({ onAprobado }: Props) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const orderId = searchParams.get(PARAM_ORDEN_BOLD);
  const [pagoId] = useState(() => (orderId ? leerOrdenBold(orderId) : null));
  const [resultado, setResultado] = useState<Resultado>("verificando");
  const open = Boolean(orderId);

  const { tardando, sinConfirmar } = usePagoEnTiempoReal({
    activo: open && Boolean(pagoId) && resultado === "verificando",
    pagoId,
    onAprobado: () => {
      setResultado("aprobado");
      onAprobado?.();
    },
    onRechazado: () => setResultado("rechazado"),
  });

  useEffect(() => {
    if (resultado !== "verificando" && orderId) borrarOrdenBold(orderId);
  }, [resultado, orderId]);

  const cerrar = () => {
    const siguientes = new URLSearchParams(searchParams);
    siguientes.delete(PARAM_ORDEN_BOLD);
    siguientes.delete(PARAM_ESTADO_BOLD);
    setSearchParams(siguientes, { replace: true });
  };

  if (!open) return null;

  // Sin pagoId (otra pestaña/dispositivo, storage borrado): no hay forma de
  // seguir ese pago desde aquí; el resultado llegará como notificación.
  const contenido = !pagoId
    ? {
        icono: <Clock className="h-10 w-10 text-primary" />,
        titulo: "Volviste de Bold",
        texto:
          "Si completaste el pago, te avisaremos en tus notificaciones apenas Bold lo confirme. No lo reintentes para evitar un doble cobro.",
      }
    : resultado === "aprobado"
      ? {
          icono: <CheckCircle2 className="h-10 w-10 text-green-600" />,
          titulo: "¡Pago aprobado!",
          texto: "El trabajador quedó asignado y el trabajo ya está en ejecución.",
        }
      : resultado === "rechazado"
        ? {
            icono: <XCircle className="h-10 w-10 text-destructive" />,
            titulo: "Pago rechazado",
            texto: "Bold no aprobó el pago. Puedes intentarlo de nuevo desde las ofertas de tu solicitud.",
          }
        : {
            icono: <Loader2 className="h-10 w-10 animate-spin text-primary" />,
            titulo: "Confirmando tu pago…",
            texto:
              sinConfirmar || tardando
                ? "Bold está tardando en confirmar (puede tomar hasta 10 minutos). Puedes cerrar esta ventana: te avisaremos en tus notificaciones."
                : "Estamos esperando la confirmación de Bold. No cierres ni reintentes el pago.",
          };

  return (
    <Dialog open onOpenChange={(v) => !v && cerrar()}>
      <DialogContent className="max-w-md" data-testid="retorno-pago-bold">
        <DialogHeader className="items-center text-center">
          {contenido.icono}
          <DialogTitle>{contenido.titulo}</DialogTitle>
          <DialogDescription>{contenido.texto}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button className="w-full" onClick={cerrar}>
            {resultado === "verificando" && pagoId ? "Cerrar y seguir esperando" : "Entendido"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
