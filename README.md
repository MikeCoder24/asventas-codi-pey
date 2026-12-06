# ASVENTAS × Pey — Cobro con CoDi en el punto de venta de la tiendita

> La tiendita mexicana cobra con un QR de CoDi desde su celular: el cliente paga con la
> app de su banco, el dinero llega **directo a la cuenta del negocio**, sin terminal y sin
> comisión de ASVENTAS. La venta se cierra sola cuando llega el pago.

**ASVENTAS** es un punto de venta (POS) para pequeños negocios en México, publicado en
Google Play. Este repositorio documenta **cómo integramos CoDi a través de la API de Pey**:
el proceso, las decisiones técnicas y el código de la integración (sin credenciales).

---

## El problema

- El cliente de la tiendita cada vez trae menos efectivo.
- Una terminal de tarjeta cuesta y cobra comisión por cada venta; para un negocio con
  márgenes chicos eso pesa.
- Una transferencia "a mano" no se concilia: el tendero no sabe si ya llegó, y la venta
  queda registrada (o no) según su memoria.

## La solución

1. El dueño registra **su CLABE** una vez en la app (Banxico tarda hasta 5 días hábiles en
   activarla).
2. Al cobrar, elige **CoDi**: la app genera un **QR por el monto exacto**.
3. El cliente lo escanea con la app de su banco y paga.
4. Pey avisa por **webhook firmado**; la app detecta el pago y **guarda la venta sola**,
   con método de pago `CoDi` (aparece separado en reportes, ticket y Excel).

El dinero nunca pasa por ASVENTAS: va del banco del cliente a la cuenta del negocio.

## Demo: cobro real de $0.01

| 1. Menú | 2. Cobro pagado | 3. Comprobante del banco | 4. Reporte por CoDi |
|:---:|:---:|:---:|:---:|
| <img src="docs/img/01-menu.png" width="200" alt="Menú de ASVENTAS con la opción Cobrar con CoDi"> | <img src="docs/img/02-codi-cobro-pagado.png" width="200" alt="Pantalla de CoDi con el cobro de $0.01 marcado como Pagado"> | <img src="docs/img/03-comprobante-banco.png" width="200" alt="Comprobante CoDi del banco por $0.01, operación aceptada"> | <img src="docs/img/04-reportes-codi.png" width="200" alt="Reportes filtrados por CoDi mostrando $0.01 de ingresos"> |
| La integración vive en **Integraciones → Cobrar con CoDi**. | El cobro de **$0.01** aparece como **Pagado** (2 dic, 15:40). | El banco confirma la operación CoDi **aceptada** a las 15:40:02. | La venta se guardó sola con método de pago **CoDi** y aparece filtrada en Reportes. |

El pago se hizo a la cuenta de prueba que da Pey.

## Arquitectura

```mermaid
flowchart LR
  A[App ASVENTAS<br/>Expo / React Native] -- "RPC con sesión (RLS)" --> B[(Supabase<br/>Postgres)]
  A -- "functions.invoke('codi')" --> C[Edge Function codi<br/>Deno]
  C -- "Bearer PEY_API_KEY" --> D[API de Pey]
  D --> E[Banxico / CoDi]
  D -- "Webhook firmado<br/>(Standard Webhooks)" --> C
  C -- service_role --> B
```

Detalle del flujo paso a paso: [docs/arquitectura.md](docs/arquitectura.md).

## Tecnologías

| Capa | Tecnología |
|---|---|
| App móvil | Expo SDK 54 · React Native · TypeScript · expo-router · `react-native-qrcode-svg` |
| Backend | Supabase: Postgres con RLS, funciones RPC `SECURITY DEFINER`, Auth |
| Integración | Supabase Edge Function (Deno) · `fetch` a la API REST de Pey |
| Pagos | **Pey** (CoDi de Banxico): `POST /bank-account`, `POST /codi/qr`, `GET /transaction/codi/qr/{id}`, webhooks |
| Seguridad | Verificación HMAC-SHA256 de webhooks (Standard Webhooks), comparación en tiempo constante, idempotencia por `webhook-id` |

## Lo más interesante (decisiones técnicas)

- **La llave de Pey nunca llega al celular.** Una sola llave registra las CLABE de todos los
  negocios: si viviera en la app, cualquiera podría cobrar a nombre de otro.
- **Doble camino para saber si pagaron:** webhook firmado + consulta de respaldo a Pey
  (como mucho cada 6 s por cobro). Si el webhook tarda o no llega, la venta igual se cierra.
- **Nunca cobrar dos veces.** Si el pago llegó pero la venta no se pudo guardar, el botón
  cambia a "Guardar venta pagada" y **no** genera otro QR.
- **"Cancelar" siempre pregunta primero.** Si el cliente pagó justo al cancelar, se guarda la
  venta en lugar de perder el dinero.
- **Idempotencia:** cada webhook se registra por su `webhook-id`; un reintento no procesa dos
  veces, y un mismo pago no puede pagar dos cobros (`UNIQUE` en la transacción).
- **Mínimo de datos:** de la CLABE solo se guardan los últimos 4 dígitos.

Todas con su porqué: [docs/decisiones.md](docs/decisiones.md) ·
Seguridad: [docs/seguridad.md](docs/seguridad.md) ·
Lo que aprendimos: [docs/aprendizajes.md](docs/aprendizajes.md).

## Estructura

```
src/
  supabase/functions/codi/
    index.ts     ← Edge Function: registrar cuenta, cobrar, estado, cancelar, webhook
    pey.ts       ← cliente mínimo de la API de Pey + verificación de firma + CLABE
  supabase/migrations/
    00_requisitos.sql   ← lo mínimo para correrlo fuera de ASVENTAS
    01_codi.sql         ← tablas cerradas (RLS) y RPC que la app sí puede llamar
    02_codi_metodo.sql  ← 'codi' como método de pago propio
  app/
    codi.ts      ← cliente que usa la app (nunca ve la llave)
docs/            ← arquitectura, decisiones, seguridad, aprendizajes, guion del pitch
```

## Cómo correrlo

1. Proyecto de Supabase de prueba. En el SQL Editor, correr en orden
   `00_requisitos.sql`, `01_codi.sql` y `02_codi_metodo.sql`
   (el 02 va **solo**: Postgres no deja usar un valor nuevo de ENUM en la misma transacción).
2. Desplegar la función **sin verificación de JWT** (el webhook llega sin sesión; las
   acciones con sesión la validan adentro):
   ```bash
   npx supabase functions deploy codi --no-verify-jwt --project-ref <TU_PROJECT_REF>
   ```
3. Cargar los secretos, a mano y uno por comando (ver [.env.example](.env.example)):
   ```bash
   npx supabase secrets set PEY_API_KEY=...        --project-ref <TU_PROJECT_REF>
   npx supabase secrets set PEY_WEBHOOK_SECRET=... --project-ref <TU_PROJECT_REF>
   ```
4. En el portal de Pey, registrar el webhook: `<SUPABASE_URL>/functions/v1/codi/webhook`.
5. Pey no tiene sandbox: se prueba en producción con **$0.01**.

Documentación oficial de la API: <https://docs.pey.mx>.

## Estado

En producción dentro de ASVENTAS (Google Play), disponible en todos los planes, incluido el
gratuito.

<!-- TODO: métricas reales que se puedan sostener (negocios con CoDi activo, cobros, etc.) -->
