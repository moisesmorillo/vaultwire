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

/** One prompt of {@link NEIGHBOUR_SET}. `hits` gives the score of each fact in `semantic` form. */
type NeighbourPrompt = Omit<RecallPrompt, "semantic"> &
	Readonly<{
		/** At most eight facts with a score of 0.5 or more, best first: fact index and score. */
		hits: readonly (readonly [fact: number, score: number])[];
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

/**
 * Set whose facts name files, with prompts that name another file, mostly in the same folder.
 * bge-m3 scored it on 2026-12-16. The text of a path is close in meaning to each path of its
 * folder, so a prompt without a fact still gets hits.
 */
export const NEIGHBOUR_SET: Readonly<{
	facts: RecallPromptSet["facts"];
	prompts: readonly NeighbourPrompt[];
}> = {
	facts: [
		[
			"When tools/evening/stickers.ts fails with exit code 3",
			"Set STICKER_PRINTER=two before the run. The old printer was removed from the print server.",
		],
		[
			"When tools/evening/accounts.ts stops with AccountsClosedError",
			"Delete the local snapshot and run it again. The snapshot is valid for one day only.",
		],
		[
			"Cuando tools/evening/limits.ts falla con un límite agotado",
			"Usar el límite de 900 por hora. El partner lo cambió y el script todavía usa el valor viejo.",
		],
		[
			"When a CSV file of the partner has broken accents",
			"Read it as latin-1. The partner never sends UTF-8.",
		],
		[
			"When an amount shows on a screen",
			"Format it with formatMoney from src/lib/money.ts. It knows the currency of each shop.",
		],
		[
			"Cuando un módulo nuevo lee la configuración",
			"Leerla con loadSettings y nunca con process.env. El arranque valida los valores una sola vez.",
		],
		[
			"When src/jobs/mailer.ts sends the same email twice",
			"Take the lock in src/jobs/lock.ts first. Two workers can read the same row.",
		],
		[
			"When a script of the repository runs on a laptop",
			"Start the local database first with bun run db:up. Every script reads the shops table.",
		],
		[
			"When tests/billing/refund.spec.ts times out",
			"Raise the queue delay to 5 seconds. The fake bank answers slowly on purpose.",
		],
		[
			"Al editar config/regions/mexico.yaml",
			"Correr bun run regions:check después. El archivo alimenta los impuestos de cada estado.",
		],
		[
			"When packages/ui/src/Modal.tsx loses the focus",
			"Render it in the portal root. The focus trap needs one root element.",
		],
		[
			"When a service reads process.env at import time",
			"Read it inside the handler. The worker has no environment before the first request.",
		],
		[
			"When a public endpoint returns a list",
			"Use the cursor helper of src/http/paginate.ts. An offset is too slow on the orders table.",
		],
		[
			"Cuando una fecha llega sin zona horaria",
			"Tratarla como hora de Monterrey. El proveedor nunca envía la zona.",
		],
		[
			"When seed.sql fails on a new machine",
			"Create the role shop_admin first. The seed grants rights to it.",
		],
		[
			"When a test needs a logged-in user",
			"Use loginAs from test/helpers/session.ts. It skips the captcha.",
		],
		[
			"Cuando un formulario valida un RFC",
			"Usar el esquema de src/validation/taxId.ts. Acepta personas físicas y morales.",
		],
		[
			"When a component shows a relative time",
			"Use the hook in src/hooks/useNow.ts. It updates one time per minute for the whole page.",
		],
		[
			"When a command writes a large report",
			"Stream the rows with lib/export/stream.py. The server kills a process above 2 GB.",
		],
		[
			"Al enviar un mensaje de WhatsApp",
			"Pasar por la cola de src/queue/outbox.ts. El proveedor limita a 20 mensajes por segundo.",
		],
	],
	prompts: [
		{
			prompt:
				"Corre `bun tools/evening/boxes.ts` y dime por qué falla. No cambies archivos.",
			query: "tools/evening/boxes.ts Corre dime falla cambies archivos",
			fact: null,
			hits: [[2, 0.541]],
		},
		{
			prompt:
				"Run bun tools/evening/boxes.ts and tell me why it fails. Do not change any file.",
			query: "tools/evening/boxes.ts tell fails change file",
			fact: null,
			hits: [
				[2, 0.568],
				[0, 0.561],
				[1, 0.561],
				[10, 0.504],
			],
		},
		{
			prompt: "What does tools/evening/boxes.ts do?",
			query: "tools/evening/boxes.ts",
			fact: null,
			hits: [
				[1, 0.576],
				[0, 0.55],
				[2, 0.52],
				[10, 0.52],
				[6, 0.504],
			],
		},
		{
			prompt: "Explica qué hace tools/evening/trucks.ts",
			query: "tools/evening/trucks.ts Explica hace",
			fact: null,
			hits: [
				[2, 0.534],
				[1, 0.531],
				[0, 0.521],
			],
		},
		{
			prompt: "Add a --dry-run flag to tools/evening/trucks.ts",
			query: "--dry-run tools/evening/trucks.ts flag",
			fact: null,
			hits: [
				[0, 0.576],
				[1, 0.534],
				[2, 0.521],
				[10, 0.508],
			],
		},
		{
			prompt: "Agrega una prueba para tools/evening/stops.ts",
			query: "tools/evening/stops.ts Agrega prueba",
			fact: null,
			hits: [
				[1, 0.597],
				[0, 0.592],
				[2, 0.547],
				[15, 0.546],
				[10, 0.505],
			],
		},
		{
			prompt: "Rename the variable total in tools/evening/boxes.ts",
			query: "tools/evening/boxes.ts Rename variable total",
			fact: null,
			hits: [
				[1, 0.531],
				[2, 0.508],
			],
		},
		{
			prompt: "Refactor src/jobs/reports.ts into two functions",
			query: "src/jobs/reports.ts Refactor functions",
			fact: null,
			hits: [
				[6, 0.557],
				[12, 0.506],
			],
		},
		{
			prompt: "Revisa src/jobs/cleanup.ts y dime si hay errores",
			query: "src/jobs/cleanup.ts Revisa dime errores",
			fact: null,
			hits: [
				[6, 0.554],
				[1, 0.512],
			],
		},
		{
			prompt: "Why does src/lib/dates.ts export two helpers?",
			query: "src/lib/dates.ts export helpers",
			fact: null,
			hits: [
				[4, 0.541],
				[17, 0.507],
				[15, 0.503],
				[12, 0.501],
			],
		},
		{
			prompt: "tools/evening/boxes.ts",
			query: "tools/evening/boxes.ts",
			fact: null,
			hits: [
				[1, 0.576],
				[0, 0.55],
				[2, 0.52],
				[10, 0.52],
				[6, 0.504],
			],
		},
		{
			prompt: "Run tests/billing/invoice.spec.ts",
			query: "tests/billing/invoice.spec.ts",
			fact: null,
			hits: [
				[4, 0.518],
				[8, 0.511],
				[16, 0.504],
				[15, 0.5],
			],
		},
		{
			prompt: "Corre tests/billing/invoice.spec.ts y explica el resultado",
			query: "tests/billing/invoice.spec.ts Corre explica resultado",
			fact: null,
			hits: [[8, 0.536]],
		},
		{
			prompt: "Open config/regions/peru.yaml and sort the keys",
			query: "config/regions/peru.yaml Open sort keys",
			fact: null,
			hits: [[9, 0.563]],
		},
		{
			prompt: "Crea config/regions/chile.yaml con los mismos campos",
			query: "config/regions/chile.yaml Crea mismos campos",
			fact: null,
			hits: [[9, 0.633]],
		},
		{
			prompt: "Add a loading state to packages/ui/src/Button.tsx",
			query: "packages/ui/src/Button.tsx loading state",
			fact: null,
			hits: [
				[10, 0.53],
				[17, 0.525],
			],
		},
		{
			prompt: "Cambia el color de packages/ui/src/Badge.tsx a verde",
			query: "packages/ui/src/Badge.tsx Cambia color verde",
			fact: null,
			hits: [[10, 0.509]],
		},
		{
			prompt: "Write docs for src/http/headers.ts",
			query: "src/http/headers.ts Write docs",
			fact: null,
			hits: [
				[6, 0.543],
				[12, 0.538],
				[17, 0.519],
				[15, 0.508],
			],
		},
		{
			prompt: "Explain schema.sql",
			query: "schema.sql Explain",
			fact: null,
			hits: [[14, 0.508]],
		},
		{
			prompt: "Why does Button.tsx render twice?",
			query: "Button.tsx render twice",
			fact: null,
			hits: [
				[10, 0.546],
				[6, 0.535],
			],
		},
		{
			prompt: "Run tests/shipping/label.spec.ts and tell me why it fails",
			query: "tests/shipping/label.spec.ts tell fails",
			fact: null,
			hits: [[0, 0.503]],
		},
		{
			prompt: "Run test/api/orders.test.ts",
			query: "test/api/orders.test.ts",
			fact: null,
			hits: [
				[12, 0.562],
				[6, 0.519],
				[15, 0.509],
			],
		},
		{
			prompt: "Explain src/hooks/useCart.ts",
			query: "src/hooks/useCart.ts Explain",
			fact: null,
			hits: [
				[17, 0.593],
				[1, 0.518],
				[4, 0.507],
				[6, 0.505],
			],
		},
		{
			prompt: "Explica qué hace src/validation/email.ts",
			query: "src/validation/email.ts Explica hace",
			fact: null,
			hits: [
				[16, 0.633],
				[6, 0.607],
				[4, 0.525],
				[15, 0.521],
			],
		},
		{
			prompt: "Rename a function in src/queue/retry.ts",
			query: "src/queue/retry.ts Rename function",
			fact: null,
			hits: [],
		},
		{
			prompt: "Corre lib/export/zip.py",
			query: "lib/export/zip.py Corre",
			fact: null,
			hits: [[18, 0.568]],
		},
		{
			prompt: "Fix the types of src/components/Footer.tsx",
			query: "src/components/Footer.tsx types",
			fact: null,
			hits: [[10, 0.52]],
		},
		{
			prompt: "Corrige el formato de src/pages/about.tsx",
			query: "src/pages/about.tsx Corrige formato",
			fact: null,
			hits: [
				[12, 0.536],
				[4, 0.534],
				[10, 0.526],
				[16, 0.519],
				[17, 0.504],
			],
		},
		{
			prompt: "Delete test/helpers/old.ts",
			query: "test/helpers/old.ts Delete",
			fact: null,
			hits: [
				[0, 0.594],
				[15, 0.56],
				[1, 0.539],
			],
		},
		{
			prompt: "scripts/deploy/prod.sh",
			query: "scripts/deploy/prod.sh",
			fact: null,
			hits: [
				[18, 0.523],
				[7, 0.505],
			],
		},
		{
			prompt: "Add a comment to src/api/health.ts",
			query: "src/api/health.ts comment",
			fact: null,
			hits: [
				[6, 0.547],
				[15, 0.543],
				[12, 0.529],
				[17, 0.529],
				[16, 0.508],
			],
		},
		{
			prompt: "tools/evening/stickers.ts fails again, why?",
			query: "tools/evening/stickers.ts fails",
			fact: 0,
			hits: [
				[0, 0.715],
				[1, 0.646],
				[2, 0.559],
			],
		},
		{
			prompt: "Corre tools/evening/accounts.ts y dime por qué falla",
			query: "tools/evening/accounts.ts Corre dime falla",
			fact: 1,
			hits: [
				[1, 0.632],
				[2, 0.578],
				[0, 0.575],
				[4, 0.532],
				[10, 0.517],
			],
		},
		{
			prompt: "¿Por qué tools/evening/limits.ts se queda sin límite?",
			query: "tools/evening/limits.ts queda límite",
			fact: 2,
			hits: [
				[2, 0.724],
				[1, 0.613],
				[0, 0.605],
				[10, 0.53],
				[4, 0.526],
				[19, 0.504],
			],
		},
		{
			prompt:
				"src/import/orders.ts reads the partner CSV and the accents are broken",
			query: "src/import/orders.ts reads partner accents broken",
			fact: 3,
			hits: [
				[3, 0.64],
				[6, 0.533],
				[12, 0.513],
			],
		},
		{
			prompt:
				"src/import/orders.ts lee el CSV del partner y los acentos salen rotos",
			query: "src/import/orders.ts partner acentos salen rotos",
			fact: 3,
			hits: [
				[3, 0.593],
				[12, 0.548],
				[6, 0.534],
				[4, 0.508],
				[0, 0.501],
				[10, 0.5],
			],
		},
		{
			prompt: "Show the amount of the order on the screen src/pages/cart.tsx",
			query: "src/pages/cart.tsx Show amount order screen",
			fact: 4,
			hits: [
				[4, 0.623],
				[12, 0.529],
				[17, 0.511],
			],
		},
		{
			prompt: "Muestra el monto del pedido en la pantalla src/pages/cart.tsx",
			query: "src/pages/cart.tsx Muestra monto pedido pantalla",
			fact: 4,
			hits: [
				[4, 0.582],
				[10, 0.536],
				[12, 0.511],
			],
		},
		{
			prompt: "Crea el módulo src/modules/coupons.ts y lee su configuración",
			query: "src/modules/coupons.ts Crea módulo configuración",
			fact: 5,
			hits: [[4, 0.513]],
		},
		{
			prompt: "src/jobs/invoices.ts sends the same email twice",
			query: "src/jobs/invoices.ts sends email twice",
			fact: 6,
			hits: [[6, 0.757]],
		},
		{
			prompt: "The customer gets the same email two times",
			query: "customer gets email times",
			fact: 6,
			hits: [
				[6, 0.533],
				[17, 0.506],
			],
		},
		{
			prompt: "src/jobs/mailer.ts manda dos veces el mismo correo",
			query: "src/jobs/mailer.ts manda veces mismo correo",
			fact: 6,
			hits: [
				[6, 0.757],
				[1, 0.506],
			],
		},
		{
			prompt: "The accents of the partner file are broken",
			query: "accents partner file broken",
			fact: 3,
			hits: [[3, 0.683]],
		},
		{
			prompt: "tests/billing/refund.spec.ts times out on my machine",
			query: "tests/billing/refund.spec.ts times machine",
			fact: 8,
			hits: [
				[8, 0.642],
				[4, 0.56],
				[2, 0.551],
				[0, 0.544],
				[1, 0.508],
				[6, 0.5],
			],
		},
		{
			prompt: "La prueba refund.spec.ts agota el tiempo",
			query: "refund.spec.ts prueba agota tiempo",
			fact: 8,
			hits: [
				[8, 0.618],
				[2, 0.58],
				[1, 0.555],
				[0, 0.514],
				[17, 0.508],
			],
		},
		{
			prompt: "Cambia la tasa en config/regions/mexico.yaml",
			query: "config/regions/mexico.yaml Cambia tasa",
			fact: 9,
			hits: [[9, 0.662]],
		},
		{
			prompt: "El componente Modal.tsx pierde el foco al abrir",
			query: "Modal.tsx componente pierde foco abrir",
			fact: 10,
			hits: [[10, 0.722]],
		},
		{
			prompt: "The dialog loses the focus when it opens",
			query: "dialog loses focus opens",
			fact: 10,
			hits: [[10, 0.571]],
		},
		{
			prompt: "src/services/mail.ts reads process.env at the top of the file",
			query: "src/services/mail.ts process.env reads file",
			fact: 11,
			hits: [
				[6, 0.595],
				[11, 0.588],
				[18, 0.526],
				[5, 0.503],
			],
		},
		{
			prompt: "src/services/mail.ts lee process.env al importar y da undefined",
			query: "src/services/mail.ts process.env importar undefined",
			fact: 11,
			hits: [
				[11, 0.543],
				[6, 0.523],
			],
		},
		{
			prompt:
				"Add GET /orders in src/routes/orders.ts, it returns the list of orders",
			query: "src/routes/orders.ts returns list orders",
			fact: 12,
			hits: [
				[12, 0.621],
				[6, 0.521],
			],
		},
		{
			prompt:
				"Agrega en src/routes/orders.ts un endpoint público que devuelve la lista de pedidos",
			query:
				"src/routes/orders.ts Agrega endpoint público devuelve lista pedidos",
			fact: 12,
			hits: [[12, 0.648]],
		},
		{
			prompt: "src/import/shipments.ts recibe una fecha sin zona horaria",
			query: "src/import/shipments.ts recibe fecha zona horaria",
			fact: 13,
			hits: [
				[13, 0.539],
				[17, 0.538],
				[4, 0.512],
			],
		},
		{
			prompt: "src/import/shipments.ts gets a date without a time zone",
			query: "src/import/shipments.ts gets date without time zone",
			fact: 13,
			hits: [[13, 0.553]],
		},
		{
			prompt: "db/seed.sql fails on my new laptop",
			query: "db/seed.sql fails laptop",
			fact: 14,
			hits: [
				[14, 0.628],
				[7, 0.508],
			],
		},
		{
			prompt: "Write test/api/profile.test.ts for a logged-in user",
			query: "test/api/profile.test.ts Write logged-in user",
			fact: 15,
			hits: [
				[15, 0.657],
				[6, 0.512],
			],
		},
		{
			prompt:
				"Escribe test/api/profile.test.ts con un usuario que ya inició sesión",
			query: "test/api/profile.test.ts Escribe usuario inició sesión",
			fact: 15,
			hits: [
				[15, 0.586],
				[16, 0.505],
			],
		},
		{
			prompt: "Agrega la validación del RFC en src/pages/billing.tsx",
			query: "src/pages/billing.tsx Agrega validación",
			fact: 16,
			hits: [
				[16, 0.619],
				[8, 0.532],
				[9, 0.519],
				[4, 0.512],
				[15, 0.508],
			],
		},
		{
			prompt: "Validate the tax id in the form src/pages/billing.tsx",
			query: "src/pages/billing.tsx Validate form",
			fact: 16,
			hits: [
				[16, 0.619],
				[4, 0.536],
				[8, 0.501],
			],
		},
		{
			prompt: "Show the time since the last message in src/components/Chat.tsx",
			query: "src/components/Chat.tsx Show time since last message",
			fact: 17,
			hits: [
				[17, 0.613],
				[19, 0.507],
				[4, 0.505],
			],
		},
		{
			prompt: "Muestra hace cuánto llegó el mensaje en src/components/Chat.tsx",
			query: "src/components/Chat.tsx Muestra hace cuánto llegó mensaje",
			fact: 17,
			hits: [
				[17, 0.601],
				[19, 0.59],
			],
		},
		{
			prompt: "cli/report.py writes a large report and the process dies",
			query: "cli/report.py writes large report process dies",
			fact: 18,
			hits: [[18, 0.653]],
		},
		{
			prompt: "cli/report.py genera un reporte muy grande y el proceso muere",
			query: "cli/report.py genera reporte grande proceso muere",
			fact: 18,
			hits: [[18, 0.646]],
		},
		{
			prompt: "Envía un mensaje de WhatsApp desde src/orders/ship.ts",
			query: "WhatsApp src/orders/ship.ts Envía mensaje",
			fact: 19,
			hits: [
				[19, 0.62],
				[6, 0.518],
			],
		},
		{
			prompt: "Send a WhatsApp message from src/orders/ship.ts",
			query: "WhatsApp src/orders/ship.ts Send message",
			fact: 19,
			hits: [
				[19, 0.605],
				[6, 0.537],
				[4, 0.511],
			],
		},
	],
};
