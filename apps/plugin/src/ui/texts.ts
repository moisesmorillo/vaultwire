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
		versionLabel: "Version {version}",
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
		credentialWarning: "Tokens stored unencrypted on this device",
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
		capacityOf: "{used} of {limit}",
		capacityDatabase: "Notes and history",
		capacityAttachments: "Attachments",
		capacityFiles: "Files",
		capacityStorageHigh: "Storage is almost full.",
		capacityLimitReached: "The storage or the file count is at its limit.",
		capacityHistoryReduced: "The server removed old history to save space.",
		capacityAttachmentsHigh: "Attachments use a lot of storage.",
		capacityWarningOther: "The server reports a capacity warning.",
		capacityMark: "Warning",
		capacityNoteNearLimit: "At the limit, the server accepts only deletions.",
		capacityNoteOnlyDeletions: "The server accepts only deletions now.",
		sizeMegabytes: "{value} MB",
		sizeGigabytes: "{value} GB",
		sizeUnderTenthMb: "less than 0.1 MB",
		factDeletedFiles: "Deleted files on the server",
		factLastSuccess: "Last successful sync",
		factLastFailure: "Last sync failure",
		requestFailed: "Sync request failed. {details}.",
		transportNetwork: "network",
		transportOther: "other",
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
		reasonApplyBinaryDeleteCapabilitiesUnavailable:
			"Binary delete capabilities are unavailable",
		reasonApplyBinaryReadCapabilityUnavailableAfterConflictPreservation:
			"Binary read capability is unavailable after conflict preservation",
		reasonApplyBinaryRecoveryBytesMissingCorrupt:
			"Binary recovery bytes are missing or corrupt",
		reasonApplyBinaryRecoveryCannotCompleteEntry:
			"Binary recovery cannot complete this entry",
		reasonApplyBinaryRecoveryCapabilityUnavailable:
			"Binary recovery capability is unavailable",
		reasonApplyBinaryRecoveryCopyChangedDuringApply:
			"Binary recovery copy changed during apply",
		reasonApplyBinaryRecoveryCopyEditedBeforeApplyFinished:
			"Binary recovery copy was edited before apply finished",
		reasonApplyBinaryRecoveryIdentityChangedBeforeApplyCompleted:
			"Binary recovery identity changed before apply completed",
		reasonApplyBinaryRecoveryPathContainsDifferentBytes:
			"Binary recovery path contains different bytes",
		reasonApplyBinaryRenameCapabilitiesUnavailable:
			"Binary rename capabilities are unavailable",
		reasonApplyBinaryRenameConflictCopyChangedBeforeApply:
			"Binary rename conflict copy changed before apply",
		reasonApplyBinaryRenameDestinationChangedAfterConflictPreservation:
			"Binary rename destination changed after conflict preservation",
		reasonApplyBinaryRenameDestinationNoVerifiedPreApply:
			"Binary rename destination has no verified pre-apply copy",
		reasonApplyBinaryRenamePreApplyCopyChangedBefore:
			"Binary rename pre-apply copy changed before replacement",
		reasonApplyBinaryRenameSourceChangedAfterConflictPreservation:
			"Binary rename source changed after conflict preservation",
		reasonApplyBinaryRenameSourceConflictCopyChangedBefore:
			"Binary rename source conflict copy changed before trash",
		reasonApplyBinaryTrashCapabilityUnavailableAfterConflictPreservation:
			"Binary trash capability is unavailable after conflict preservation",
		reasonApplyConflictCopyChangedDuringRemoteApply:
			"Conflict copy changed during remote apply",
		reasonApplyConflictCopyPathContainsDifferentBytes:
			"Conflict copy path contains different bytes",
		reasonApplyConflictCopyEditedBeforeApplyFinished:
			"Conflict copy was edited before the apply finished",
		reasonApplyInlineRenameDestinationChangedBeforeGuardedApply:
			"Inline rename destination changed before guarded apply",
		reasonApplyInlineTextRecoveryBytesMissingCorrupt:
			"Inline-text recovery bytes are missing or corrupt",
		reasonApplyInlineTextRecoveryIdentityInvalid:
			"Inline-text recovery identity is invalid",
		reasonApplyInlineTextReplacementIncompleteBinaryRecoveryIdentity:
			"Inline-text replacement has incomplete binary recovery identity",
		reasonApplyLocalBinaryChangedAfterDeleteRecoveryCopy:
			"Local binary changed after delete recovery copy",
		reasonApplyLocalBinaryChangedAfterDeleteRecoveryNamed:
			"Local binary changed after delete recovery was named",
		reasonApplyLocalBinaryChangedBeforeRecoveryCopySaved:
			"Local binary changed before its recovery copy was saved",
		reasonApplyLocalBinaryRenameSidesRemainVisibleConflict:
			"Local binary rename sides remain visible as conflict copies",
		reasonApplyLocalBytesChangedAfterInlineTextPreservation:
			"Local bytes changed after inline-text preservation",
		reasonApplyLocalBytesChangedAfterTextConflictPreservation:
			"Local bytes changed after text conflict preservation",
		reasonApplyLocalFileExceedsSupportedApplySize:
			"Local file exceeds the supported apply size",
		reasonApplyLocalRecoveryBytesChangedBeforeBlobReplacement:
			"Local recovery bytes changed before blob replacement",
		reasonApplyLocalTextChangedAfterConflictCopySaved:
			"Local text changed after its conflict copy was saved",
		reasonApplyLocalTextChangedBeforeConflictCopySaved:
			"Local text changed before its conflict copy was saved",
		reasonApplyLocalTextDisappearedBeforeConflictPreservation:
			"Local text disappeared before conflict preservation",
		reasonApplyMoreLocalByteVersionsChangedDurableRecovery:
			"More local byte versions changed than durable recovery can retain",
		reasonApplyNoValidRecoveryCopyPathFitsCanonical:
			"No valid recovery-copy path fits the canonical path limit",
		reasonApplyObservedBinaryBytesMatchRecoveryIdentity:
			"Observed binary bytes do not match their recovery identity",
		reasonApplyObsidianTrashConfirmBinaryDelete:
			"Obsidian trash did not confirm the binary delete",
		reasonApplyObsidianTrashConfirmRemoteDelete:
			"Obsidian trash did not confirm the remote delete",
		reasonApplyObsidianTrashConfirmRenameSource:
			"Obsidian trash did not confirm the rename source",
		reasonApplyPinnedRemoteBinaryConflictChangedBeforeSaved:
			"Pinned remote binary conflict changed before it was saved",
		reasonApplyRecoveryBytesChangedDuringRetentionRefresh:
			"Recovery bytes changed during retention refresh",
		reasonApplyRecoveryCopyChangedWhileRetentionClockRefreshed:
			"Recovery copy changed while its retention clock refreshed",
		reasonApplyRecoveryRetentionClockRefreshed:
			"Recovery retention clock could not be refreshed",
		reasonApplyRemoteApplyFailedNeedsRecovery:
			"Remote apply failed and needs recovery",
		reasonApplyRemoteBinaryPathCollidesLocalCaseFolded:
			"Remote binary path collides with a local case-folded or Unicode-equivalent path",
		reasonApplyRemotePathCollidesLocalCaseFoldedUnicode:
			"Remote path collides with a local case-folded or Unicode-equivalent path",
		reasonApplyRemoteTextCreateConfirmedLocalBytesNeed:
			"Remote text create was not confirmed; local bytes need review",
		reasonApplyRemoteTextConfirmedAfterConflictCopy:
			"Remote text was not confirmed after conflict copy",
		reasonApplyRenameSourceChangedAfterRecoveryCopySaved:
			"Rename source changed after its recovery copy was saved",
		reasonApplySettingsChangedDuringGuardedWriteObservedVersions:
			"Settings changed during guarded write. Observed versions need review",
		reasonApplyUnexpectedTextAppearedDuringBlobReplacement:
			"Unexpected text appeared during blob replacement",
		reasonEnrollmentRejected:
			"Enrollment create rejected ({failure}) for {path}",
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
			versionLabel: "Versión {version}",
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
			credentialWarning: "Los tokens se guardan sin cifrar en este dispositivo",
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
			capacityOf: "{used} de {limit}",
			capacityDatabase: "Notas e historial",
			capacityAttachments: "Adjuntos",
			capacityFiles: "Archivos",
			capacityStorageHigh: "El almacenamiento está casi lleno.",
			capacityLimitReached:
				"El almacenamiento o el número de archivos llegó a su límite.",
			capacityHistoryReduced:
				"El servidor eliminó historial antiguo para ahorrar espacio.",
			capacityAttachmentsHigh: "Los adjuntos usan mucho almacenamiento.",
			capacityWarningOther: "El servidor informa de un aviso de capacidad.",
			capacityMark: "Aviso",
			capacityNoteNearLimit:
				"En el límite, el servidor solo acepta eliminaciones.",
			capacityNoteOnlyDeletions:
				"El servidor solo acepta eliminaciones por ahora.",
			sizeMegabytes: "{value} MB",
			sizeGigabytes: "{value} GB",
			sizeUnderTenthMb: "menos de 0,1 MB",
			factDeletedFiles: "Archivos eliminados en el servidor",
			factLastSuccess: "Última sincronización correcta",
			factLastFailure: "Último fallo de sincronización",
			requestFailed: "Falló la solicitud de sincronización. {details}.",
			transportNetwork: "Error de red",
			transportOther: "Otro error",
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
				"El texto local entró en conflicto con una versión remota más reciente",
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
			reasonApplyBinaryDeleteCapabilitiesUnavailable:
				"Las funciones de eliminación de binarios no están disponibles",
			reasonApplyBinaryReadCapabilityUnavailableAfterConflictPreservation:
				"La lectura de binarios no está disponible después de conservar el conflicto",
			reasonApplyBinaryRecoveryBytesMissingCorrupt:
				"Los bytes de recuperación del binario faltan o están dañados",
			reasonApplyBinaryRecoveryCannotCompleteEntry:
				"La recuperación de binarios no puede completar esta entrada",
			reasonApplyBinaryRecoveryCapabilityUnavailable:
				"La recuperación de binarios no está disponible",
			reasonApplyBinaryRecoveryCopyChangedDuringApply:
				"La copia de recuperación del binario cambió durante la aplicación",
			reasonApplyBinaryRecoveryCopyEditedBeforeApplyFinished:
				"La copia de recuperación del binario se editó antes de terminar la aplicación",
			reasonApplyBinaryRecoveryIdentityChangedBeforeApplyCompleted:
				"La identidad de recuperación del binario cambió antes de completar la aplicación",
			reasonApplyBinaryRecoveryPathContainsDifferentBytes:
				"La ruta de recuperación del binario contiene bytes diferentes",
			reasonApplyBinaryRenameCapabilitiesUnavailable:
				"Las funciones de cambio de nombre de binarios no están disponibles",
			reasonApplyBinaryRenameConflictCopyChangedBeforeApply:
				"La copia de conflicto del cambio de nombre del binario cambió antes de la aplicación",
			reasonApplyBinaryRenameDestinationChangedAfterConflictPreservation:
				"El destino del cambio de nombre del binario cambió después de conservar el conflicto",
			reasonApplyBinaryRenameDestinationNoVerifiedPreApply:
				"El destino del cambio de nombre del binario no tiene una copia previa verificada",
			reasonApplyBinaryRenamePreApplyCopyChangedBefore:
				"La copia previa del cambio de nombre del binario cambió antes del reemplazo",
			reasonApplyBinaryRenameSourceChangedAfterConflictPreservation:
				"El origen del cambio de nombre del binario cambió después de conservar el conflicto",
			reasonApplyBinaryRenameSourceConflictCopyChangedBefore:
				"La copia de conflicto del origen cambió antes de enviarlo a la papelera",
			reasonApplyBinaryTrashCapabilityUnavailableAfterConflictPreservation:
				"La papelera para binarios no está disponible después de conservar el conflicto",
			reasonApplyConflictCopyChangedDuringRemoteApply:
				"La copia de conflicto cambió durante la aplicación remota",
			reasonApplyConflictCopyPathContainsDifferentBytes:
				"La ruta de la copia de conflicto contiene bytes diferentes",
			reasonApplyConflictCopyEditedBeforeApplyFinished:
				"La copia de conflicto se editó antes de terminar la aplicación",
			reasonApplyInlineRenameDestinationChangedBeforeGuardedApply:
				"El destino del cambio de nombre del texto cambió antes de la aplicación protegida",
			reasonApplyInlineTextRecoveryBytesMissingCorrupt:
				"Los bytes de recuperación del texto faltan o están dañados",
			reasonApplyInlineTextRecoveryIdentityInvalid:
				"La identidad de recuperación del texto no es válida",
			reasonApplyInlineTextReplacementIncompleteBinaryRecoveryIdentity:
				"El reemplazo del texto tiene una identidad de recuperación de binario incompleta",
			reasonApplyLocalBinaryChangedAfterDeleteRecoveryCopy:
				"El binario local cambió después de la copia de recuperación de la eliminación",
			reasonApplyLocalBinaryChangedAfterDeleteRecoveryNamed:
				"El binario local cambió después de nombrar la recuperación de la eliminación",
			reasonApplyLocalBinaryChangedBeforeRecoveryCopySaved:
				"El binario local cambió antes de guardar su copia de recuperación",
			reasonApplyLocalBinaryRenameSidesRemainVisibleConflict:
				"Los dos lados del cambio de nombre del binario local siguen visibles como copias de conflicto",
			reasonApplyLocalBytesChangedAfterInlineTextPreservation:
				"Los bytes locales cambiaron después de conservar el texto",
			reasonApplyLocalBytesChangedAfterTextConflictPreservation:
				"Los bytes locales cambiaron después de conservar el conflicto de texto",
			reasonApplyLocalFileExceedsSupportedApplySize:
				"El archivo local supera el tamaño de aplicación admitido",
			reasonApplyLocalRecoveryBytesChangedBeforeBlobReplacement:
				"Los bytes de recuperación locales cambiaron antes de reemplazar el binario",
			reasonApplyLocalTextChangedAfterConflictCopySaved:
				"El texto local cambió después de guardar su copia de conflicto",
			reasonApplyLocalTextChangedBeforeConflictCopySaved:
				"El texto local cambió antes de guardar su copia de conflicto",
			reasonApplyLocalTextDisappearedBeforeConflictPreservation:
				"El texto local desapareció antes de conservar el conflicto",
			reasonApplyMoreLocalByteVersionsChangedDurableRecovery:
				"Cambiaron más versiones locales de las que la recuperación puede conservar",
			reasonApplyNoValidRecoveryCopyPathFitsCanonical:
				"Ninguna ruta válida de copia de recuperación cabe en el límite de la ruta canónica",
			reasonApplyObservedBinaryBytesMatchRecoveryIdentity:
				"Los bytes observados del binario no coinciden con su identidad de recuperación",
			reasonApplyObsidianTrashConfirmBinaryDelete:
				"La papelera de Obsidian no confirmó la eliminación del binario",
			reasonApplyObsidianTrashConfirmRemoteDelete:
				"La papelera de Obsidian no confirmó la eliminación remota",
			reasonApplyObsidianTrashConfirmRenameSource:
				"La papelera de Obsidian no confirmó el origen del cambio de nombre",
			reasonApplyPinnedRemoteBinaryConflictChangedBeforeSaved:
				"El conflicto del binario remoto fijado cambió antes de guardarlo",
			reasonApplyRecoveryBytesChangedDuringRetentionRefresh:
				"Los bytes de recuperación cambiaron durante la renovación de la retención",
			reasonApplyRecoveryCopyChangedWhileRetentionClockRefreshed:
				"La copia de recuperación cambió mientras se renovaba su plazo de retención",
			reasonApplyRecoveryRetentionClockRefreshed:
				"No se pudo renovar el plazo de retención de la recuperación",
			reasonApplyRemoteApplyFailedNeedsRecovery:
				"Falló la aplicación remota y necesita recuperación",
			reasonApplyRemoteBinaryPathCollidesLocalCaseFolded:
				"La ruta del binario remoto choca con una ruta local que solo difiere en mayúsculas o en la forma Unicode",
			reasonApplyRemotePathCollidesLocalCaseFoldedUnicode:
				"La ruta remota choca con una ruta local que solo difiere en mayúsculas o en la forma Unicode",
			reasonApplyRemoteTextCreateConfirmedLocalBytesNeed:
				"No se confirmó la creación del texto remoto. Revisa los bytes locales",
			reasonApplyRemoteTextConfirmedAfterConflictCopy:
				"No se confirmó el texto remoto después de la copia de conflicto",
			reasonApplyRenameSourceChangedAfterRecoveryCopySaved:
				"El origen del cambio de nombre cambió después de guardar su copia de recuperación",
			reasonApplySettingsChangedDuringGuardedWriteObservedVersions:
				"Los ajustes cambiaron durante la escritura protegida. Revisa las versiones observadas",
			reasonApplyUnexpectedTextAppearedDuringBlobReplacement:
				"Apareció un texto inesperado durante el reemplazo del binario",
			reasonEnrollmentRejected:
				"Se rechazó la creación en la inscripción ({failure}) para {path}",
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

