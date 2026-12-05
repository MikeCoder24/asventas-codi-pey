-- ════════════════════════════════════════════════════════════════════════════
-- CoDi como método de pago propio
-- ════════════════════════════════════════════════════════════════════════════
-- Primero se registraba como 'transferencia'. El dueño lo quiere aparte en el
-- cobro y en reportes (decisión 2 dic 2026).
--
-- ⚠️ CORRERLA ANTES DE PUBLICAR LA VERSIÓN QUE TRAE "CoDi" EN EL COBRO: si la
-- app manda 'codi' y el ENUM no lo tiene, la venta se rechaza.
--
-- Va sola y sin BEGIN: Postgres no deja usar un valor nuevo de ENUM en la
-- misma transacción en que se agrega (ver migration_fiado_enum.sql).
-- La vista `resumen_ventas_diario` no se toca: la app no la usa.
-- Se puede correr varias veces.
-- ════════════════════════════════════════════════════════════════════════════

ALTER TYPE public.metodo_pago ADD VALUE IF NOT EXISTS 'codi';
