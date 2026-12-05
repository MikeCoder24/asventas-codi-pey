-- ════════════════════════════════════════════════════════════════════════════
-- CoDi (Cobro Digital de Banxico) vía Pey
-- ════════════════════════════════════════════════════════════════════════════
-- Cada negocio registra SU CLABE. Al cobrar se genera un QR CoDi por el monto
-- exacto; el cliente lo escanea con la app de su banco y el dinero cae
-- directo en la cuenta del negocio. ASVENTAS no toca el dinero.
--
--   • La llave de Pey vive SOLO en la Edge Function `codi` (secreto
--     PEY_API_KEY). Todas las CLABE quedan bajo esa llave: por eso las tablas
--     van CERRADAS (RLS sin políticas) y la app solo pregunta por RPC.
--   • De la CLABE se guardan solo los últimos 4 dígitos: para pantalla basta,
--     y la completa ya la tiene Pey.
--   • La venta se guarda DESPUÉS de que el pago llega (igual que una
--     terminal de tarjeta) con método de pago propio `codi`
--     (02_codi_metodo.sql). El cobro queda ligado a la venta en
--     `codi_cobros.venta_id`.
--   • En TODOS los planes, Gratis incluido.
--
-- Requiere 00_requisitos.sql (`mi_negocio_id()` y la tabla `users`).
-- Se puede correr varias veces.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.codi_cuentas (
  owner_id      UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  -- ULID de la cuenta en Pey (`bankAccountId`).
  pey_cuenta_id TEXT        NOT NULL UNIQUE,
  titular       TEXT        NOT NULL,
  clabe_final   TEXT        NOT NULL,
  entidad       TEXT        NOT NULL CHECK (entidad IN ('PERSON', 'BUSINESS')),
  -- Lo que dice Pey/Banxico. Solo ACTIVE puede cobrar.
  estado        TEXT        NOT NULL DEFAULT 'PENDING'
                CHECK (estado IN ('PENDING', 'PROCESSING', 'ACTIVE', 'ERROR')),
  error         TEXT,
  creado        TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.codi_cobros (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id           UUID        NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  creado_por         UUID,
  pey_cuenta_id      TEXT        NOT NULL,
  -- IDC que asigna Banxico al QR. El webhook lo trae como `codiQrId`.
  pey_qr_id          TEXT        NOT NULL UNIQUE,
  qr                 TEXT        NOT NULL,
  monto              NUMERIC(12,2) NOT NULL CHECK (monto > 0),
  concepto           TEXT,
  num_ref            TEXT,
  estado             TEXT        NOT NULL DEFAULT 'pendiente'
                     CHECK (estado IN ('pendiente', 'pagado', 'cancelado')),
  pey_transaccion_id TEXT UNIQUE,
  monto_pagado       NUMERIC(12,2),
  pagado_en          TIMESTAMPTZ,
  -- Id de la venta que se guardó con este pago. NULL con estado 'pagado' =
  -- el dinero llegó pero la venta no se registró (se cerró la app, se
  -- canceló justo cuando pagaban). La pantalla de CoDi los enseña.
  venta_id           TEXT,
  -- Última vez que se le preguntó a Pey (respaldo si el webhook no llega).
  revisado           TIMESTAMPTZ,
  creado             TIMESTAMPTZ NOT NULL DEFAULT now(),
  vence              TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS codi_cobros_owner_creado
  ON public.codi_cobros (owner_id, creado DESC);

-- Webhooks ya procesados (`webhook-id` de Standard Webhooks): si Pey reintenta,
-- no se procesa dos veces.
CREATE TABLE IF NOT EXISTS public.codi_webhooks (
  webhook_id TEXT PRIMARY KEY,
  tipo       TEXT,
  cuerpo     JSONB,
  recibido   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.codi_cuentas  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codi_cobros   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codi_webhooks ENABLE ROW LEVEL SECURITY;

-- Sin políticas a propósito: solo la Edge Function (service_role) entra.
REVOKE ALL ON public.codi_cuentas  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.codi_cobros   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.codi_webhooks FROM PUBLIC, anon, authenticated;

-- ── Lo que la app puede saber ──────────────────────────────────────────────
-- El trabajador ve la cuenta del negocio de su patrón: él también cobra.
CREATE OR REPLACE FUNCTION public.codi_mi_estado()
RETURNS JSON LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT json_build_object(
              'conectada',   TRUE,
              'estado',      c.estado,
              'titular',     c.titular,
              'clabe_final', c.clabe_final,
              'error',       c.error,
              'desde',       c.creado)
       FROM public.codi_cuentas c
      WHERE c.owner_id = public.mi_negocio_id()),
    json_build_object(
      'conectada', FALSE, 'estado', NULL, 'titular', NULL,
      'clabe_final', NULL, 'error', NULL, 'desde', NULL)
  );
$$;

REVOKE ALL ON FUNCTION public.codi_mi_estado() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.codi_mi_estado() TO authenticated;

-- Últimos cobros del negocio, para conciliar.
CREATE OR REPLACE FUNCTION public.codi_mis_cobros()
RETURNS TABLE (id UUID, monto NUMERIC, estado TEXT, creado TIMESTAMPTZ,
               pagado_en TIMESTAMPTZ, con_venta BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.monto, c.estado, c.creado, c.pagado_en, c.venta_id IS NOT NULL
    FROM public.codi_cobros c
   WHERE c.owner_id = public.mi_negocio_id()
     -- Los pendientes vencidos y los cancelados sin pago no le dicen nada.
     AND (c.estado = 'pagado' OR c.vence > now())
   ORDER BY c.creado DESC
   LIMIT 30;
$$;

REVOKE ALL ON FUNCTION public.codi_mis_cobros() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.codi_mis_cobros() TO authenticated;

-- Ata la venta al cobro que la pagó. Una sola vez, y solo si ya está pagado.
CREATE OR REPLACE FUNCTION public.codi_ligar_venta(p_cobro UUID, p_venta TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.codi_cobros
     SET venta_id = left(p_venta, 64)
   WHERE id = p_cobro
     AND owner_id = public.mi_negocio_id()
     AND estado = 'pagado'
     AND venta_id IS NULL;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.codi_ligar_venta(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.codi_ligar_venta(UUID, TEXT) TO authenticated;

COMMIT;

-- ── CONSULTAS ÚTILES (solo lectura) ───────────────────────────────────────
-- Cuentas registradas y su estado:
--   SELECT u.email, c.estado, c.error, c.creado
--     FROM public.codi_cuentas c JOIN auth.users u ON u.id = c.owner_id
--    ORDER BY c.creado DESC;
--
-- Pagos que llegaron sin venta registrada:
--   SELECT u.email, c.monto, c.pagado_en
--     FROM public.codi_cobros c JOIN auth.users u ON u.id = c.owner_id
--    WHERE c.estado = 'pagado' AND c.venta_id IS NULL;
