import { escaparHtml } from './escape-html';

export interface LayoutBaseParams {
  titulo: string;
  // Texto plano (sin HTML); se escapa aquí.
  cuerpo: string;
  ctaTexto: string;
  ctaUrl: string;
  // Línea opcional previa al cuerpo (p. ej. modo prueba: "Para: x@y.com").
  nota?: string;
}

export interface CorreoRenderizado {
  html: string;
  texto: string;
}

const AYUDA_PREFERENCIAS =
  'Puedes desactivar estos correos en Perfil > Ajustes > Notificaciones.';

export function layoutBase({
  titulo,
  cuerpo,
  ctaTexto,
  ctaUrl,
  nota,
}: LayoutBaseParams): CorreoRenderizado {
  const parrafos = (txt: string) =>
    escaparHtml(txt).replace(/\r?\n/g, '<br>');
  const notaHtml = nota
    ? `<p style="margin:0 0 16px;padding:8px 12px;background:#fff7e6;border-radius:4px;font-size:13px;color:#8a5a00;">${parrafos(nota)}</p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="es">
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;">
<tr><td style="padding:20px 24px;border-bottom:1px solid #e4e4e7;font-size:22px;font-weight:bold;color:#c2410c;">ObraRed</td></tr>
<tr><td style="padding:24px;color:#18181b;font-size:15px;line-height:1.5;">
${notaHtml}<h1 style="margin:0 0 12px;font-size:18px;">${escaparHtml(titulo)}</h1>
<p style="margin:0 0 24px;">${parrafos(cuerpo)}</p>
<a href="${escaparHtml(ctaUrl)}" style="display:inline-block;padding:12px 20px;background:#c2410c;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">${escaparHtml(ctaTexto)}</a>
</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #e4e4e7;font-size:12px;color:#71717a;line-height:1.5;">
Recibes este correo porque tienes una cuenta en ObraRed. No respondas a este correo. ${escaparHtml(AYUDA_PREFERENCIAS)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const texto = [
    'ObraRed',
    '',
    ...(nota ? [nota, ''] : []),
    titulo,
    '',
    cuerpo,
    '',
    `${ctaTexto}: ${ctaUrl}`,
    '',
    '--',
    'Recibes este correo porque tienes una cuenta en ObraRed. No respondas a este correo.',
    AYUDA_PREFERENCIAS,
  ].join('\n');

  return { html, texto };
}
