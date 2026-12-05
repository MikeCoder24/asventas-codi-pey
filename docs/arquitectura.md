# Arquitectura y flujo

## Piezas

| Pieza | Qué hace | Qué NO puede hacer |
|---|---|---|
| **App** (Expo / React Native) | Pide cobrar, pinta el QR, pregunta si ya pagaron, guarda la venta | Ver la llave de Pey, leer las tablas de CoDi |
| **Edge Function `codi`** (Deno) | Única que habla con Pey. Valida sesión, rol y montos | — |
| **Postgres** (Supabase) | Guarda cuentas, cobros y webhooks en tablas **cerradas** | Ser leído directo desde la app |
| **RPC** (`codi_mi_estado`, `codi_mis_cobros`, `codi_ligar_venta`) | Lo único que la app consulta, filtrado por negocio | Devolver datos de otro negocio |
| **Pey** | Registra la CLABE ante Banxico, genera el QR, avisa los pagos | — |

## 1. Registrar la cuenta del negocio (una vez)

```mermaid
sequenceDiagram
  actor Dueño
  participant App
  participant F as Edge Function codi
  participant P as Pey
  participant DB as Postgres

  Dueño->>App: Titular, CLABE (18 dígitos), persona/empresa, RFC opcional
  App->>App: Valida dígito verificador de la CLABE (pesos 3-7-1)
  App->>F: invoke('codi', { accion: 'registrar', ... })
  F->>F: ¿Sesión? ¿Es el dueño? Valida de nuevo
  F->>P: POST /bank-account
  P-->>F: { id, codiStatus: PENDING }
  F->>DB: codi_cuentas (solo últimos 4 de la CLABE)
  Note over P: Banxico tarda hasta 5 días hábiles<br/>PENDING → PROCESSING → ACTIVE | ERROR
  P-->>F: Webhook bank.account.updated
  F->>DB: estado = ACTIVE
```

Hasta que la cuenta está **ACTIVE**, el botón de CoDi aparece bloqueado en el cobro, con
una nota de qué falta (actívalo / en registro / hubo un problema).

## 2. Cobrar

```mermaid
sequenceDiagram
  actor Cajero
  actor Cliente
  participant App
  participant F as Edge Function codi
  participant P as Pey
  participant DB as Postgres

  Cajero->>App: Cobrar con CoDi ($ exacto)
  App->>F: { accion: 'cobrar', monto }
  F->>DB: ¿Cuenta ACTIVE? ¿Menos de 30 cobros pendientes en 10 min?
  F->>P: POST /codi/qr (monto, vigencia 600 s, numRef)
  P-->>F: { id (IDC), qrString }
  F->>DB: codi_cobros (pendiente)
  F-->>App: { id, qr }
  App->>Cliente: Muestra el QR
  Cliente->>P: Paga con la app de su banco

  par Webhook
    P->>F: codi.qr.payment_received (firmado)
    F->>F: Verifica firma HMAC y timestamp (±5 min)
    F->>DB: Registra webhook-id (idempotencia)
    F->>DB: Cobro → pagado
  and Respaldo
    loop Cada pocos segundos
      App->>F: { accion: 'cobro', id }
      F->>P: GET /transaction/codi/qr/{id} (máx. cada 6 s)
    end
  end

  F-->>App: pagado
  App->>DB: Guarda la venta (método 'codi')
  App->>DB: codi_ligar_venta(cobro, venta)
```

## 3. Cancelar

Cancelar **siempre le pregunta a Pey antes de cerrar**. Si el pago ya llegó, la respuesta es
`pagado` y la app guarda la venta. Si la consulta falla, no se cancela: no se puede
adivinar si el cliente ya pagó.

Si un pago llega a un cobro que ya se canceló, se marca pagado igual (el dinero llegó) y
aparece en la pantalla de CoDi como **"Pagado · sin venta"** para conciliarlo.

## Estados

```
codi_cuentas.estado:  PENDING → PROCESSING → ACTIVE
                                         ↘ ERROR
codi_cobros.estado:   pendiente → pagado
                               ↘ cancelado (→ pagado, si el pago llega después)
```
