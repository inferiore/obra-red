// Contrato de proveedor de correo: el resto del código (NotificacionesService)
// depende solo de esta interfaz, nunca de un proveedor concreto, para poder
// cambiar de proveedor escribiendo otra clase y cambiando el `useClass` en
// EmailModule.
export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');

export interface EnviarCorreoParams {
  para: string;
  asunto: string;
  html: string;
  texto: string;
}

export interface EmailProvider {
  // Lanza si el envío falla; quien llama decide cómo manejar el error.
  enviar(params: EnviarCorreoParams): Promise<void>;
}
