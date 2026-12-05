// ============================================================
//  ASVENTAS — Cobro con CoDi vía Pey (Supabase Edge Function)
//
//  La app NUNCA ve la llave de Pey: con ella se cobra a nombre de cualquier
//  negocio registrado. Todo pasa por aquí.
//
//  Acciones con sesión (POST { accion, ... }):
//    registrar  → solo el dueño. Registra su CLABE en Pey (Banxico tarda
//                 hasta 5 días hábiles en activarla).
//    cuenta     → refresca el estado de la cuenta con Pey.
//    quitar     → solo el dueño. Deja de usar la cuenta.
//    cobrar     → genera un QR por el monto exacto (dueño o trabajador).
//    cobro      → ¿ya pagaron? Mira la base y, si el webhook no ha llegado,
//                 le pregunta a Pey.
//    cancelar   → cierra un cobro. Si el pago ya había llegado, lo dice.
//
//  Sin sesión:
//    /webhook   → avisos de Pey, firmados con Standard Webhooks.
//
//  Desplegar (sin verificación de JWT: el webhook llega sin sesión):
//    npx supabase functions deploy codi --no-verify-jwt --project-ref <TU_PROJECT_REF>
//
//  Secretos (se teclean a mano, uno por comando; NUNCA van en el repo):
//    npx supabase secrets set PEY_API_KEY=...        --project-ref <TU_PROJECT_REF>
//    npx supabase secrets set PEY_WEBHOOK_SECRET=... --project-ref <TU_PROJECT_REF>
//
//  En el portal de Pey hay que registrar como webhook exactamente:
//    <SUPABASE_URL>/functions/v1/codi/webhook
// ============================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  registrarCuenta, verCuenta, crearQR, pagosDelQR, firmaValida, clabeValida,
  ErrorPey, type TransaccionPey,
} from './pey.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/** Cuánto vive un QR. Pey pide mínimo 360 s. */
const VIGENCIA_S = 600;
/** No preguntarle a Pey más seguido que esto por el mismo cobro. */
const REVISAR_CADA_MS = 6_000;
/** Freno contra abuso: QRs pendientes por negocio en 10 minutos. */
const MAX_PENDIENTES = 30;
const MONTO_MAX = 1_000_000;

function json(cuerpo: unknown, status = 200) {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

const env = (clave: string) => Deno.env.get(clave) ?? '';

function admin() {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false },
  });
}

async function quienEs(autorizacion: string) {
  if (!autorizacion) return null;
  const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: autorizacion } },
  });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data: negocio } = await sb.rpc('mi_negocio_id');
  const ownerId = (negocio as string | null) ?? user.id;
  return { userId: user.id, ownerId, esDuenio: ownerId === user.id };
}

type Quien = NonNullable<Awaited<ReturnType<typeof quienEs>>>;

// ─── Entrada ────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const url = new URL(req.url);
  if (url.pathname.endsWith('/webhook')) return await webhook(req);

  try {
    const quien = await quienEs(req.headers.get('Authorization') ?? '');
    if (!quien) return json({ error: 'Sin sesión' }, 401);

    const llave = env('PEY_API_KEY');
    if (!llave) return json({ error: 'CoDi todavía no está disponible.' }, 503);

    const cuerpo = await req.json().catch(() => ({}));
    switch (String(cuerpo?.accion ?? '')) {
      case 'registrar': return await registrar(quien, llave, cuerpo);
      case 'cuenta':    return await cuenta(quien, llave);
      case 'quitar':    return await quitar(quien);
      case 'cobrar':    return await cobrar(quien, llave, cuerpo);
      case 'cobro':     return await estadoCobro(quien, llave, String(cuerpo?.id ?? ''), false);
      case 'cancelar':  return await estadoCobro(quien, llave, String(cuerpo?.id ?? ''), true);
      default:          return json({ error: 'Acción desconocida' }, 400);
    }
  } catch (e) {
    if (e instanceof ErrorPey) {
      console.error('codi pey:', e.status, e.tipo, e.message);
      return json({ error: traducir(e), codigo: e.tipo }, 400);
    }
    console.error('codi:', e);
    return json({ error: 'No se pudo completar la operación.' }, 500);
  }
});

