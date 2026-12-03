// Objeto `device_fingerprint` que pide Bold (API Pagos en Línea) para
// `POST /pagos/intentos` y `POST /pagos/:id/ejecutar` (usado para 3DS).
// El campo `ip` no se arma aquí: el backend lo completa con la IP de la
// request antes de reenviar a Bold.
export interface DeviceFingerprint {
  device_type: "DESKTOP" | "MOBILE";
  os: string;
  browser: string;
  java_enabled: false;
  language: string;
  color_depth: number;
  screen_height: number;
  screen_width: number;
  time_zone_offset: number;
}

const detectarOS = (userAgent: string): string => {
  if (/Windows/i.test(userAgent)) return "Windows";
  if (/Mac OS X/i.test(userAgent)) return "macOS";
  if (/Android/i.test(userAgent)) return "Android";
  if (/iPhone|iPad|iPod|iOS/i.test(userAgent)) return "iOS";
  if (/Linux/i.test(userAgent)) return "Linux";
  return "Desconocido";
};

const detectarBrowser = (userAgent: string): string => {
  if (/Edg\//i.test(userAgent)) return "Edge";
  if (/Chrome\//i.test(userAgent) && !/Edg\//i.test(userAgent)) return "Chrome";
  if (/Firefox\//i.test(userAgent)) return "Firefox";
  if (/Safari\//i.test(userAgent) && !/Chrome\//i.test(userAgent)) return "Safari";
  return "Desconocido";
};

export const armarDeviceFingerprint = (): DeviceFingerprint => {
  const userAgent = navigator.userAgent;
  return {
    device_type: /Mobi|Android/i.test(userAgent) ? "MOBILE" : "DESKTOP",
    os: detectarOS(userAgent),
    browser: detectarBrowser(userAgent),
    java_enabled: false,
    language: navigator.language,
    color_depth: window.screen.colorDepth,
    screen_height: window.screen.height,
    screen_width: window.screen.width,
    time_zone_offset: new Date().getTimezoneOffset(),
  };
};
