// ============================================================
//  ASVENTAS — Cliente del cobro con CoDi (vía Pey)
//
//  La app no conoce la llave de Pey: todo pasa por la Edge Function `codi`.
//  Ver src/supabase/migrations/01_codi.sql y src/supabase/functions/codi/index.ts.
//
//  Fuera de ASVENTAS: `supabase` es tu cliente de supabase-js con la sesión
//  del usuario, y `hayInternet()` cualquier chequeo de conexión (p. ej.
//  @react-native-community/netinfo).
// ============================================================
import { supabase } from '@/lib/supabase';
import { hayInternet } from '@/lib/usuario';

export type EstadoCuentaCodi = 'PENDING' | 'PROCESSING' | 'ACTIVE' | 'ERROR';

export interface EstadoCodi {
  conectada: boolean;
  estado: EstadoCuentaCodi | null;
  titular: string | null;
  clabe_final: string | null;
  error: string | null;
  desde: string | null;
}

export interface CobroCodi {
  id: string;
  /** Lo que se pinta en el QR, tal cual lo da Banxico. */
  qr: string;
  monto: number;
  vence_en: number;
}

export type EstadoCobroCodi = 'pendiente' | 'pagado' | 'cancelado';

export interface CobroCodiResumen {
  id: string;
  monto: number;
  estado: EstadoCobroCodi;
  creado: string;
  pagado_en: string | null;
  con_venta: boolean;
}

const SIN_RED = 'CoDi necesita internet.';

const VACIO: EstadoCodi = {
  conectada: false, estado: null, titular: null, clabe_final: null, error: null, desde: null,
};

/** Cuenta CoDi del negocio. Nunca falla: sin datos = no conectada. */
export async function estadoCodi(): Promise<EstadoCodi> {
  const { data, error } = await supabase.rpc('codi_mi_estado');
  if (error || !data) return VACIO;
  return data as EstadoCodi;
}

async function llamar<T>(accion: string, extra: Record<string, unknown> = {}): Promise<T> {
  if (!(await hayInternet())) throw new Error(SIN_RED);
  const { data, error } = await supabase.functions.invoke('codi', { body: { accion, ...extra } });
  if (error) throw new Error(await motivo(error));
  return data as T;
}

/** El cuerpo trae el motivo en español; `invoke` solo da "non-2xx". */
async function motivo(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response })?.context;
  if (ctx && typeof ctx.json === 'function') {
    try {
      const cuerpo = await ctx.json();
      if (typeof cuerpo?.error === 'string') return cuerpo.error;
    } catch { /* sin cuerpo útil */ }
  }
  return 'No se pudo completar la operación. Inténtalo de nuevo.';
}

export function registrarCuentaCodi(d: {
  titular: string; clabe: string; entidad: 'PERSON' | 'BUSINESS'; rfc?: string;
}): Promise<{ ok: true; estado: EstadoCuentaCodi }> {
  return llamar('registrar', d);
}

export function revisarCuentaCodi(): Promise<{ estado: EstadoCuentaCodi | null }> {
  return llamar('cuenta');
}

export function quitarCuentaCodi(): Promise<{ ok: true }> {
  return llamar('quitar');
}

export function crearCobroCodi(monto: number, concepto: string): Promise<CobroCodi> {
  return llamar('cobrar', { monto, concepto });
}

export function estadoCobroCodi(id: string): Promise<{ estado: EstadoCobroCodi }> {
  return llamar('cobro', { id });
}

/** Cierra el cobro. Si el pago ya había llegado, devuelve 'pagado'. */
export function cancelarCobroCodi(id: string): Promise<{ estado: EstadoCobroCodi }> {
  return llamar('cancelar', { id });
}

/** Ata la venta guardada al cobro que la pagó. No es crítico: no lanza. */
export async function ligarVentaCodi(cobroId: string, ventaId: string): Promise<void> {
  try {
    await supabase.rpc('codi_ligar_venta', { p_cobro: cobroId, p_venta: String(ventaId) });
  } catch { /* la venta ya se guardó; esto solo es para conciliar */ }
}

export async function misCobrosCodi(): Promise<CobroCodiResumen[]> {
  const { data, error } = await supabase.rpc('codi_mis_cobros');
  if (error || !data) return [];
  return data as CobroCodiResumen[];
}

/** 18 dígitos con dígito verificador válido (pesos 3-7-1). */
export function clabeValida(clabe: string): boolean {
  if (!/^\d{18}$/.test(clabe)) return false;
  const pesos = [3, 7, 1];
  let suma = 0;
  for (let i = 0; i < 17; i++) suma += (Number(clabe[i]) * pesos[i % 3]) % 10;
  return (10 - (suma % 10)) % 10 === Number(clabe[17]);
}
