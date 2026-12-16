/**
 * Synthetic prompts and facts that measure the precision of automatic recall (OAB-76.20). Each
 * query is the text that the host filter makes from the prompt. All facts are invented.
 */

/** One prompt with the fact that answers it. */
type RecallPrompt = Readonly<{
	/** Text of the user. */
	prompt: string;
	/** Filtered terms that the host sends. */
	query: string;
	/** Index of the fact that answers the prompt, or `null` for an unrelated prompt. */
	fact: number | null;
	/**
	 * Facts with a cosine score of 0.5 or more, best first, as bge-m3 scored them on 2026-12-16.
	 * Absent in the first set, which tests the literal path only.
	 */
	semantic?: readonly number[];
}>;

/** One set: condition and conclusion of each fact, and the prompts. */
export type RecallPromptSet = Readonly<{
	facts: readonly (readonly [condition: string, conclusion: string])[];
	prompts: readonly RecallPrompt[];
}>;

/** Set whose facts hold the common words "changes", "partner", "nightly" and "cambios". */
export const LITERAL_SET: RecallPromptSet = {
	facts: [
		[
			"When a catalog sync stops with CatalogDriftError",
			"Run it with CATALOG_SOURCE=west. The east mirror is retired, and the nightly job reads that variable.",
		],
		[
			"When a courier label prints a wrong zone",
			"Pass --zone-map 2026. The partner changed the postal zones, and the short default map is old.",
		],
		[
			"When a staging import stays blocked by an expired lock",
			"Release the lock with bun scripts/ops/unlock.ts and start the import again. Never delete the row by hand.",
		],
		[
			"When a partner asks for a new access key",
			"Create the second key first and keep both active for one week, because the partner deploys its changes once per day.",
		],
		[
			"Cuando el inventario nocturno muestra artículos repetidos",
			"Volver a indexar por bodega. La carga completa pierde cambios porque el proveedor corta la conexión.",
		],
		[
			"Al agregar una migración de base de datos",
			"Crear la columna como opcional y llenarla en otro despliegue. Una columna obligatoria bloquea la tabla de pedidos en producción.",
		],
		[
			"When a price test fails after an edit of data/rates.csv",
			"Run bun scripts/rates.ts. It writes src/rates.json, which the tests read.",
		],
		[
			"Cuando una prueba de integración falla solo en CI",
			"Fijar la zona horaria en UTC. El servidor de CI usa otra zona y las fechas de corte cambian de día.",
		],
	],
	prompts: [
		{
			prompt: "How do I undo my last commit without losing the changes?",
			query: "undo last commit without losing changes",
			fact: null,
		},
		{
			prompt: "What is the difference between a mutex and a semaphore?",
			query: "difference mutex semaphore",
			fact: null,
		},
		{
			prompt:
				"Write a short email to our partner to move the meeting to Friday",
			query: "Write short email partner move meeting Friday",
			fact: null,
		},
		{
			prompt: "Explain how a nightly build works in general",
			query: "Explain nightly build works general",
			fact: null,
		},
		{
			prompt: "Add a dark mode toggle to the settings page",
			query: "dark mode toggle settings page",
			fact: null,
		},
		{
			prompt: "Rename the function getUser to fetchUser in the whole project",
			query: "getUser fetchUser Rename function whole project",
			fact: null,
		},
		{
			prompt: "¿Cómo deshago mi último commit sin perder los cambios?",
			query: "deshago último commit perder cambios",
			fact: null,
		},
		{
			prompt: "¿Qué diferencia hay entre una cola y una pila?",
			query: "diferencia cola pila",
			fact: null,
		},
		{
			prompt: "Agrega un botón para cerrar la ventana de ayuda",
			query: "Agrega botón cerrar ventana ayuda",
			fact: null,
		},
		{
			prompt: "Explícame cómo funciona la recolección de basura en JavaScript",
			query: "JavaScript Explícame funciona recolección basura",
			fact: null,
		},
		{
			prompt: "Resume los cambios de esta rama en tres puntos",
			query: "Resume cambios rama tres puntos",
			fact: null,
		},
		{
			prompt: "Corrige los errores de ortografía del archivo README",
			query: "Corrige errores ortografía archivo README",
			fact: null,
		},
		{
			prompt: "The catalog sync stopped with CatalogDriftError, what do I do?",
			query: "CatalogDriftError catalog sync stopped",
			fact: 0,
		},
		{
			prompt: "The catalog sync fails because the mirror is old",
			query: "catalog sync fails mirror",
			fact: 0,
		},
		{
			prompt: "El sync del catalog se detiene por un mirror viejo",
			query: "sync catalog detiene mirror viejo",
			fact: 0,
		},
		{
			prompt: "The courier label prints a wrong zone",
			query: "courier label prints wrong zone",
			fact: 1,
		},
		{
			prompt: "La etiqueta sale mal porque el partner cambió las zonas",
			query: "etiqueta sale partner cambió zonas",
			fact: 1,
		},
		{
			prompt: "The staging import is stuck on an old lock",
			query: "staging import stuck lock",
			fact: 2,
		},
		{
			prompt:
				"El job de importación de staging se quedó parado con un lock vencido, ¿qué hago?",
			query: "importación staging quedó parado lock vencido hago",
			fact: 2,
		},
		{
			prompt: "Un partner pide un nuevo access key, ¿cómo lo creo?",
			query: "partner pide nuevo access creo",
			fact: 3,
		},
		{
			prompt: "How do we replace the access key of a partner?",
			query: "replace access partner",
			fact: 3,
		},
		{
			prompt:
				"El inventario nocturno muestra artículos repetidos, ¿cómo lo arreglo?",
			query: "inventario nocturno muestra artículos repetidos arreglo",
			fact: 4,
		},
		{
			prompt: "The nightly inventory has repeated items",
			query: "nightly inventory repeated items",
			fact: 4,
		},
		{
			prompt: "Necesito agregar una columna nueva a la tabla de pedidos",
			query: "agregar columna nueva tabla pedidos",
			fact: 5,
		},
		{
			prompt: "I need to add a required column to the orders table",
			query: "need required column orders table",
			fact: 5,
		},
		{
			prompt: "The price test fails after I changed the rates file",
			query: "price test fails changed rates file",
			fact: 6,
		},
		{
			prompt: "Esta prueba pasa en mi máquina pero falla en CI por las fechas",
			query: "prueba pasa máquina falla fechas",
			fact: 7,
		},
		{
			prompt: "An integration test fails only in CI, dates are off by one day",
			query: "integration test fails dates",
			fact: 7,
		},
	],
};

