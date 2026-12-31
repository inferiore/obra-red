import { describe, it, expect } from "vitest";
import { sugerirMontos, validarConciliacion } from "@/lib/conciliacion";

const base = { monto: 189000, montoBase: 180000, contexto: {} };

describe("sugerirMontos", () => {
  it.each(["cancelacion", "abandono", "disputa_cliente"] as const)("%s: todo al cliente", (origen) => {
    expect(sugerirMontos({ ...base, origenConciliacion: origen })).toEqual({
      huboCobro: true,
      montoDevueltoCliente: 189000,
      montoPagadoTrabajador: 0,
      montoRetenidoObraRed: 0,
    });
  });

  it("disputa_mitad: 50/50 del base y la tarifa a ObraRed", () => {
    expect(sugerirMontos({ ...base, origenConciliacion: "disputa_mitad" })).toEqual({
      huboCobro: true,
      montoDevueltoCliente: 90000,
      montoPagadoTrabajador: 90000,
      montoRetenidoObraRed: 9000,
    });
  });

  it("disputa_mitad con base impar: el peso residual va a ObraRed y suma el total", () => {
    const s = sugerirMontos({ origenConciliacion: "disputa_mitad", monto: 100001, montoBase: 100001 - 1000, contexto: {} });
    expect(s.montoDevueltoCliente + s.montoPagadoTrabajador + s.montoRetenidoObraRed).toBe(100001);
    expect(s.montoRetenidoObraRed).toBe(1001);
  });

  it("webhook tardío SALE_REJECTED: no hubo cobro", () => {
    const s = sugerirMontos({
      ...base,
      origenConciliacion: "webhook_tras_cancelacion",
      contexto: { eventoWebhookTrasCancelacion: "SALE_REJECTED" },
    });
    expect(s.huboCobro).toBe(false);
  });

  it.each([null, "conflicto_webhook", "fallo_aceptar"] as const)("%s: sin sugerencia", (origen) => {
    expect(sugerirMontos({ ...base, origenConciliacion: origen })).toEqual({
      huboCobro: true,
      montoDevueltoCliente: 0,
      montoPagadoTrabajador: 0,
      montoRetenidoObraRed: 0,
    });
  });
});

describe("validarConciliacion", () => {
  const ok = {
    huboCobro: true,
    montoDevueltoCliente: 189000,
    montoPagadoTrabajador: 0,
    montoRetenidoObraRed: 0,
    referencia: "R",
    nota: "n",
  };
  it("válido", () => expect(validarConciliacion(ok, 189000)).toBeNull());
  it("suma incorrecta", () =>
    expect(validarConciliacion({ ...ok, montoDevueltoCliente: 100 }, 189000)).toMatch(/sumar/));
  it("negativos o decimales", () => {
    expect(validarConciliacion({ ...ok, montoDevueltoCliente: -1, montoRetenidoObraRed: 189001 }, 189000)).toMatch(/enteros/);
    expect(validarConciliacion({ ...ok, montoDevueltoCliente: 1.5 }, 189000)).toMatch(/enteros/);
  });
  it("referencia obligatoria si sale dinero", () =>
    expect(validarConciliacion({ ...ok, referencia: " " }, 189000)).toMatch(/referencia/i));
  it("referencia no exigida si todo queda en ObraRed", () =>
    expect(
      validarConciliacion(
        { ...ok, montoDevueltoCliente: 0, montoRetenidoObraRed: 189000, referencia: "" },
        189000,
      ),
    ).toBeNull());
  it("nota obligatoria", () => expect(validarConciliacion({ ...ok, nota: "" }, 189000)).toMatch(/nota/i));
  it("sin cobro: montos en 0, sin referencia", () => {
    const sc = { ...ok, huboCobro: false, montoDevueltoCliente: 0, referencia: "" };
    expect(validarConciliacion(sc, 189000)).toBeNull();
    expect(validarConciliacion({ ...sc, montoRetenidoObraRed: 5 }, 189000)).toMatch(/0/);
  });
});
