// Único lugar que lee VITE_FEATURE_BOTON_PAGOS. Es una env var de build (no
// runtime): cambiarla requiere rebuild + redeploy, no hay UI de admin ni
// config en BD (ver specs/2026-12-06-boton-pagos-bold-feature-flag.md).
export const BOTON_PAGOS_ACTIVO = import.meta.env.VITE_FEATURE_BOTON_PAGOS === "true";