/** Los errores de Pey llegan en inglés. */
function traducir(e: ErrorPey): string {
  switch (e.tipo) {
    case 'INVALID_CLABE':
      return 'Esa CLABE no es válida o su banco no acepta CoDi. Revísala o usa otra cuenta.';
    case 'CALL_LIMIT_REACHED':
      return 'Demasiados intentos seguidos. Espera un minuto.';
    case 'SERVICE_UNAVAILABLE':
    case 'FLAGS_UNAVAILABLE':
      return 'CoDi no responde en este momento. Inténtalo en unos minutos.';
    default:
      if (e.status >= 500) return 'CoDi no responde en este momento. Inténtalo en unos minutos.';
      return 'CoDi rechazó la operación. Revisa los datos e inténtalo de nuevo.';
  }
}

// ─── Cuenta del negocio ─────────────────────────────────────────────────────

async function registrar(quien: Quien, llave: string, cuerpo: Record<string, unknown>) {
  if (!quien.esDuenio) {
    return json({ error: 'Solo el dueño del negocio puede registrar la cuenta.' }, 403);
  }
  const titular = String(cuerpo?.titular ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const clabe   = String(cuerpo?.clabe ?? '').replace(/\D/g, '');
  const entidad = cuerpo?.entidad === 'BUSINESS' ? 'BUSINESS' : 'PERSON';
  const rfc     = String(cuerpo?.rfc ?? '').trim().toUpperCase();

  if (titular.length < 3) return json({ error: 'Escribe el nombre completo del titular de la cuenta.' }, 400);
  if (!clabeValida(clabe)) return json({ error: 'La CLABE debe tener 18 dígitos y ser válida.' }, 400);
  if (rfc && rfc.length !== (entidad === 'BUSINESS' ? 12 : 13)) {
    return json({
      error: entidad === 'BUSINESS'
        ? 'El RFC de una empresa tiene 12 caracteres.'
        : 'El RFC de una persona tiene 13 caracteres.',
    }, 400);
  }

  const r = await registrarCuenta(llave, {
    alias: `asv-${quien.ownerId}`.slice(0, 40),
    name: titular,
    clabe,
    entity: entidad,
    ...(rfc ? { taxId: rfc } : {}),
  });

  const { error } = await admin().from('codi_cuentas').upsert({
    owner_id: quien.ownerId,
    pey_cuenta_id: r.id,
    titular,
    clabe_final: clabe.slice(-4),
    entidad,
    estado: r.codiStatus ?? 'PENDING',
    error: null,
    creado: new Date().toISOString(),
    actualizado: new Date().toISOString(),
  });
  if (error) {
    console.error('codi registrar:', error);
    return json({ error: 'No se pudo guardar la cuenta.' }, 500);
  }
  return json({ ok: true, estado: r.codiStatus ?? 'PENDING' });
}

async function cuenta(quien: Quien, llave: string) {
  const sb = admin();
  const { data } = await sb.from('codi_cuentas')
    .select('pey_cuenta_id, estado').eq('owner_id', quien.ownerId).maybeSingle();
  if (!data) return json({ estado: null });

  const c = await verCuenta(llave, data.pey_cuenta_id);
  await sb.from('codi_cuentas').update({
    estado: c.codiStatus,
    error: c.codiStatus === 'ERROR' ? (c.errorMessage ?? 'Banxico rechazó el registro.') : null,
    actualizado: new Date().toISOString(),
  }).eq('owner_id', quien.ownerId);

  return json({ estado: c.codiStatus });
}

async function quitar(quien: Quien) {
  if (!quien.esDuenio) {
    return json({ error: 'Solo el dueño del negocio puede quitar la cuenta.' }, 403);
  }
  await admin().from('codi_cuentas').delete().eq('owner_id', quien.ownerId);
  return json({ ok: true });
}

// ─── Cobros ─────────────────────────────────────────────────────────────────

async function cobrar(quien: Quien, llave: string, cuerpo: Record<string, unknown>) {
  const monto = Math.round(Number(cuerpo?.monto) * 100) / 100;
  if (!Number.isFinite(monto) || monto <= 0 || monto > MONTO_MAX) {
    return json({ error: 'Monto inválido.' }, 400);
  }

  const sb = admin();
  const { data: cta } = await sb.from('codi_cuentas')
    .select('pey_cuenta_id, estado').eq('owner_id', quien.ownerId).maybeSingle();
  if (!cta) return json({ error: 'Primero registra tu cuenta en Integraciones → CoDi.' }, 409);
  if (cta.estado !== 'ACTIVE') {
    return json({ error: 'Tu cuenta CoDi todavía no está activa. Banxico tarda hasta 5 días hábiles.' }, 409);
  }

  const { count } = await sb.from('codi_cobros')
    .select('id', { count: 'exact', head: true })
    .eq('owner_id', quien.ownerId)
    .eq('estado', 'pendiente')
    .gt('creado', new Date(Date.now() - 10 * 60_000).toISOString());
  if ((count ?? 0) >= MAX_PENDIENTES) {
    return json({ error: 'Hay demasiados cobros esperando. Espera unos minutos.' }, 429);
  }

  const concepto = (String(cuerpo?.concepto ?? '').trim() || 'Compra').slice(0, 40);
  // Pey pide de 1 a 7 dígitos.
  const numRef = String(Math.floor(Math.random() * 9_000_000) + 1_000_000);
  const id = crypto.randomUUID();

  const qr = await crearQR(llave, {
    amount: monto,
    concept: concepto,
    expiration: VIGENCIA_S,
    numRef,
    bankAccountId: cta.pey_cuenta_id,
    metadata: { cobro: id, negocio: quien.ownerId },
  });

  const { error } = await sb.from('codi_cobros').insert({
    id,
    owner_id: quien.ownerId,
    creado_por: quien.userId,
    pey_cuenta_id: cta.pey_cuenta_id,
    pey_qr_id: qr.id,
    qr: qr.qrString,
    monto,
    concepto,
    num_ref: numRef,
    vence: new Date(Date.now() + VIGENCIA_S * 1000).toISOString(),
  });
  if (error) {
    console.error('codi cobrar:', error);
    return json({ error: 'No se pudo guardar el cobro.' }, 500);
  }

  return json({ id, qr: qr.qrString, monto, vence_en: VIGENCIA_S });
}

interface Cobro {
  id: string; pey_qr_id: string; monto: number; estado: string; revisado: string | null;
}

/**
 * Estado de un cobro. Si sigue pendiente y hace rato no se pregunta, se le
 * pregunta a Pey: así funciona aunque el webhook tarde o no llegue.
 * Con `cancelar`, siempre pregunta antes de cerrar: cancelar algo que ya se
 * pagó dejaría el dinero sin venta.
 */
async function estadoCobro(quien: Quien, llave: string, id: string, cancelar: boolean) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Falta el cobro.' }, 400);

  const sb = admin();
  const { data } = await sb.from('codi_cobros')
    .select('id, pey_qr_id, monto, estado, revisado')
    .eq('id', id).eq('owner_id', quien.ownerId).maybeSingle();
  if (!data) return json({ error: 'No existe ese cobro.' }, 404);

  const cobro = data as Cobro;
  if (cobro.estado !== 'pendiente') return json({ estado: cobro.estado });

  const toca = cancelar || !cobro.revisado
    || Date.now() - new Date(cobro.revisado).getTime() > REVISAR_CADA_MS;

  if (toca) {
    try {
      const pagos = await pagosDelQR(llave, cobro.pey_qr_id);
      const pago = pagos.find(p => p.status === 'PAID');
      if (pago && await marcarPagado(cobro, pago)) return json({ estado: 'pagado' });
      await sb.from('codi_cobros').update({ revisado: new Date().toISOString() }).eq('id', id);
    } catch (e) {
      // Al cancelar no se puede adivinar: mejor no cerrar algo que tal vez
      // ya se pagó.
      if (cancelar) throw e;
      console.error('codi revisar:', e);
    }
  }

  if (cancelar) {
    const { data: cerrado } = await sb.from('codi_cobros')
      .update({ estado: 'cancelado' })
      .eq('id', id).eq('estado', 'pendiente')
      .select('estado').maybeSingle();
    if (!cerrado) {
      // El webhook ganó la carrera.
      const { data: ahora } = await sb.from('codi_cobros').select('estado').eq('id', id).single();
      return json({ estado: ahora?.estado ?? 'pendiente' });
    }
    return json({ estado: 'cancelado' });
  }

  return json({ estado: 'pendiente' });
}