/** Set that was written after the first one, with the measured semantic ranks. */
export const SEMANTIC_SET: RecallPromptSet = {
	facts: [
		[
			"When a deploy of the search service times out",
			"Scale the index replicas to 3 before the deploy and back to 1 after it. The health check waits for a warm index.",
		],
		[
			"When CacheMissError appears after a release",
			"Bump CACHE_EPOCH in config/cache.ts. Old keys survive a release for 24 hours.",
		],
		[
			"Cuando un cliente reporta correos que no llegan",
			"Revisar la lista de supresión del proveedor antes de reenviar. Reenviar a una dirección suprimida baja la reputación del dominio.",
		],
		[
			"When a new field is added to the public API",
			"Add it as optional and document it in docs/api/changelog.md. Two mobile versions still read the old response.",
		],
		[
			"Al escribir una prueba de la pasarela de pagos",
			"Usar la tarjeta 4000-0027 del simulador. Las otras tarjetas hacen una llamada real y generan un cargo.",
		],
		[
			"When the mobile build fails with a signing error",
			"Open the keychain of the build machine first. The certificate expires on the first day of each quarter.",
		],
		[
			"When a background worker uses too much memory",
			"Lower the batch size to 50 rows. The image library keeps each decoded file until the batch ends.",
		],
		[
			"Cuando se cambia el precio de un plan",
			"Crear un plan nuevo y migrar a los clientes en su renovación. Nunca editar un plan activo.",
		],
	],
	prompts: [
		{
			prompt: "Write a unit test for the date parser",
			query: "Write unit test date parser",
			fact: null,
			semantic: [],
		},
		{
			prompt: "What does the spread operator do in TypeScript?",
			query: "TypeScript spread operator",
			fact: null,
			semantic: [],
		},
		{
			prompt: "Summarize the README in one paragraph",
			query: "Summarize README paragraph",
			fact: null,
			semantic: [],
		},
		{
			prompt: "How do I rebase my branch on main?",
			query: "rebase branch main",
			fact: null,
			semantic: [],
		},
		{
			prompt: "Create a new component for the user avatar",
			query: "Create component user avatar",
			fact: null,
			semantic: [],
		},
		{
			prompt: "Why is the sky blue? Explain it for a child of five years",
			query: "blue Explain child five years",
			fact: null,
			semantic: [],
		},
		{
			prompt: "¿Qué hace el comando git stash?",
			query: "hace comando stash",
			fact: null,
			semantic: [],
		},
		{
			prompt: "Escribe una función que ordene una lista de números",
			query: "Escribe función ordene lista números",
			fact: null,
			semantic: [],
		},
		{
			prompt: "Cambia el color del botón principal a verde",
			query: "Cambia color botón principal verde",
			fact: null,
			semantic: [],
		},
		{
			prompt: "¿Cómo instalo una versión nueva de Node en mi máquina?",
			query: "instalo versión nueva Node máquina",
			fact: null,
			semantic: [],
		},
		{
			prompt: "Traduce este mensaje de error al inglés",
			query: "Traduce mensaje error inglés",
			fact: null,
			semantic: [],
		},
		{
			prompt: "Dame ideas para el nombre de un cliente de correo",
			query: "Dame ideas nombre cliente correo",
			fact: null,
			semantic: [],
		},
		{
			prompt: "The search deploy timed out again",
			query: "search deploy timed",
			fact: 0,
			semantic: [0],
		},
		{
			prompt: "El despliegue del servicio de búsqueda agota el tiempo",
			query: "despliegue servicio búsqueda agota tiempo",
			fact: 0,
			semantic: [0],
		},
		{
			prompt: "We see CacheMissError since the last release",
			query: "CacheMissError since last release",
			fact: 1,
			semantic: [1],
		},
		{
			prompt: "Users get stale data after a release, the cache looks old",
			query: "Users stale data release cache looks",
			fact: 1,
			semantic: [1, 6],
		},
		{
			prompt: "A customer says that our emails never arrive",
			query: "customer says emails never arrive",
			fact: 2,
			semantic: [2],
		},
		{
			prompt: "Un cliente dice que no le llegan los correos",
			query: "cliente dice llegan correos",
			fact: 2,
			semantic: [2],
		},
		{
			prompt: "Add the field nickname to the public API response",
			query: "field nickname public response",
			fact: 3,
			semantic: [],
		},
		{
			prompt: "Agrega un campo nuevo a la respuesta de la API pública",
			query: "Agrega campo nuevo respuesta pública",
			fact: 3,
			semantic: [3],
		},
		{
			prompt: "Write a test for the payment gateway",
			query: "Write test payment gateway",
			fact: 4,
			semantic: [4],
		},
		{
			prompt: "Escribe una prueba para la pasarela de pagos",
			query: "Escribe prueba pasarela pagos",
			fact: 4,
			semantic: [4],
		},
		{
			prompt: "The mobile build fails with a signing error",
			query: "mobile build fails signing error",
			fact: 5,
			semantic: [5],
		},
		{
			prompt: "La compilación de la app móvil falla al firmar",
			query: "compilación móvil falla firmar",
			fact: 5,
			semantic: [5],
		},
		{
			prompt: "The image worker runs out of memory",
			query: "image worker runs memory",
			fact: 6,
			semantic: [6],
		},
		{
			prompt: "El worker de imágenes usa demasiada memoria",
			query: "worker imágenes demasiada memoria",
			fact: 6,
			semantic: [6],
		},
		{
			prompt: "Change the price of the basic plan to 12 dollars",
			query: "Change price basic plan dollars",
			fact: 7,
			semantic: [7],
		},
		{
			prompt: "Sube el precio del plan básico",
			query: "Sube precio plan básico",
			fact: 7,
			semantic: [],
		},
	],
};
