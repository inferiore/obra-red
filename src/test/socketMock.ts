import { vi } from "vitest";

type Listener = (...args: unknown[]) => void;

// Socket falso para tests: reemplaza a `io()` de socket.io-client con
//   vi.mock("socket.io-client", async () => ({ io: (await import("@/test/socketMock")).ioMock }));
export class FakeSocket {
  listeners = new Map<string, Set<Listener>>();
  managerListeners = new Map<string, Set<Listener>>();
  active = true;
  connected = false;
  disconnect = vi.fn(() => {
    this.connected = false;
  });
  connect = vi.fn(() => {
    this.active = true;
  });
  io = {
    on: (evento: string, cb: Listener) => {
      this.add(this.managerListeners, evento, cb);
    },
  };

  constructor(
    public url: string,
    public opts: Record<string, unknown>,
  ) {}

  private add(mapa: Map<string, Set<Listener>>, evento: string, cb: Listener) {
    const set = mapa.get(evento) ?? new Set<Listener>();
    set.add(cb);
    mapa.set(evento, set);
  }

  on(evento: string, cb: Listener) {
    this.add(this.listeners, evento, cb);
    return this;
  }

  removeAllListeners() {
    this.listeners.clear();
    return this;
  }

  // --- helpers de test: simulan al servidor / la red ---
  recibir(evento: string, ...args: unknown[]) {
    this.listeners.get(evento)?.forEach((cb) => cb(...args));
  }
  simularConnect() {
    this.connected = true;
    this.recibir("connect");
  }
  simularDisconnect(reason = "transport close") {
    this.connected = false;
    this.recibir("disconnect", reason);
  }
  simularReconnectFailed() {
    this.active = false;
    this.managerListeners.get("reconnect_failed")?.forEach((cb) => cb());
  }
}

export const sockets: FakeSocket[] = [];

export const ioMock = vi.fn((url: string, opts: Record<string, unknown>) => {
  const s = new FakeSocket(url, opts);
  sockets.push(s);
  return s;
});

export const ultimoSocket = (): FakeSocket => sockets[sockets.length - 1];

export const resetSockets = () => {
  sockets.length = 0;
  ioMock.mockClear();
};
