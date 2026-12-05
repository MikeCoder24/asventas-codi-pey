# Lo que aprendimos integrando CoDi con Pey

- **No hay sandbox: se prueba en producción con $0.01.** Es barato y real, pero obliga a
  probar con cuidado: cada prueba es dinero de verdad moviéndose entre cuentas.
- **Banxico tarda hasta 5 días hábiles en activar una CLABE.** El producto tiene que
  explicarlo: el dueño registra hoy y cobra la semana que viene. Por eso la pantalla de CoDi
  muestra el estado (en registro / revisando / lista / problema) y el cobro explica por qué
  el botón está bloqueado.
- **El webhook no basta.** Puede tardar, reintentarse o fallar la firma. La consulta de
  respaldo hizo que nunca dependiéramos de un solo camino.
- **El caso difícil no es cobrar, es lo que pasa entre medio:** el cliente paga justo cuando
  el cajero cancela, la app se cierra con el QR abierto, se va la señal al guardar la
  venta. Casi todo el código de estados existe por esos casos.
- **Los errores de la API hay que traducirlos.** El tendero no sabe qué es `INVALID_CLABE`;
  sí entiende "esa CLABE no es válida o su banco no acepta CoDi".
- **`numRef` va de 1 a 7 dígitos y la vigencia mínima del QR es de 360 s.** Usamos 600 s y la
  app espera 9 minutos antes de dar el cobro por perdido.
- **Separar CoDi de "transferencia" importó más de lo esperado.** Técnicamente es SPEI, pero
  el dueño quiere ver cuánto le entró por CoDi.

## Pendiente

- Confirmar comisiones futuras y la institución participante.
- Conciliación automática contra el estado de cuenta.
