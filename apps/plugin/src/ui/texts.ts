/**
 * Texts of the plugin interface in each language: the settings tab, the sync status and the
 * notices. This is the one catalog of the plugin. Logic never reads a text of this file to make
 * a decision.
 * @packageDocumentation
 */
import {
	type Catalog,
	DEFAULT_LOCALE_ID,
	defineCatalog,
	type LocaleId,
	translate,
} from "@vaultwire/ui";

/**
 * Catalog of the plugin. A key that starts with `reason` holds one attention or stale reason.
 * Its English text is the identifier that the sync engine stores in the journal and compares by
 * exact text, so that English text must not change here unless the engine changes it.
 */
export const TEXTS = defineCatalog(
	{
		tabsLabel: "Vaultwire settings sections",
		tabConnection: "Connection",
		tabSync: "Sync",
		tabCategories: "Categories",
		serverUrlName: "Server URL",
		serverUrlDesc:
			"HTTPS service URL that ends with /v1. Vaultwire saves the origin and adds /v1 to each request.",
		deviceNameName: "Device name",
		deviceNameDesc:
			"Name of this device in the owner console and in conflict copies. Vaultwire computes it once on this device.",
		editName: "Edit name",
		coexistenceName: "Coexistence mode",
		coexistenceDesc: "Require confirmation before local deletes and renames.",
		connectionName: "Device connection",
		connectionDesc: "Connect this Obsidian device with browser authorization.",
		connect: "Connect",
		cancel: "Cancel",
		masterName: "Sync settings categories",
		masterDesc:
			"Every device must opt in. Reload Obsidian after settings sync changes.",
		categoryAppearance: "Appearance",
		categoryCore: "Core",
		categoryCommunityPlugins: "Community plugins",
		categoryDesc:
			"Sync this category only while Sync settings categories is on.",
		themeName: "Theme",
		themeDesc:
			"Colors of this settings tab on this device. Match Obsidian follows the Obsidian theme.",
		themeMatch: "Match Obsidian",
		sessionStatus: "Status: {status}",
		sessionDisconnected: "disconnected",
		sessionConnecting: "connecting",
		sessionConnected: "connected",
		sessionReconnect: "reconnect",
		openAuthorizationPage: "Open authorization page",
		authorizationMobile: "Use Open authorization page to continue.",
		authorizationDesktop: "If no browser appears, use Open authorization page.",
		authorizationFailed: "Could not start device authorization",
		credentialWarning: "tokens stored unencrypted on this device",
		syncStatusAnnouncement: "Sync status: {state}",
		stateSettled: "Up to date",
		stateSyncing: "Syncing",
		statePending: "Changes pending",
		statePaused: "Paused",
		stateAttention: "Needs attention",
		stateDisconnected: "Disconnected",
		stateRevoked: "Access revoked",
		stateBackupFailed: "Backup failed",
		syncNow: "Sync now",
		pause: "Pause",
		resume: "Resume",
		reconnect: "Reconnect",
		attentionTitle: "Needs attention",
		confirmationsTitle: "Confirmations",
		pendingTitle: "Pending files",
		detailsTitle: "Server and sync",
		filesTitle: "Files outside sync",
		nothingPending: "Nothing needs your attention.",
		factCapacity: "Capacity",
		capacityUnknown: "Unknown",
		capacityUsed: "{used} of {limit} bytes used",
		factServerFiles: "Server files",
		serverFiles: "{live} live, {deleted} deleted",
		factLastSuccess: "Last successful sync (UTC)",
		factLastFailure: "Last sync failure (UTC)",
		capacityWarning: "Server capacity warning: {code}",
		requestFailed: "Sync request failed. {details}.",
		retryIn: "retry in {seconds} s",
		storageFailure:
			"Local sync state could not be verified. Publishing is paused.",
		coexistenceRisk:
			"iCloud and this plugin write the same files. Text hash checks protect concurrent edits. Binary writes have a best-effort protection window.",
		coexistenceSummary:
			"Coexistence confirmations: {confirmations}. Unavailable paths: {unavailable}.",
		unavailableReason: "Unavailable while iCloud holds a placeholder.",
		staleDefault: "Original revision is no longer current.",
		localDelete: "Local delete",
		localRename: "Local rename to {to}",
		confirmDelete: "Confirm delete",
		confirmDeleteLabel: "Confirm delete {path}",
		confirmRename: "Confirm rename",
		confirmRenameLabel: "Confirm rename {path} to {to}",
		keepServerState: "Keep server state",
		keepServerStateLabel: "Keep server state {path}",
		showUnsupported: "Show unsupported files",
		showExcluded: "Show excluded files",
		fileListEmpty: "No files.",
		openPendingLabel: "Open pending file {path}",
		open: "Open",
		openLabel: "Open {path}",
		dismiss: "Dismiss",
		dismissLabel: "Dismiss {path}: {reason}",
		dismissInformational: "Dismiss all informational attention",
		noticeAuthorizationFailed: "Device authorization failed",
		noticeConflictCopy: "Vaultwire kept your version as {path}",
		noticeLinkRejected: "Vaultwire could not open this note link",
		noticeNoteNotFound: "Vaultwire could not find the note after sync",
		noticeCannotSync: "Vaultwire cannot sync this note now",
		noticeNoteOpened: "Vaultwire opened the requested note",
		noticeNoteNotOpened: "Vaultwire could not open the requested note",
		noticeConfigurationPath: "Cannot open configuration path: {path}",
		noticeMissingPath: "Cannot open missing or non-file path: {path}",
		noticeOpenFailed: "Could not open path: {path}",
		reasonBinaryConflictCopy:
			"Local binary bytes were preserved as a conflict copy",
		reasonChangedAfterQueue: "Local file changed after publication was queued",
		reasonTextMetRemote: "Local text met newer remote content",
		reasonFileTooLarge: "File exceeds the 25 MB sync limit",
		reasonInlineTooLarge: "Inline text exceeds the publication size limit",
		reasonNoEpoch: "Confirmed base has no vault epoch",
		reasonDeleteOverlappedRestore:
			"Live delete overlapped a pending restore. Local bytes and remote state were preserved.",
		reasonDeleteSuperseded:
			"Live delete was superseded by newer local or remote state",
		reasonDeleteNoSource: "Delete has no confirmed live source revision",
		reasonOfflineDeleteCancelled:
			"Offline delete was cancelled by a newer remote change",
		reasonOfflineRenameResolved:
			"Offline rename was resolved against newer remote state",
		reasonRevoked: "Device authorization was revoked",
		reasonBytesUnavailable:
			"Exact local bytes are unavailable for queued publication",
		reasonChangedWhileQueued: "Local file changed while publication was queued",
		reasonNotUtf8: "Current inline file is not valid UTF-8",
		reasonQueuedFileAbsent: "Queued file is absent from the local vault",
		reasonNeedsRecoveryCopy: "Queued bytes need a visible recovery copy",
		reasonOldEpoch: "Operation belongs to an old vault epoch",
		reasonRejectedRetained: "Rejected operation retained for recovery",
		reasonDeleteBlockedByCreate:
			"Delete intent was blocked by its rejected create",
		reasonDeleteReceiptMismatch:
			"Delete intent no longer matches its create receipt",
		reasonSyncSizeLimit: "File exceeds the supported synchronization size",
		reasonEnrollmentSizeLimit: "Inline text exceeds the enrollment size limit",
		reasonBinaryEnrollment: "Binary enrollment capability is unavailable",
		reasonDeleteRowUnconfirmed:
			"Delete row is not a confirmed manifest revision",
		reasonNoTextContent: "Remote entry has no text content",
		reasonBlobUnavailable: "Blob synchronization is not available yet",
		reasonStaleEpoch: "The source base is stale after a vault epoch change.",
		reasonStaleSourcePlaceholder:
			"The source path is unavailable while iCloud holds a placeholder.",
		reasonStaleSourceExists:
			"The source path exists again. Keep server state or review it.",
		reasonStaleDestinationExcluded:
			"The rename destination is excluded from synchronization.",
		reasonStaleDestinationPlaceholder:
			"The rename destination is unavailable while iCloud holds a placeholder.",
		reasonStaleDestinationGone:
			"The rename destination is no longer available.",
		reasonStaleNoRevision: "No live source revision was observed.",
		reasonStaleRevisionChanged: "The observed source revision changed.",
	},
	{
		es: {
			tabsLabel: "Secciones de los ajustes de Vaultwire",
			tabConnection: "Conexión",
			tabSync: "Sincronización",
			tabCategories: "Categorías",
			serverUrlName: "URL del servidor",
			serverUrlDesc:
				"URL HTTPS del servicio, que termina en /v1. Vaultwire guarda el origen y añade /v1 a cada solicitud.",
			deviceNameName: "Nombre del dispositivo",
			deviceNameDesc:
				"Nombre de este dispositivo en la consola y en las copias de conflicto. Vaultwire lo calcula una vez en este dispositivo.",
			editName: "Editar nombre",
			coexistenceName: "Modo de coexistencia",
			coexistenceDesc:
				"Pide confirmación antes de propagar eliminaciones y cambios de nombre locales.",
			connectionName: "Conexión del dispositivo",
			connectionDesc:
				"Conecta este dispositivo de Obsidian con autorización en el navegador.",
			connect: "Conectar",
			cancel: "Cancelar",
			masterName: "Sincronizar categorías de ajustes",
			masterDesc:
				"Cada dispositivo debe activarlo. Recarga Obsidian después de cambiar la sincronización de ajustes.",
			categoryAppearance: "Apariencia",
			categoryCore: "Núcleo",
			categoryCommunityPlugins: "Plugins de la comunidad",
			categoryDesc:
				"Esta categoría solo se sincroniza si Sincronizar categorías de ajustes está activado.",
			themeName: "Tema",
			themeDesc:
				"Colores de esta pestaña de ajustes en este dispositivo. Igual que Obsidian sigue el tema de Obsidian.",
			themeMatch: "Igual que Obsidian",
			sessionStatus: "Estado: {status}",
			sessionDisconnected: "desconectado",
			sessionConnecting: "conectando",
			sessionConnected: "conectado",
			sessionReconnect: "debes reconectar",
			openAuthorizationPage: "Abrir la página de autorización",
			authorizationMobile:
				"Usa Abrir la página de autorización para continuar.",
			authorizationDesktop:
				"Si no se abre el navegador, usa Abrir la página de autorización.",
			authorizationFailed: "No se pudo iniciar la autorización del dispositivo",
			credentialWarning: "los tokens se guardan sin cifrar en este dispositivo",
			syncStatusAnnouncement: "Estado de la sincronización: {state}",
			stateSettled: "Al día",
			stateSyncing: "Sincronizando",
			statePending: "Cambios pendientes",
			statePaused: "En pausa",
			stateAttention: "Requiere atención",
			stateDisconnected: "Sin conexión",
			stateRevoked: "Acceso revocado",
			stateBackupFailed: "Falló la copia de seguridad",
			syncNow: "Sincronizar ahora",
			pause: "Pausar",
			resume: "Reanudar",
			reconnect: "Reconectar",
			attentionTitle: "Requiere atención",
			confirmationsTitle: "Confirmaciones",
			pendingTitle: "Archivos pendientes",
			detailsTitle: "Servidor y sincronización",
			filesTitle: "Archivos fuera de la sincronización",
			nothingPending: "Nada requiere tu atención.",
			factCapacity: "Capacidad",
			capacityUnknown: "Desconocida",
			capacityUsed: "{used} de {limit} bytes usados",
			factServerFiles: "Archivos en el servidor",
			serverFiles: "{live} activos, {deleted} eliminados",
			factLastSuccess: "Última sincronización correcta (UTC)",
			factLastFailure: "Último fallo de sincronización (UTC)",
			capacityWarning: "Aviso de capacidad del servidor: {code}",
			requestFailed: "Falló la solicitud de sincronización. {details}.",
			retryIn: "reintento en {seconds} s",
			storageFailure:
				"No se pudo verificar el estado local de sincronización. La publicación está en pausa.",
			coexistenceRisk:
				"iCloud y este plugin escriben los mismos archivos. Las comprobaciones de hash del texto protegen las ediciones simultáneas. Los archivos binarios solo tienen una ventana de protección aproximada.",
			coexistenceSummary:
				"Confirmaciones de coexistencia: {confirmations}. Rutas no disponibles: {unavailable}.",
			unavailableReason:
				"No disponible mientras iCloud mantiene un marcador de posición.",
			staleDefault: "La revisión original ya no es la actual.",
			localDelete: "Eliminación local",
			localRename: "Cambio de nombre local a {to}",
			confirmDelete: "Confirmar eliminación",
			confirmDeleteLabel: "Confirmar eliminación de {path}",
			confirmRename: "Confirmar cambio de nombre",
			confirmRenameLabel: "Confirmar cambio de nombre de {path} a {to}",
			keepServerState: "Conservar el estado del servidor",
			keepServerStateLabel: "Conservar el estado del servidor de {path}",
			showUnsupported: "Mostrar archivos no compatibles",
			showExcluded: "Mostrar archivos excluidos",
			fileListEmpty: "No hay archivos.",
			openPendingLabel: "Abrir el archivo pendiente {path}",
			open: "Abrir",
			openLabel: "Abrir {path}",
			dismiss: "Descartar",
			dismissLabel: "Descartar {path}: {reason}",
			dismissInformational: "Descartar todos los avisos informativos",
			noticeAuthorizationFailed: "Falló la autorización del dispositivo",
			noticeConflictCopy: "Vaultwire guardó tu versión como {path}",
			noticeLinkRejected: "Vaultwire no pudo abrir este enlace de nota",
			noticeNoteNotFound:
				"Vaultwire no encontró la nota después de sincronizar",
			noticeCannotSync: "Vaultwire no puede sincronizar esta nota ahora",
			noticeNoteOpened: "Vaultwire abrió la nota solicitada",
			noticeNoteNotOpened: "Vaultwire no pudo abrir la nota solicitada",
			noticeConfigurationPath:
				"No se puede abrir una ruta de configuración: {path}",
			noticeMissingPath:
				"No se puede abrir una ruta que falta o que no es un archivo: {path}",
			noticeOpenFailed: "No se pudo abrir la ruta: {path}",
			reasonBinaryConflictCopy:
				"Los bytes binarios locales se guardaron como copia de conflicto",
			reasonChangedAfterQueue:
				"El archivo local cambió después de poner la publicación en cola",
			reasonTextMetRemote:
				"El texto local coincidió con contenido remoto más reciente",
			reasonFileTooLarge:
				"El archivo supera el límite de sincronización de 25 MB",
			reasonInlineTooLarge:
				"El texto supera el límite de tamaño de publicación",
			reasonNoEpoch: "La base confirmada no tiene época de bóveda",
			reasonDeleteOverlappedRestore:
				"La eliminación coincidió con una restauración pendiente. Se conservaron los bytes locales y el estado remoto.",
			reasonDeleteSuperseded:
				"Un estado local o remoto más reciente reemplazó la eliminación",
			reasonDeleteNoSource:
				"La eliminación no tiene una revisión de origen activa y confirmada",
			reasonOfflineDeleteCancelled:
				"Un cambio remoto más reciente canceló la eliminación sin conexión",
			reasonOfflineRenameResolved:
				"El cambio de nombre sin conexión se resolvió con un estado remoto más reciente",
			reasonRevoked: "Se revocó la autorización del dispositivo",
			reasonBytesUnavailable:
				"Los bytes locales exactos no están disponibles para la publicación en cola",
			reasonChangedWhileQueued:
				"El archivo local cambió mientras la publicación estaba en cola",
			reasonNotUtf8: "El archivo de texto actual no es UTF-8 válido",
			reasonQueuedFileAbsent: "El archivo en cola no está en la bóveda local",
			reasonNeedsRecoveryCopy:
				"Los bytes en cola necesitan una copia de recuperación visible",
			reasonOldEpoch: "La operación pertenece a una época de bóveda anterior",
			reasonRejectedRetained:
				"La operación rechazada se conserva para su recuperación",
			reasonDeleteBlockedByCreate:
				"La creación rechazada bloqueó la intención de eliminar",
			reasonDeleteReceiptMismatch:
				"La intención de eliminar ya no coincide con el recibo de su creación",
			reasonSyncSizeLimit:
				"El archivo supera el tamaño de sincronización admitido",
			reasonEnrollmentSizeLimit:
				"El texto supera el límite de tamaño de la inscripción",
			reasonBinaryEnrollment:
				"La inscripción de archivos binarios no está disponible",
			reasonDeleteRowUnconfirmed:
				"La fila de eliminación no es una revisión confirmada del manifiesto",
			reasonNoTextContent: "La entrada remota no tiene contenido de texto",
			reasonBlobUnavailable:
				"La sincronización de archivos binarios aún no está disponible",
			reasonStaleEpoch:
				"La base de origen quedó obsoleta tras un cambio de época de la bóveda.",
			reasonStaleSourcePlaceholder:
				"La ruta de origen no está disponible mientras iCloud mantiene un marcador de posición.",
			reasonStaleSourceExists:
				"La ruta de origen existe de nuevo. Conserva el estado del servidor o revísala.",
			reasonStaleDestinationExcluded:
				"El destino del cambio de nombre está excluido de la sincronización.",
			reasonStaleDestinationPlaceholder:
				"El destino del cambio de nombre no está disponible mientras iCloud mantiene un marcador de posición.",
			reasonStaleDestinationGone:
				"El destino del cambio de nombre ya no está disponible.",
			reasonStaleNoRevision: "No se observó ninguna revisión de origen activa.",
			reasonStaleRevisionChanged: "La revisión de origen observada cambió.",
		},
	},
);

