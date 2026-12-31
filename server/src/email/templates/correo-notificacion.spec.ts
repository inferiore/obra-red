import { renderCorreoNotificacion, tipoTieneCorreo } from './correo-notificacion';
import { escaparHtml } from './escape-html';

describe('templates de correo', () => {
  it('escapa HTML', () => {
    expect(escaparHtml(`<a href="x">&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;',
    );
  });

  it('genera html y texto con asunto del tipo y link a /dashboard', () => {
    const r = renderCorreoNotificacion({
      tipo: 'nueva_oferta',
      mensaje: 'Hola mundo',
      appUrl: 'https://app.test/',
    });
    expect(r.asunto).toBe('Recibiste una nueva oferta en tu solicitud');
    expect(r.html).toContain('href="https://app.test/dashboard"');
    expect(r.html).toContain('Hola mundo');
    expect(r.texto).toContain('Ver en ObraRed: https://app.test/dashboard');
    expect(r.texto).toContain('Hola mundo');
  });

  it('no renderiza HTML del mensaje de usuario', () => {
    const r = renderCorreoNotificacion({
      tipo: 'solicitud_abandonada',
      mensaje: 'Motivo: <script>alert(1)</script>',
      appUrl: 'http://x',
    });
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('&lt;script&gt;');
  });

  it('indica el destinatario original en modo prueba', () => {
    const r = renderCorreoNotificacion({
      tipo: 'pago_aprobado',
      mensaje: 'm',
      appUrl: 'http://x',
      destinatarioOriginal: 'a@b.co',
    });
    expect(r.asunto).toContain('[Para: a@b.co]');
    expect(r.html).toContain('a@b.co');
    expect(r.texto).toContain('a@b.co');
  });

  it('lista blanca y tipo desconocido', () => {
    expect(tipoTieneCorreo('nueva_oferta')).toBe(true);
    expect(tipoTieneCorreo('nuevo_mensaje')).toBe(false);
    expect(tipoTieneCorreo('toString')).toBe(false);
    expect(() =>
      renderCorreoNotificacion({ tipo: 'nuevo_mensaje', mensaje: 'x', appUrl: 'http://x' }),
    ).toThrow();
  });
});
