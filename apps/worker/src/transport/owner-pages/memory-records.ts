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

/**
 * Render the memories of one scope, newest first, as escaped plain text. The page runs no script
 * and makes no link from stored text.
 */
export function renderMemoryRecordsPage(
	page: MemoryRecordsPageViewModel,
): string {
	const { view } = page;
	const notes = [
		view.suspended
			? "This project is suspended, so agents get none of these memories."
			: "",
		view.complete
			? ""
			: "The list is not complete. The server checks the notes again. Open the page later.",
		view.suppressed > 0
			? `Recall skips ${view.suppressed} more ${view.suppressed === 1 ? "record" : "records"}. The issues on the memory page say why.`
			: "",
	].filter((note) => note !== "");
	const items = view.records.map(
		(record) => `<li class="record-item">${recordText(record)}</li>`,
	);
	return renderOwnerShell(
		"memory",
		`<header class="page-header"><div><p class="breadcrumb"><a href="/owner/memory">Memory</a></p><h1>Memories</h1><p>${stored(view.label)}: ${memoryCount(view.records.length)}, newest first.</p></div></header>${notes
			.map((note) => `<p class="notice">${note}</p>`)
			.join(
				"",
			)}<section class="panel"><p class="footnote">This text is what an agent reads.</p>${
			items.length === 0
				? '<p class="muted">No memories.</p>'
				: `<ul class="record-list">${items.join("")}</ul>`
		}</section>`,
		page.service,
	);
}
