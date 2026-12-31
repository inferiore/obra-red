// Directorio donde se guardan los binarios subidos. Se lee en cada llamada
// (no a nivel de módulo) para que los e2e puedan aislarlo por worker de Jest
// con UPLOADS_DIR; en producción no se define y sigue siendo './uploads'.
export const uploadsDir = (): string => process.env.UPLOADS_DIR || './uploads';
