import { WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRealtimeStore } from "@/store/realtimeStore";

// Aviso cuando el socket agotó los reintentos: sin polling de respaldo, la
// pantalla puede quedar desactualizada hasta reintentar o recargar.
export const AvisoSinConexionRealtime = () => {
  const sinConexion = useRealtimeStore((s) => s.sinConexion);
  const reintentar = useRealtimeStore((s) => s.reintentar);
  if (!sinConexion) return null;
  return (
    <div
      role="alert"
      className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm flex flex-col gap-2"
    >
      <div className="flex items-center gap-2 font-medium text-destructive">
        <WifiOff size={16} /> Sin conexión en tiempo real
      </div>
      <p className="text-muted-foreground">
        Es posible que no veas los cambios al instante. Reintenta la conexión o recarga la página.
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={reintentar}>
          Reintentar
        </Button>
        <Button size="sm" variant="ghost" onClick={() => window.location.reload()}>
          Recargar
        </Button>
      </div>
    </div>
  );
};