/** Key of the enrollment rejection. Its text is a template, so no exact identifier equals it. */
const ENROLLMENT_REJECTION_KEY = "reasonEnrollmentRejected" satisfies TextKey;

/**
 * Shape of an enrollment rejection reason, as `reconciliation.ts` builds it. The first group is
 * the protocol code or `HTTP <status>`. The second group is the vault path. Both stay data.
 */
const ENROLLMENT_REJECTION = /^Enrollment create rejected \((.*?)\) for (.*)$/s;

/** Catalog key of each failure class that is a word. A status class such as `4xx` stays data. */
const TRANSPORT_CLASS_KEYS: Readonly<Record<string, TextKey>> = {
	network: "transportNetwork",
	other: "transportOther",
};

/**
 * Reason identifier, as the sync engine stores it, to its catalog key. The identifier is the
 * English text of the key. A reason that is not here has no translation.
 */
const REASON_KEYS: ReadonlyMap<string, TextKey> = new Map(
	(Object.keys(TEXTS[DEFAULT_LOCALE_ID]) as TextKey[])
		.filter(
			(key) =>
				key.startsWith(REASON_KEY_PREFIX) && key !== ENROLLMENT_REJECTION_KEY,
		)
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
	 * An enrollment rejection gives its translated sentence around the unchanged code and path.
	 * Any other reason, such as a protocol code, comes back unchanged.
	 */
	reason(identifier: string): string;
	/**
	 * Text to show for the class of a failed sync request. `network` and `other` have a name in
	 * each language. A status class such as `4xx` comes back unchanged.
	 */
	transportClass(name: string): string;
	/** Formats a whole number with the digit grouping of the language. */
	count(value: number): string;
	/**
	 * Shows a byte count in decimal units with at most one decimal: megabytes below one
	 * gigabyte, gigabytes from there. One megabyte is 1,000,000 bytes. A count below
	 * {@link SIZE_FLOOR_BYTES} gives a bound, not a number.
	 */
	size(bytes: number): string;
	/**
	 * Tells how long before `now` the time `at` was, in the words of the language: "now" below
	 * one minute, then whole minutes, then whole hours below 24 hours, rounded down. From 24
	 * hours it counts the calendar days of the device time zone between the two dates, so
	 * "yesterday" always means the date before today. Both values are epoch milliseconds. A time
	 * after `now`, as a device clock that runs behind gives, shows as "now".
	 */
	relativeTime(at: number, now: number): string;
	/**
	 * Shows one time in epoch milliseconds as a date with the hours and the minutes, without
	 * seconds, in the device time zone and in the format of the language.
	 */
	dateTime(at: number): string;
}

