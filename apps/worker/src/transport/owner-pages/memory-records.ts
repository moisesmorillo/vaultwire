import { MEMORY_RECORD_SELECTION_MAX } from "@vaultwire/protocol";
import type {
	MemoryRecordEntry,
	MemoryRecordsView,
} from "@worker/application/memory-owner";
import {
	escapeHtml,
	formatUtcDateTime,
} from "@worker/transport/owner-pages/format";
import type { OwnerServiceMetadata } from "@worker/transport/owner-pages/shell";
import { renderOwnerShell } from "@worker/transport/owner-pages/shell";

/** Facts of one record page. The renderer escapes every stored string. */
export interface MemoryRecordsPageViewModel {
	/** Optional service facts for the shell footer. */
	service?: OwnerServiceMetadata;
	/** CSRF value that the form on the page sends back once. */
	csrf: string;
	/** Result or refusal of a form, as fixed plain text. Absent on a normal page. */
	message?: string;
	/** Records of one scope from one Vault transaction, unescaped. */
	view: MemoryRecordsView;
}

/** URL of the record page of one scope. Both parts are safe: a scope is hex digits or `general`. */
export function memoryRecordsUrl(scope: string): string {
	return `/owner/memory/records?scope=${encodeURIComponent(scope)}`;
}

/** Number of memories in words, such as `1 memory`. */
export function memoryCount(count: number): string {
	return `${count} ${count === 1 ? "memory" : "memories"}`;
}

/**
 * Render stored text as plain text. `bdi` keeps direction characters of the text away from the
 * text around it. A URL or Markdown in the text stays text.
 */
function stored(text: string, className?: string): string {
	return `<bdi${className ? ` class="${className}"` : ""}>${escapeHtml(text)}</bdi>`;
}

/** Render the text and the facts of one record. */
function recordText(record: MemoryRecordEntry): string {
	return `${stored(record.condition, "record-text client-name")}${stored(record.learning, "record-text")}<span class="client-id">${stored(record.kind)} · learned ${formatUtcDateTime(record.learnedAt)} · last written by ${stored(record.writer)}</span>`;
}

/** Value that names one record at the shown ledger revision. A schema checks both parts. */
function recordValue(record: MemoryRecordEntry): string {
	return escapeHtml(`${record.memoryId}.${record.ledgerRev}`);
}

/** Render the hidden fields that every record form carries. */
function formGuard({ csrf, view }: MemoryRecordsPageViewModel): string {
	return Object.entries({ csrf, scope: view.scope, epoch: view.epoch })
		.map(
			([name, value]) =>
				`<input type="hidden" name="${name}" value="${escapeHtml(value)}">`,
		)
		.join("");
}

/**
 * Render the memories of one scope, newest first, as escaped plain text. Each memory has a box
 * that selects it for the deletion preview. A suspended project has no boxes, because its records
 * cannot change. The page runs no script and makes no link from stored text.
 */
export function renderMemoryRecordsPage(
	page: MemoryRecordsPageViewModel,
): string {
	const { view, message } = page;
	const count = view.records.length;
	const notes = [
		message ?? "",
		view.suspended
			? "This project is suspended, so agents get none of these memories. Resume the project to delete memories."
			: "",
		view.complete
			? ""
			: "The list is not complete. The server checks the notes again. Open the page later.",
		view.suppressed > 0
			? `Recall skips ${view.suppressed} more ${view.suppressed === 1 ? "record" : "records"}. The issues on the memory page say why.`
			: "",
	].filter((note) => note !== "");
	const items = view.records.map((record) =>
		view.suspended
			? `<li class="record-item">${recordText(record)}</li>`
			: `<li class="record-item"><label class="record-choice"><input type="checkbox" name="record" value="${recordValue(record)}"><span>${recordText(record)}</span></label></li>`,
	);
	const list = `<ul class="record-list">${items.join("")}</ul>`;
	const limit =
		count > MEMORY_RECORD_SELECTION_MAX
			? ` Select at most ${MEMORY_RECORD_SELECTION_MAX} memories at a time.`
			: "";
	const content =
		count === 0
			? '<p class="muted">No memories.</p>'
			: view.suspended
				? list
				: `<form class="record-form" method="post" action="/owner/memory/records/preview">${formGuard(page)}${list}<div class="record-actions"><button class="button-danger">Preview the deletion</button></div></form>`;
	return renderOwnerShell(
		"memory",
		`<header class="page-header"><div><p class="breadcrumb"><a href="/owner/memory">Memory</a></p><h1>Memories</h1><p>${stored(view.label)}: ${memoryCount(count)}, newest first.</p></div></header>${notes
			.map((note) => `<p class="notice" role="status">${escapeHtml(note)}</p>`)
			.join(
				"",
			)}<section class="panel"><p class="footnote">This text is what an agent reads.${limit}</p>${content}</section>`,
		page.service,
	);
}

/**
 * Render the selected memories of `view.records` again with the effects of their deletion and one
 * confirm form. The button names the number of memories and the scope.
 */
export function renderMemoryDeletionPreview(
	page: MemoryRecordsPageViewModel,
): string {
	const { view } = page;
	const count = memoryCount(view.records.length);
	const effects = [
		"Agents stop getting these memories at once. A session that already got one keeps it until that session ends.",
		"The notes leave the vault and your synced devices.",
		"The history keeps the old text for about 30 days. You can restore a note in that time. A restored note is text only: agents do not get it again.",
		"The same fact with the same words is not saved again. An agent can save it with other words.",
	];
	const back = memoryRecordsUrl(view.scope);
	return renderOwnerShell(
		"memory",
		`<header class="page-header"><div><p class="breadcrumb"><a href="/owner/memory">Memory</a> / <a href="${back}">Memories</a></p><h1>Delete ${count}?</h1><p>${stored(view.label)}</p></div></header><section class="panel"><h2>Selected memories</h2><ul class="record-list">${view.records
			.map((record) => `<li class="record-item">${recordText(record)}</li>`)
			.join(
				"",
			)}</ul></section><section class="panel safety-panel"><h2>What happens</h2><ul class="record-effects">${effects
			.map((effect) => `<li>${effect}</li>`)
			.join(
				"",
			)}</ul><div class="record-actions"><form method="post" action="/owner/memory/records/delete">${formGuard(page)}${view.records
			.map(
				(record) =>
					`<input type="hidden" name="record" value="${recordValue(record)}">`,
			)
			.join(
				"",
			)}<button class="button-danger record-confirm">Delete ${count} from ${escapeHtml(view.label)}</button></form><a class="button button-secondary" href="${back}">Cancel</a></div></section>`,
		page.service,
	);
}
