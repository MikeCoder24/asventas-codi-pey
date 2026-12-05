-- ════════════════════════════════════════════════════════════════════════════
-- Requisitos mínimos para correr la integración FUERA de ASVENTAS
-- ════════════════════════════════════════════════════════════════════════════
-- En ASVENTAS esto ya existe (con más cosas: dueño + trabajadores, ventas,
-- planes). Aquí va lo mínimo para que 01_codi.sql y 02_codi_metodo.sql
-- corran en un proyecto de Supabase vacío.
--
-- ⚠️ Solo para un proyecto de prueba. En un proyecto real, adapta
-- `mi_negocio_id()` a tu modelo (en ASVENTAS, el trabajador devuelve el id
-- de su patrón para cobrar a la cuenta del negocio).
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

-- Perfil de usuario (en ASVENTAS tiene plan, tipo de cuenta, etc.).
CREATE TABLE IF NOT EXISTS public.users (
  id    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT
);

-- ¿De qué negocio soy? Versión mínima: cada usuario es su propio negocio.
CREATE OR REPLACE FUNCTION public.mi_negocio_id()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid();
$$;

REVOKE ALL ON FUNCTION public.mi_negocio_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mi_negocio_id() TO authenticated;

-- Métodos de pago de las ventas (02_codi_metodo.sql le agrega 'codi').
DO $$ BEGIN
  CREATE TYPE public.metodo_pago AS ENUM ('efectivo', 'tarjeta', 'transferencia');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