/** Smallest byte count that shows as a number. Below it, the text is "less than 0.1 MB". */
const SIZE_FLOOR_BYTES = 100_000;

/** Bytes in one decimal megabyte. */
const MEGABYTE = 1_000_000;

/** Milliseconds in one minute. */
const MINUTE_MS = 60_000;

/** Milliseconds in one hour. */
const HOUR_MS = 60 * MINUTE_MS;

/** Milliseconds in one day of 24 hours. */
const DAY_MS = 24 * HOUR_MS;

/** Epoch milliseconds of the start of the calendar day of the device that holds `at`. */
function startOfLocalDay(at: number): number {
	const date = new Date(at);
	return new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate(),
	).getTime();
}

/**
 * Count of calendar days of the device time zone from the date of `from` to the date of `to`.
 * The count is rounded, because a day with a clock change has 23 or 25 hours.
 */
function calendarDaysBetween(from: number, to: number): number {
	return Math.round((startOfLocalDay(to) - startOfLocalDay(from)) / DAY_MS);
}

/**
 * Makes the texts of one language. Each result is plain text. Put it in a text node or in a
 * Notice, never in markup. The journal and the dismissal keys always hold a reason identifier,
 * never the result of `reason`.
 */
export function createPluginText(locale: LocaleId): PluginText {
	const numbers = new Intl.NumberFormat(locale);
	const decimals = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
	const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	const dates = new Intl.DateTimeFormat(locale, {
		dateStyle: "medium",
		timeStyle: "short",
	});
	return {
		locale,
		t: (key, values) => translate(TEXTS, locale, key, values),
		reason: (identifier) => {
			const key = REASON_KEYS.get(identifier);
			if (key) return translate(TEXTS, locale, key);
			const rejection = ENROLLMENT_REJECTION.exec(identifier);
			if (!rejection) return identifier;
			return translate(TEXTS, locale, ENROLLMENT_REJECTION_KEY, {
				failure: rejection[1] ?? "",
				path: rejection[2] ?? "",
			});
		},
		transportClass: (name) => {
			const key = Object.hasOwn(TRANSPORT_CLASS_KEYS, name)
				? TRANSPORT_CLASS_KEYS[name]
				: undefined;
			return key ? translate(TEXTS, locale, key) : name;
		},
		count: (value) => numbers.format(value),
		size: (bytes) => {
			if (bytes < SIZE_FLOOR_BYTES)
				return translate(TEXTS, locale, "sizeUnderTenthMb");
			// Select the unit from the rounded value, so 999.96 MB shows as 1 GB.
			const megabytes = Math.round((bytes / MEGABYTE) * 10) / 10;
			return megabytes < 1_000
				? translate(TEXTS, locale, "sizeMegabytes", {
						value: decimals.format(megabytes),
					})
				: translate(TEXTS, locale, "sizeGigabytes", {
						value: decimals.format(megabytes / 1_000),
					});
		},
		relativeTime: (at, now) => {
			const elapsed = Math.max(0, now - at);
			if (elapsed < MINUTE_MS) return relative.format(0, "second");
			if (elapsed < HOUR_MS)
				return relative.format(-Math.floor(elapsed / MINUTE_MS), "minute");
			if (elapsed < DAY_MS)
				return relative.format(-Math.floor(elapsed / HOUR_MS), "hour");
			return relative.format(-calendarDaysBetween(at, now), "day");
		},
		dateTime: (at) => dates.format(at),
	};
}
