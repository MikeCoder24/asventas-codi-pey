# Seguridad y datos

## Dónde vive cada secreto

| Secreto | Dónde | Dónde NO |
|---|---|---|
| `PEY_API_KEY` | Secreto de la Edge Function | App, repo, base de datos |
| `PEY_WEBHOOK_SECRET` | Secreto de la Edge Function | App, repo, base de datos |
| `SUPABASE_SERVICE_ROLE_KEY` | Solo dentro de la Edge Function (lo inyecta Supabase) | App, repo |
| Anon key de Supabase | En la app, **por diseño** (es pública; la protección es RLS) | — |

Los secretos se cargan a mano con `supabase secrets set`, uno por comando. Este repositorio
no contiene ninguno: [.env.example](../.env.example) solo documenta los nombres.

## Qué datos se guardan

- **CLABE:** solo los **últimos 4 dígitos** (`clabe_final`), para que el dueño reconozca su
  cuenta en pantalla. La completa la tiene Pey.
- **Titular, persona/empresa:** los necesita el registro ante Banxico.
- **RFC:** se manda a Pey si el dueño lo escribe; no se guarda en la base.
- **Cobros:** monto, concepto, QR, estado e ids de Pey. Nada del cliente que paga.
- **Webhooks:** el cuerpo del evento, para auditoría e idempotencia.

## Webhook

- Firma **Standard Webhooks**: `base64(HMAC-SHA256(secreto, "{id}.{timestamp}.{cuerpo}"))`,
  cabecera `webhook-signature` con una o varias firmas `v1,<base64>`.
- Se rechaza un timestamp con más de **5 minutos** de diferencia (repetición de mensajes
  viejos).
- La comparación es en **tiempo constante**.
- Si la firma falla, el log guarda **solo los nombres** de las cabeceras, nunca sus valores.

## La función

- Sin sesión válida → 401. Sin llave configurada → 503 ("CoDi todavía no está disponible").
- Registrar y quitar la cuenta: **solo el dueño** (403 para el trabajador).
- Cada consulta de cobro filtra por `owner_id`: no se puede ver ni cancelar el cobro de otro
  negocio aunque se adivine el id.
- La CLABE se valida dos veces (app y servidor) con su dígito verificador.
