# Guion del pitch (≈ 3 minutos)

> Notas para presentar. Ajustar números a datos reales que se puedan sostener.

**0:00 — El problema (30 s)**
"En la tiendita, el cliente cada vez trae menos efectivo. Una terminal cuesta y cobra
comisión, y una transferencia a mano nadie la concilia: el tendero no sabe si ya llegó."

**0:30 — Qué es ASVENTAS (15 s)**
Punto de venta para pequeños negocios en México, en Google Play, con inventario, caja,
reportes y fiado.

**0:45 — Demo en vivo (75 s)** ← lo más importante
1. Agregar un producto al carrito.
2. Cobrar → CoDi → aparece el QR.
3. Pagar $0.01 desde la app del banco.
4. La venta se cierra sola y aparece en Reportes como **CoDi**.

Llevar un **video de respaldo** por si falla el internet del lugar.

**2:00 — Cómo está hecho (40 s)**
Mostrar el diagrama del README y contar tres decisiones:
- La llave de Pey nunca llega al celular.
- Webhook firmado más consulta de respaldo: la venta se cierra aunque el webhook falle.
- Nunca se cobra dos veces, y cancelar siempre pregunta primero.

**2:40 — Impacto y siguiente paso (20 s)**
Disponible en todos los planes, incluido el gratuito. Siguiente: conciliación automática.

## Preguntas probables

- **¿Y si el webhook no llega?** → Consulta de respaldo a Pey, como mucho cada 6 s.
- **¿Y si pagan justo cuando cancelo?** → Cancelar consulta primero; si hay pago, se guarda
  la venta.
- **¿Guardan datos bancarios?** → Solo los últimos 4 dígitos de la CLABE.
- **¿Qué pasa sin internet?** → CoDi necesita internet; los demás métodos funcionan sin
  conexión.
- **¿Cuánto tarda en estar listo?** → Hasta 5 días hábiles por la activación de Banxico.