/**
 * Marca el cobro como pagado si el monto alcanza. Funciona aunque el cobro
 * se haya cancelado: si el dinero llegó, llegó, y el negocio tiene que verlo.
 */
async function marcarPagado(
  cobro: { id: string; monto: number },
  pago: Pick<TransaccionPey, 'id' | 'amount' | 'datePaid'>,
): Promise<boolean> {
  const pagado = Number(pago.amount);
  if (!(pagado + 0.005 >= Number(cobro.monto))) {
    console.error('codi: pago menor al cobro', cobro.id, pagado, cobro.monto);
    return false;
  }
  const cuando = typeof pago.datePaid === 'number'
    ? new Date(pago.datePaid * 1000).toISOString()
    : (pago.datePaid ? new Date(pago.datePaid).toISOString() : new Date().toISOString());

  // `.neq('pagado')`: si ya estaba pagado (webhook y consulta a la vez) no se
  // pisa la primera transacción. En los dos casos el cobro queda pagado.
  const { error } = await admin().from('codi_cobros').update({
    estado: 'pagado',
    pey_transaccion_id: pago.id || null,
    monto_pagado: pagado,
    pagado_en: cuando,
  }).eq('id', cobro.id).neq('estado', 'pagado');

  if (error) {
    // Transacción repetida (UNIQUE): un mismo pago no puede pagar dos cobros.
    console.error('codi marcarPagado:', error.message);
    return false;
  }
  return true;
}