/** Key of one text of {@link TEXTS}. */
export type TextKey = typeof TEXTS extends Catalog<infer Key> ? Key : never;

/** Values for the placeholders of one text. */
export type TextValues = Readonly<Record<string, string | number>>;

/** Gives one text of the plugin in one language. See {@link createPluginText}. */
export type Translator = (key: TextKey, values?: TextValues) => string;

/** Prefix of each catalog key that holds an attention or stale reason. */
const REASON_KEY_PREFIX = "reason";

/**
 * Reason identifier, as the sync engine stores it, to its catalog key. The identifier is the
 * English text of the key. A reason that is not here has no translation.
 */
const REASON_KEYS: ReadonlyMap<string, TextKey> = new Map(
	(Object.keys(TEXTS[DEFAULT_LOCALE_ID]) as TextKey[])
		.filter((key) => key.startsWith(REASON_KEY_PREFIX))
		.map((key) => [TEXTS[DEFAULT_LOCALE_ID][key], key]),
);

/** Each reason identifier that has a translation, for tests that compare them with the engine. */
export const TRANSLATED_REASONS: readonly string[] = [...REASON_KEYS.keys()];

/** Texts and formats of one language, for the code that renders the interface. */
export interface PluginText {
	/** Language of each result. */
	readonly locale: LocaleId;
	/** Gives one catalog text with its placeholders filled. */
	readonly t: Translator;
	/**
	 * Text to show for one attention or stale reason. A known identifier gives its translation.
	 * Any other reason, such as a protocol code, comes back unchanged.
	 */
	reason(identifier: string): string;
	/** Formats a whole number with the digit grouping of the language. */
	count(value: number): string;
}

/**
 * Makes the texts of one language. Each result is plain text. Put it in a text node or in a
 * Notice, never in markup. The journal and the dismissal keys always hold a reason identifier,
 * never the result of `reason`.
 */
export function createPluginText(locale: LocaleId): PluginText {
	const numbers = new Intl.NumberFormat(locale);
	return {
		locale,
		t: (key, values) => translate(TEXTS, locale, key, values),
		reason: (identifier) => {
			const key = REASON_KEYS.get(identifier);
			return key ? translate(TEXTS, locale, key) : identifier;
		},
		count: (value) => numbers.format(value),
	};
}
