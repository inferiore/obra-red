import { ConfigService } from '@nestjs/config';
import { ResendEmailProvider } from './resend-email.provider';

describe('ResendEmailProvider', () => {
  const params = { para: 'a@b.co', asunto: 'As', html: '<p>h</p>', texto: 't' };
  let env: Record<string, string | undefined>;
  let provider: ResendEmailProvider;
  let fetchMock: jest.Mock;
  const originalFetch = global.fetch;

  beforeEach(() => {
    env = { RESEND_API_KEY: 're_secreta', EMAIL_REMITENTE: 'ObraRed <n@d.co>' };
    provider = new ResendEmailProvider({ get: (k: string) => env[k] } as unknown as ConfigService);
    fetchMock = jest.fn().mockResolvedValue({ ok: true, text: async () => '' });
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('hace POST a la API con key, remitente y cuerpo', async () => {
    await provider.enviar(params);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer re_secreta');
    expect(JSON.parse(init.body)).toEqual({
      from: 'ObraRed <n@d.co>',
      to: ['a@b.co'],
      subject: 'As',
      html: '<p>h</p>',
      text: 't',
    });
  });

  it('usa el remitente por defecto', async () => {
    delete env.EMAIL_REMITENTE;
    await provider.enviar(params);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).from).toBe(
      'ObraRed <onboarding@resend.dev>',
    );
  });

  it('lanza si falta la API key sin llamar a fetch', async () => {
    delete env.RESEND_API_KEY;
    await expect(provider.enviar(params)).rejects.toThrow('RESEND_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lanza con el status si la API responde error, sin filtrar la key', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 422, text: async () => 'invalid' });
    const err = (await provider.enviar(params).catch((e) => e)) as Error;
    expect(err.message).toContain('422');
    expect(err.message).not.toContain('re_secreta');
  });
});
