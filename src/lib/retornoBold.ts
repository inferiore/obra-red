// Retorno desde el checkout de Bold (Botón de pagos). Al terminar, Bold
// redirige a `data-redirection-url` agregando `bold-order-id` y
// `bold-tx-status`. Ese status lo escribe la URL (cualquiera puede
// alterarlo), así que solo se usa el order-id para encontrar el Pago local y
// consultar su estado real en el backend (que decide el webhook).
//
// sessionStorage, igual que la sesión (authStore): la redirección ocurre en la
// misma pestaña, así que el mapeo orderId -> pagoId sigue ahí al volver.

const PREFIJO = "obrared:bold-orden:";

export const PARAM_ORDEN_BOLD = "bold-order-id";
export const PARAM_ESTADO_BOLD = "bold-tx-status";

export const RUTA_RETORNO_BOLD = "/dashboard";

export const guardarOrdenBold = (orderId: string, pagoId: string) => {
  try {
    sessionStorage.setItem(PREFIJO + orderId, pagoId);
  } catch {
    // Storage lleno o bloqueado: el retorno mostrará el aviso genérico.
  }
};

export const leerOrdenBold = (orderId: string): string | null => {
  try {
    return sessionStorage.getItem(PREFIJO + orderId);
  } catch {
    return null;
  }
};

export const borrarOrdenBold = (orderId: string) => {
  try {
    sessionStorage.removeItem(PREFIJO + orderId);
  } catch {
    // nada
  }
};

// Bold exige que la URL de redirección empiece por https:// (en dev sobre
// http://localhost se omite y Bold usa su comportamiento por defecto).
export const urlRetornoBold = (origin: string): string | null =>
  origin.startsWith("https://") ? `${origin}${RUTA_RETORNO_BOLD}` : null;
