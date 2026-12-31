import { JwtService } from '@nestjs/jwt';
import { RealtimeGateway, SALA_ADMIN } from './realtime.gateway';
import { RealtimeService } from './realtime.service';

describe('RealtimeGateway', () => {
  const jwt = new JwtService({});
  const secret = process.env.JWT_SECRET ?? 'dev-secret-change-me';
  let gateway: RealtimeGateway;

  const fakeSocket = (token?: unknown) => ({
    id: Math.random().toString(36),
    handshake: { auth: token === undefined ? {} : { token } },
    data: {} as Record<string, any>,
    join: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn(),
  });
  const firmar = (payload: object, opts: object = { expiresIn: '1h' }) =>
    jwt.signAsync(payload, { secret, ...opts });

  beforeEach(() => {
    gateway = new RealtimeGateway(jwt);
  });

  it('rechaza sin token', async () => {
    const s = fakeSocket();
    await gateway.handleConnection(s as any);
    expect(s.disconnect).toHaveBeenCalledWith(true);
    expect(s.join).not.toHaveBeenCalled();
  });

  it('rechaza un token inválido (firma ajena)', async () => {
    const s = fakeSocket(await jwt.signAsync({ username: 'a' }, { secret: 'otro' }));
    await gateway.handleConnection(s as any);
    expect(s.disconnect).toHaveBeenCalledWith(true);
    expect(s.join).not.toHaveBeenCalled();
  });

  it('rechaza un token expirado', async () => {
    const s = fakeSocket(await firmar({ username: 'a', role: 'cliente' }, { expiresIn: -10 }));
    await gateway.handleConnection(s as any);
    expect(s.disconnect).toHaveBeenCalledWith(true);
    expect(s.join).not.toHaveBeenCalled();
  });

  it('rechaza un token que no es string', async () => {
    const s = fakeSocket(123);
    await gateway.handleConnection(s as any);
    expect(s.disconnect).toHaveBeenCalledWith(true);
  });

  it('token válido de cliente: solo user:<username>, nunca rol:admin', async () => {
    const s = fakeSocket(await firmar({ sub: 1, username: 'cli', role: 'cliente', name: 'C' }));
    await gateway.handleConnection(s as any);
    expect(s.disconnect).not.toHaveBeenCalled();
    expect(s.join).toHaveBeenCalledTimes(1);
    expect(s.join).toHaveBeenCalledWith('user:cli');
    expect(s.data.user.username).toBe('cli');
    gateway.handleDisconnect(s as any);
  });

  it('token válido de admin: user:<username> y rol:admin', async () => {
    const s = fakeSocket(await firmar({ sub: 2, username: 'adm', role: 'admin', name: 'A' }));
    await gateway.handleConnection(s as any);
    expect(s.join).toHaveBeenCalledWith('user:adm');
    expect(s.join).toHaveBeenCalledWith(SALA_ADMIN);
    gateway.handleDisconnect(s as any);
  });

  it('desconecta al expirar el token', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const s = fakeSocket(await firmar({ username: 'cli', role: 'cliente' }, { expiresIn: 2 }));
      await gateway.handleConnection(s as any);
      expect(s.disconnect).not.toHaveBeenCalled();
      jest.advanceTimersByTime(3000);
      expect(s.disconnect).toHaveBeenCalledWith(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('handleDisconnect cancela el temporizador de expiración', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const s = fakeSocket(await firmar({ username: 'cli', role: 'cliente' }, { expiresIn: 2 }));
      await gateway.handleConnection(s as any);
      gateway.handleDisconnect(s as any);
      jest.advanceTimersByTime(5000);
      expect(s.disconnect).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('no registra manejadores de mensajes del cliente (solo servidor -> cliente)', () => {
    const proto = RealtimeGateway.prototype as any;
    for (const k of Object.getOwnPropertyNames(proto).filter((n) => typeof proto[n] === 'function')) {
      expect(Reflect.getMetadata('__isMessageMapping', proto[k])).toBeUndefined();
    }
  });
});

describe('RealtimeService', () => {
  const crear = (server: any) => new RealtimeService({ server } as unknown as RealtimeGateway);

  it('emitirA emite a la sala user:<username>', () => {
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    crear({ to }).emitirA('ana', 'x:y', { a: 1 });
    expect(to).toHaveBeenCalledWith('user:ana');
    expect(emit).toHaveBeenCalledWith('x:y', { a: 1 });
  });

  it('emitirAAdmins emite a rol:admin', () => {
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    crear({ to }).emitirAAdmins('x:y', { a: 1 });
    expect(to).toHaveBeenCalledWith('rol:admin');
    expect(emit).toHaveBeenCalledWith('x:y', { a: 1 });
  });

  it('nunca lanza, ni con servidor ausente ni si emit falla', () => {
    const roto = crear({
      to: () => {
        throw new Error('boom');
      },
    });
    expect(() => roto.emitirA('a', 'e', {})).not.toThrow();
    expect(() => roto.emitirAAdmins('e', {})).not.toThrow();
    expect(() => crear(undefined).emitirA('a', 'e', {})).not.toThrow();
  });
});