// ─── Webhook ────────────────────────────────────────────────────────────────

async function webhook(req: Request) {
  if (req.method !== 'POST') return new Response('ok');
  const cuerpo = await req.text();

  if (!(await firmaValida(env('PEY_WEBHOOK_SECRET'), req.headers, cuerpo))) {
    // Solo los nombres de las cabeceras: nunca valores.
    console.error('codi webhook: firma inválida; cabeceras:', [...req.headers.keys()].join(','));
    return new Response('firma inválida', { status: 401 });
  }

  let evento: Record<string, any>;
  try { evento = JSON.parse(cuerpo); } catch { return new Response('json', { status: 400 }); }

  const sb = admin();
  const webhookId = req.headers.get('webhook-id') ?? '';
  const { error: dup } = await sb.from('codi_webhooks')
    .insert({ webhook_id: webhookId, tipo: String(evento?.type ?? ''), cuerpo: evento });
  if (dup) {
    // Ya procesado (o no se pudo guardar): Pey reintenta solo si no es 2xx.
    if (dup.code === '23505') return new Response('ok');
    console.error('codi webhook guardar:', dup.message);
    return new Response('error', { status: 500 });
  }

  try {
    switch (evento?.type) {
      case 'codi.qr.payment_received': {
        const { data } = await sb.from('codi_cobros')
          .select('id, monto').eq('pey_qr_id', String(evento.codiQrId ?? '')).maybeSingle();
        if (!data) {
          console.error('codi webhook: QR desconocido', evento.codiQrId);
          break;
        }
        await marcarPagado(data as { id: string; monto: number }, {
          id: String(evento.transactionId ?? ''),
          amount: Number(evento.amount),
          datePaid: evento.datePaid ?? null,
        });
        break;
      }
      case 'bank.account.updated': {
        await sb.from('codi_cuentas').update({
          estado: String(evento.codiStatus ?? 'ACTIVE'),
          error: null,
          actualizado: new Date().toISOString(),
        }).eq('pey_cuenta_id', String(evento.bankAccountId ?? ''));
        break;
      }
      default:
        // Otros eventos se guardan en codi_webhooks y se ignoran.
        break;
    }
  } catch (e) {
    console.error('codi webhook:', e);
    // Se borra para que el reintento de Pey sí se procese.
    await sb.from('codi_webhooks').delete().eq('webhook_id', webhookId);
    return new Response('error', { status: 500 });
  }

  return new Response('ok');
}
