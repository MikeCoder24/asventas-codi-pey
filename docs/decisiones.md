# Decisiones técnicas (y por qué)

### 1. La llave de Pey vive solo en el servidor

Con **una** llave se registran las CLABE de **todos** los negocios y se cobra a nombre de
cualquiera. Un APK se decompila en minutos, así que la llave vive únicamente como secreto
de la Edge Function (`PEY_API_KEY`). La app llama a la función con su sesión de Supabase y
la función decide qué puede hacer cada quien.

### 2. Tablas cerradas, la app solo pregunta por RPC

`codi_cuentas`, `codi_cobros` y `codi_webhooks` tienen RLS encendida **sin políticas** y
`REVOKE` para `anon` y `authenticated`: desde la app no se pueden leer ni escribir. Lo que
la app necesita sale por tres funciones `SECURITY DEFINER` que filtran por el negocio del
usuario (`mi_negocio_id()`).

### 3. Primero el pago, luego la venta

Igual que con una terminal de tarjeta: la venta se guarda **cuando el pago ya llegó**. Al
revés, una venta guardada con un pago que nunca llegó descuadra el inventario y el corte de
caja.

### 4. Doble camino para confirmar el pago

- **Webhook** `codi.qr.payment_received`, firmado con Standard Webhooks.
- **Consulta de respaldo** `GET /transaction/codi/qr/{id}`, como mucho cada 6 s por cobro
  (campo `revisado`), para no saturar la API.

Si el webhook tarda, se pierde o la firma no cuadra, la venta se cierra igual. Y si los dos
llegan a la vez, `.neq('estado', 'pagado')` evita pisar el primero.

### 5. Nunca cobrar dos veces

Si el pago llegó pero guardar la venta falló (sin señal, se cerró la app), el botón cambia a
**"Guardar venta pagada"** y no vuelve a generar QR. Un segundo QR podría cobrarle dos
veces al cliente.

### 6. Cancelar pregunta antes

Entre que el cajero toca "Cancelar" y que el servidor lo procesa, el cliente pudo haber
pagado. Por eso cancelar consulta a Pey primero y, si hay pago, responde `pagado`. Si la
consulta falla, **no** cancela.

### 7. Idempotencia

- Cada webhook se inserta por su `webhook-id` (PK). Un reintento choca (`23505`), se
  responde 200 y no se procesa de nuevo.
- Si procesarlo falla, se **borra** ese registro y se responde 500, para que el reintento de
  Pey sí se procese.
- `pey_transaccion_id` es `UNIQUE`: un mismo pago no puede pagar dos cobros.

### 8. El monto tiene que alcanzar

`marcarPagado` solo acepta el pago si `pagado + 0.005 ≥ monto` (tolerancia de redondeo). Un
pago menor se registra en el log y no cierra la venta.

### 9. Frenos contra abuso

Monto entre $0.01 y $1,000,000, y máximo 30 cobros pendientes por negocio en 10 minutos.

### 10. CoDi como método de pago propio

Primero se guardaba como "transferencia" (CoDi viaja por SPEI), pero para el dueño del
negocio son cosas distintas: CoDi aparece separado en el cobro, el ticket, Reportes y el
Excel. Se agregó al ENUM `metodo_pago` en su propia migración: Postgres no deja usar un
valor nuevo de ENUM en la misma transacción en que se agrega.

### 11. Roles

El **dueño** registra o quita la cuenta; **dueño y trabajadores** cobran (el que atiende el
mostrador suele ser el trabajador). La función lo valida con `mi_negocio_id()`: el
trabajador cobra a la cuenta de su patrón.

### 12. Errores en español

Pey responde en inglés y con códigos (`INVALID_CLABE`, `CALL_LIMIT_REACHED`…). La función los
traduce a mensajes que el tendero entiende, y nunca le muestra el error crudo.
