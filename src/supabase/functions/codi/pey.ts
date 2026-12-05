// ============================================================
//  ASVENTAS — Cliente mínimo de la API de Pey (CoDi)
//  Docs: https://docs.pey.mx  (no tiene sandbox: se prueba en producción
//  con $0.01 o con su CLABE de prueba)
// ============================================================

const BASE = 'https://api.pey.mx';

export class ErrorPey extends Error {
  constructor(public status: number, public tipo: string, mensaje: string) {
    super(mensaje);
  }
}

async function pedir<T>(llave: string, metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown): Promise<T> {
  const r = await fetch(BASE + ruta, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${llave}`,
      'Content-Type': 'application/json',
    },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(15_000),
  });
  const texto = await r.text();
  let datos: any = null;
  try { datos = texto ? JSON.parse(texto) : null; } catch { /* no era JSON */ }

  if (!r.ok) {
    const err = datos?.error ?? datos ?? {};
    throw new ErrorPey(
      r.status,
      String(err?.type ?? err?.code ?? ''),
      String(err?.message ?? (texto.slice(0, 200) || `HTTP ${r.status}`)),
    );
  }
  return datos as T;
}

// ─── Cuentas ────────────────────────────────────────────────────────────────

export type EstadoCuenta = 'PENDING' | 'PROCESSING' | 'ACTIVE' | 'ERROR';

export function registrarCuenta(llave: string, c: {
  alias: string; name: string; clabe: string;
  entity: 'PERSON' | 'BUSINESS'; taxId?: string;
}) {
  return pedir<{ id: string; codiStatus: EstadoCuenta }>(llave, 'POST', '/bank-account', c);
}

export function verCuenta(llave: string, id: string) {
  return pedir<{ id: string; codiStatus: EstadoCuenta; errorMessage?: string | null }>(
    llave, 'GET', `/bank-account/${encodeURIComponent(id)}`,
  );
}

// ─── Cobros ─────────────────────────────────────────────────────────────────

export function crearQR(llave: string, q: {
  amount: number; concept: string; expiration: number; numRef: string;
  bankAccountId: string; metadata?: Record<string, string>;
}) {
  return pedir<{ id: string; qrString: string }>(llave, 'POST', '/codi/qr', q);
}

export interface TransaccionPey {
  id: string;
  status: 'PENDING' | 'PAID' | string;
  amount: number;
  datePaid?: number | string | null;
}

/** Pagos de un QR (más recientes primero). Respaldo del webhook. */
export async function pagosDelQR(llave: string, qrId: string): Promise<TransaccionPey[]> {
  const r = await pedir<{ items?: TransaccionPey[] }>(
    llave, 'GET', `/transaction/codi/qr/${encodeURIComponent(qrId)}`,
  );
  return r?.items ?? [];
}

// ─── Webhooks (Standard Webhooks) ───────────────────────────────────────────
//
// Firma = base64(HMAC-SHA256(secreto, `${id}.${timestamp}.${cuerpo}`)).
// El secreto viene como "whsec_<base64>". La cabecera puede traer varias
// firmas separadas por espacio, cada una "v1,<base64>".

const TOLERANCIA_S = 5 * 60;

export async function firmaValida(
  secreto: string,
  cabeceras: Headers,
  cuerpo: string,
): Promise<boolean> {
  const id    = cabeceras.get('webhook-id') ?? '';
  const ts    = cabeceras.get('webhook-timestamp') ?? '';
  const firma = cabeceras.get('webhook-signature') ?? '';
  if (!id || !ts || !firma || !secreto) return false;

  const segundos = Number(ts);
  if (!Number.isFinite(segundos)) return false;
  if (Math.abs(Date.now() / 1000 - segundos) > TOLERANCIA_S) return false;

  let clave: Uint8Array;
  try {
    const b64 = secreto.startsWith('whsec_') ? secreto.slice(6) : secreto;
    clave = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  } catch {
    return false;
  }

  const llave = await crypto.subtle.importKey(
    'raw', clave, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const bytes = new Uint8Array(await crypto.subtle.sign(
    'HMAC', llave, new TextEncoder().encode(`${id}.${ts}.${cuerpo}`),
  ));
  const esperada = btoa(String.fromCharCode(...bytes));

  return firma.split(' ').some(f => {
    const [version, valor] = f.split(',', 2);
    return version === 'v1' && !!valor && iguales(valor, esperada);
  });
}

/** Comparación en tiempo constante. */
function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ─── CLABE ──────────────────────────────────────────────────────────────────

/** 18 dígitos con dígito verificador válido (pesos 3-7-1). */
export function clabeValida(clabe: string): boolean {
  if (!/^\d{18}$/.test(clabe)) return false;
  const pesos = [3, 7, 1];
  let suma = 0;
  for (let i = 0; i < 17; i++) suma += (Number(clabe[i]) * pesos[i % 3]) % 10;
  return (10 - (suma % 10)) % 10 === Number(clabe[17]);
}
