import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailProvider, EnviarCorreoParams } from './email-provider.interface';

const RESEND_API_URL = 'https://api.resend.com/emails';
const REMITENTE_POR_DEFECTO = 'ObraRed <onboarding@resend.dev>';
const TIMEOUT_MS = 10_000;

// Única clase que sabe que se usa Resend. Config leída vía ConfigService en cada
// envío (nunca a nivel de módulo; ver gotcha de JWT_SECRET en CLAUDE.md).
@Injectable()
export class ResendEmailProvider implements EmailProvider {
  constructor(private readonly configService: ConfigService) {}

  async enviar({ para, asunto, html, texto }: EnviarCorreoParams): Promise<void> {
    const apiKey = this.configService.get<string>('RESEND_API_KEY');
    if (!apiKey) {
      throw new Error('RESEND_API_KEY no está configurada');
    }
    const from =
      this.configService.get<string>('EMAIL_REMITENTE') || REMITENTE_POR_DEFECTO;

    const res = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ from, to: [para], subject: asunto, html, text: texto }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // No se incluye la API key ni los headers en el error.
      let detalle = '';
      try {
        detalle = (await res.text()).slice(0, 300);
      } catch {
        // ignorar
      }
      throw new Error(
        `El envío de correo falló con status ${res.status}${detalle ? `: ${detalle}` : ''}`,
      );
    }
  }
}
