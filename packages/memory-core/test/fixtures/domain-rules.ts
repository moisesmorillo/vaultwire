/**
 * Normal project rules that hold words such as "request", "session", "run" and "read-only". Each
 * one is a decision that a user can state, so no noise rule can refuse it.
 */
export const DOMAIN_RULES = [
	"Read the tenant from the current request, never from global state.",
	"The trace ID of the current request goes in every log line.",
	"When the watcher reports no file changes, skip the build.",
	"After the user requested a refund, create a credit note.",
	"Store the cart for this session only in Redis.",
	"Rows of the current run carry the run ID.",
	"The importer runs in read-only mode on replicas.",
	"El exportador corre en modo de solo lectura.",
	"A worker acknowledges the message only after the current task commits.",
	"If the owner asked for an export, the queue sends one email when it ends.",
	"The deploy job reuses the cache of this run, and not the one of main.",
	"The formatter job checks the code without changing any files.",
	"En esta sesión de base de datos, fijar la zona horaria en UTC.",
	"Cuando el usuario pidió la baja, borrar sus datos en 30 días.",
	"Si esta ejecución del pipeline falla, conservar los artefactos siete días.",
	"El job nocturno valida los datos sin modificar archivos del bucket.",
] as const;
