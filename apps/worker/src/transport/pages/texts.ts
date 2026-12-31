/**
 * Texts of the Worker pages without a console script: consent, note bridge and message page.
 * English is the default language. Each other language has the same keys.
 * @packageDocumentation
 */
import { defineCatalog, type LocaleId, translate } from "@vaultwire/ui";
import { escapeHtml } from "@worker/transport/pages/html";

/**
 * Catalog of the pages. A `msg*` text is the displayed form of one plain error body. Its
 * English value equals that body, and a test keeps the two equal. The logic matches the plain
 * body, never a text of this catalog.
 */
export const PAGE_TEXTS = defineCatalog(
	{
		consentTitle: "Authorize {client} · Vaultwire",
		consentHeading: "Authorize {client}?",
		consentLead: "Review the requested permissions before you continue.",
		consentFooter:
			"Protected by Cloudflare Access. Revoke later from Connected clients.",
		factServer: "Server",
		factApplication: "Application",
		factRedirect: "Redirect URI",
		factRequestedOn: "Requested on",
		permissionsHeading: "Permissions requested",
		scopeRequired: "Required",
		scopeReadTitle: "Read notes",
		scopeReadText: "Search and read the notes of your vault.",
		scopeWriteTitle: "Write notes",
		scopeWriteText:
			"Create and edit notes. This permission alone does not let the application delete notes.",
		scopeDeleteTitle: "Delete notes",
		scopeDeleteText: "Delete notes from your vault.",
		deleteCaution:
			"This application will be able to delete notes. Clear this permission if it must not delete notes.",
		approve: "Approve access",
		deny: "Deny",
		memoryHeading: "Memory access",
		factRole: "Role",
		factScopes: "Scopes",
		factRepository: "Repository",
		roleRecall: "Memory MCP client: recall for one repository",
		roleAdapter: "Local capture adapter: recall and capture for one repository",
		roleImporter: "Importer: import staging only, no repository binding",
		boundProject: "Bound project: {path} ({id})",
		projectLegend: "Project of this repository",
		projectNew: "New project",
		projectAlias: "Alias of {path}",
		refusalRemoteCount: "The request must name exactly one repository remote.",
		refusalRemoteUnsupported:
			"The repository remote is not supported. Memory stays off for this repository.",
		refusalGeneric: "This request cannot be approved.",
		refusalNext:
			"Nothing was granted. Correct the remote in the application, then start the request again.",
		ownerScopeTitle: "Administer agent memory",
		ownerScopeText:
			"Projects, aliases, grants, kill switches and the semantic budget. The access ends after {minutes} minutes and does not renew. It gives no vault access.",
		openTitle: "Open a note in Obsidian · Vaultwire",
		openHeading: "Open in Obsidian",
		openLead: "This page sends the note link to Obsidian.",
		openAction: "Open in Obsidian",
		openCopy: "Copy link",
		openChecking: "Checking the note link.",
		openLinkLabel: "Note link",
		openHelp: "This page does not confirm that Obsidian opened the note.",
		openStatusInvalid:
			"No valid note target was found. Check the link and try again.",
		openStatusReady:
			"If Obsidian is not ready, sync the note and select Open in Obsidian again.",
		openStatusBlocked:
			"Automatic open was blocked. Select Open in Obsidian to try again.",
		openStatusCopied:
			"Link copied. Paste it into Obsidian or select Open in Obsidian.",
		openStatusCopyFailed: "Copy is unavailable. Select and copy the Note link.",
		messageTitle: "{message} · Vaultwire",
		messageStatus: "HTTP status {status}",
		msgUnauthorized: "Unauthorized",
		msgOauthNotConfigured: "OAuth is not configured",
		msgVaultNameMissing: "Vault object name is not configured",
		msgInvalidAuthorization: "Invalid authorization request",
		msgInvalidDecision: "Invalid consent decision",
		msgInvalidScopes: "Invalid consent scopes",
		msgExpiredConsent: "Invalid or expired consent",
		msgInvalidConsent: "Invalid consent",
		msgBindingRefused: "Memory binding refused: {reason}",
		msgRouteNotFound: "404 Not Found",
		msgNotFound: "Not found",
		msgInternalError: "Internal Server Error",
		hintSignIn:
			"Sign in with the owner account through Cloudflare Access. Then open the link again.",
		hintOauthSettings:
			"Examine the OAuth and Access settings of the Worker. Then try again.",
		hintVaultName: "Set VAULT_OBJECT_NAME in the Worker configuration.",
		hintStartAgain:
			"Nothing was granted. Start the connection again from the application.",
		hintExpired:
			"This request is too old or was already used. Start a new request from the application.",
		hintBinding:
			"Nothing was granted. Review the project, then start a new request from the application.",
		hintAddress: "Make sure that the address is correct.",
		hintLater: "Try again later. If the error stays, read the Worker logs.",
		hintGeneric: "Go back and try again.",
	},
	{
		es: {
			consentTitle: "Autorizar a {client} · Vaultwire",
			consentHeading: "¿Autorizar a {client}?",
			consentLead: "Revisa los permisos solicitados antes de continuar.",
			consentFooter:
				"Protegido por Cloudflare Access. Puedes revocar el acceso después en Clientes conectados.",
			factServer: "Servidor",
			factApplication: "Aplicación",
			factRedirect: "URI de redirección",
			factRequestedOn: "Fecha de la solicitud",
			permissionsHeading: "Permisos solicitados",
			scopeRequired: "Obligatorio",
			scopeReadTitle: "Leer notas",
			scopeReadText: "Buscar y leer las notas de tu bóveda.",
			scopeWriteTitle: "Escribir notas",
			scopeWriteText:
				"Crear y editar notas. Este permiso por sí solo no permite eliminar notas.",
			scopeDeleteTitle: "Eliminar notas",
			scopeDeleteText: "Eliminar notas de tu bóveda.",
			deleteCaution:
				"Esta aplicación podrá eliminar notas. Desmarca este permiso si no debe eliminar notas.",
			approve: "Aprobar acceso",
			deny: "Denegar",
			memoryHeading: "Acceso a la memoria",
			factRole: "Rol",
			factScopes: "Permisos",
			factRepository: "Repositorio",
			roleRecall: "Cliente MCP de memoria: consulta para un repositorio",
			roleAdapter:
				"Adaptador local de captura: consulta y captura para un repositorio",
			roleImporter:
				"Importador: solo prepara importaciones, sin vínculo con un repositorio",
			boundProject: "Proyecto vinculado: {path} ({id})",
			projectLegend: "Proyecto de este repositorio",
			projectNew: "Proyecto nuevo",
			projectAlias: "Alias de {path}",
			refusalRemoteCount:
				"La solicitud debe indicar exactamente un remoto de repositorio.",
			refusalRemoteUnsupported:
				"El remoto del repositorio no es compatible. La memoria sigue desactivada para este repositorio.",
			refusalGeneric: "Esta solicitud no se puede aprobar.",
			refusalNext:
				"No se concedió nada. Corrige el remoto en la aplicación y luego inicia la solicitud de nuevo.",
			ownerScopeTitle: "Administrar la memoria de agentes",
			ownerScopeText:
				"Proyectos, alias, concesiones, interruptores de emergencia y el presupuesto semántico. El acceso termina después de {minutes} minutos y no se renueva. No da acceso a la bóveda.",
			openTitle: "Abrir una nota en Obsidian · Vaultwire",
			openHeading: "Abrir en Obsidian",
			openLead: "Esta página envía el enlace de la nota a Obsidian.",
			openAction: "Abrir en Obsidian",
			openCopy: "Copiar enlace",
			openChecking: "Comprobando el enlace de la nota.",
			openLinkLabel: "Enlace de la nota",
			openHelp: "Esta página no confirma que Obsidian abrió la nota.",
			openStatusInvalid:
				"No se encontró un destino de nota válido. Revisa el enlace e inténtalo de nuevo.",
			openStatusReady:
				"Si Obsidian no está listo, sincroniza la nota y selecciona Abrir en Obsidian de nuevo.",
			openStatusBlocked:
				"Se bloqueó la apertura automática. Selecciona Abrir en Obsidian para intentarlo de nuevo.",
			openStatusCopied:
				"Enlace copiado. Pégalo en Obsidian o selecciona Abrir en Obsidian.",
			openStatusCopyFailed:
				"No se puede copiar. Selecciona y copia el Enlace de la nota.",
			messageTitle: "{message} · Vaultwire",
			messageStatus: "Estado HTTP {status}",
			msgUnauthorized: "No autorizado",
			msgOauthNotConfigured: "OAuth no está configurado",
			msgVaultNameMissing:
				"El nombre del objeto de la bóveda no está configurado",
			msgInvalidAuthorization: "Solicitud de autorización no válida",
			msgInvalidDecision: "Decisión de consentimiento no válida",
			msgInvalidScopes: "Permisos de consentimiento no válidos",
			msgExpiredConsent: "Consentimiento no válido o vencido",
			msgInvalidConsent: "Consentimiento no válido",
			msgBindingRefused: "Vínculo de memoria rechazado: {reason}",
			msgRouteNotFound: "404 No encontrado",
			msgNotFound: "No encontrado",
			msgInternalError: "Error interno del servidor",
			hintSignIn:
				"Inicia sesión con la cuenta del propietario en Cloudflare Access. Luego abre el enlace de nuevo.",
			hintOauthSettings:
				"Revisa la configuración de OAuth y de Access del Worker. Luego inténtalo de nuevo.",
			hintVaultName: "Define VAULT_OBJECT_NAME en la configuración del Worker.",
			hintStartAgain:
				"No se concedió nada. Inicia la conexión de nuevo desde la aplicación.",
			hintExpired:
				"Esta solicitud es muy antigua o ya se usó. Inicia una solicitud nueva desde la aplicación.",
			hintBinding:
				"No se concedió nada. Revisa el proyecto y luego inicia una solicitud nueva desde la aplicación.",
			hintAddress: "Comprueba que la dirección es correcta.",
			hintLater:
				"Inténtalo más tarde. Si el error sigue, lee los registros del Worker.",
			hintGeneric: "Vuelve e inténtalo de nuevo.",
		},
	},
);

/** Key of one text of {@link PAGE_TEXTS}. */
export type PageTextKey = keyof (typeof PAGE_TEXTS)["en"];

/**
 * Give one catalog text as plain text, for a caller that escapes it later, such as the page
 * title. `values` are plain text.
 */
export function pageTextPlain(
	locale: LocaleId,
	key: PageTextKey,
	values: Readonly<Record<string, string | number>> = {},
): string {
	return translate(PAGE_TEXTS, locale, key, values);
}

/**
 * Give one catalog text as escaped HTML. `values` are plain text from the server or the
 * request. The function puts them in the text and then escapes the complete result, so a value
 * cannot add markup.
 */
export function pageText(
	locale: LocaleId,
	key: PageTextKey,
	values: Readonly<Record<string, string | number>> = {},
): string {
	return escapeHtml(pageTextPlain(locale, key, values));
}
