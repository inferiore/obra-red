// Permite leer el body crudo capturado en bootstrap.ts (callback `verify` del
// parser JSON global) desde el controller del webhook de Bold, que necesita
// el buffer exacto para verificar la firma HMAC.
declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

export {};
