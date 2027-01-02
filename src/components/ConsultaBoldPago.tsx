import { useState } from "react";
import { Loader2, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ApiError } from "@/lib/apiClient";
import { usePagosStore, type DatosBoldPago } from "@/store/pagosStore";

const formatCOP = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

const ESTADO_BOLD: Record<string, string> = {
  APPROVED: "Aprobado",
  REJECTED: "Rechazado",
  FAILED: "Fallido",
  VOIDED: "Anulado",
  PROCESSING: "En proceso",
  PENDING: "Pendiente",
};

const varianteEstado = (estado: string | null) => {
  if (estado === "APPROVED") return "default" as const;
  if (estado === "REJECTED" || estado === "FAILED" || estado === "VOIDED") return "destructive" as const;
  return "secondary" as const;
};

interface Props {
  pagoId: string;
  // Avisa al padre lo que respondió Bold (para resaltar la acción sugerida).
  onDatos?: (datos: DatosBoldPago) => void;
}

// Botón "Obtener datos de Bold" de /admin/pagos. Solo lectura: muestra lo que
// Bold reporta y qué resolución coincide; la decisión la toma el admin.
export const ConsultaBoldPago = ({ pagoId, onDatos }: Props) => {
  const obtenerDatosBold = usePagosStore((s) => s.obtenerDatosBold);
  const [cargando, setCargando] = useState(false);
  const [datos, setDatos] = useState<DatosBoldPago | null>(null);
  const [error, setError] = useState<string | null>(null);

  const consultar = async () => {
    setCargando(true);
    setError(null);
    try {
      const d = await obtenerDatosBold(pagoId);
      setDatos(d);
      onDatos?.(d);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo consultar a Bold.");
    } finally {
      setCargando(false);
    }
  };

  return (
    <div className="space-y-2" data-testid={`consulta-bold-${pagoId}`}>
      <Button size="sm" variant="secondary" onClick={consultar} disabled={cargando}>
        {cargando ? (
          <Loader2 className="animate-spin" size={14} />
        ) : datos ? (
          <RefreshCw size={14} />
        ) : (
          <Search size={14} />
        )}
        {datos ? "Volver a consultar Bold" : "Obtener datos de Bold"}
      </Button>

      {error && <p className="text-xs text-destructive">{error}</p>}

      {datos && !datos.encontrado && (
        <p className="text-xs text-muted-foreground">
          Bold no tiene transacción para esta orden: el cliente no llegó a pagar (o Bold aún no la
          registra; puede tardar hasta 10 minutos).
        </p>
      )}

      {datos && datos.encontrado && (
        <div className="rounded-md border bg-muted/40 p-2 text-xs space-y-1 min-w-[220px]">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Bold:</span>
            <Badge variant={varianteEstado(datos.estadoBold)}>
              {ESTADO_BOLD[datos.estadoBold ?? ""] ?? datos.estadoBold ?? "—"}
            </Badge>
          </div>
          {datos.montoBold !== null && (
            <div>
              Monto: {formatCOP(datos.montoBold)}{" "}
              {datos.montoCoincide ? (
                <span className="text-green-700">✓ coincide</span>
              ) : (
                <span className="text-destructive font-medium">
                  ≠ esperado {formatCOP(datos.montoEsperado)}
                </span>
              )}
            </div>
          )}
          {datos.metodoPago && <div>Método: {datos.metodoPago}</div>}
          {/* Sin fecha: transaction_date de payment-voucher trae la hora de la
              consulta, no la del pago (comprobado contra producción). */}
          {datos.transaccionId && <div className="break-all">Transacción: {datos.transaccionId}</div>}
          <div className="pt-1 font-medium">
            {datos.sugerencia === "aprobado"
              ? "Sugerencia: marcar aprobado"
              : datos.sugerencia === "rechazado"
                ? "Sugerencia: marcar rechazado"
                : "Sin desenlace todavía: espera y vuelve a consultar"}
          </div>
        </div>
      )}
    </div>
  );
};
