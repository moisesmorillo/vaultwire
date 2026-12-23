import type {
	ImportCounts,
	ImportEntry,
	ImportView,
} from "@worker/application/memory-owner";
import {
	escapeHtml,
	formatUtcDateTime,
} from "@worker/transport/owner-pages/format";
import {
	type OwnerServiceMetadata,
	renderOwnerShell,
} from "@worker/transport/owner-pages/shell";

/** The ledger can change between this preview and confirmation. */
const effects: Record<keyof ImportCounts, string> = {
	published_project: "Publish to the project",
	published_general: "Publish to general memory",
	discarded: "Discard",
	duplicate: "Already a memory. Remove the staged item only",
	retired: "Retired memory. Remove the staged item only",
};
/** Encode a guard or an approved destination as an inert form value. */
function hidden(name: string, value: string): string {
	return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}
/** Render a staged fact as isolated text. Only the list offers destination controls. */
function renderItem(item: ImportEntry): string {
	const id = escapeHtml(item.id);
	const facts = [
		item.kind,
		`Origin: ${item.origin}`,
		`Agent hint: ${item.hint}`,
		`Client: ${item.client}`,
		`Expires: ${formatUtcDateTime(item.expiresAt)}`,
	];
	const text = `<bdi class="record-text client-name">${escapeHtml(item.condition)}</bdi><bdi class="record-text">${escapeHtml(item.learning)}</bdi><span class="client-id">${facts.map((value) => `<bdi>${escapeHtml(value)}</bdi>`).join(" · ")}</span>`;
	if (item.choice) {
		const { destination, effect } = item.choice;
		return `<li class="record-item">${text}<p>${escapeHtml(destination)}: ${effects[effect]}.</p>${hidden("item", `${item.id}.${destination}`)}</li>`;
	}
	const options = ["project", "general", "discard"]
		.map(
			(value) =>
				`<option value="${value}"${item.hint === value ? " selected" : ""}>${value}</option>`,
		)
		.join("");
	return `<li class="record-item"><label class="record-choice"><input type="checkbox" name="item" value="${id}.${escapeHtml(item.hint)}"><span>${text}</span></label><label>Destination <select name="destination.${id}">${options}</select></label></li>`;
}
/** The preview has one confirmation button and a separate approval for any general destination. */
export function renderImportPage(
	view: ImportView,
	csrf: string,
	service: OwnerServiceMetadata,
	message?: string,
): string {
	const preview = Boolean(view.binding);
	const guard =
		hidden("csrf", csrf) +
		hidden("project", view.project) +
		hidden("epoch", view.epoch) +
		(view.binding ? hidden("binding", view.binding) : "");
	const general = view.items.some(
		(item) => item.choice?.destination === "general",
	)
		? '<label><input type="checkbox" name="confirm_general" value="on" required> I approve general memory for all projects.</label>'
		: "";
	const form = view.items.length
		? `<form class="record-form" method="post" action="/owner/memory/import/${preview ? "publish" : "preview"}">${guard}<ul class="record-list">${view.items.map(renderItem).join("")}</ul>${general}<div class="record-actions"><button>${preview ? "Confirm import" : "Preview import"}</button></div></form>`
		: "<p>No staged items.</p>";
	return renderOwnerShell(
		"memory",
		`<header class="page-header"><div><p class="breadcrumb"><a href="/owner/memory">Memory</a></p><h1>${preview ? "Preview import" : "Import"}</h1><p><bdi>${escapeHtml(view.label)}</bdi></p></div></header>${message ? `<p class="notice" role="status">${escapeHtml(message)}</p>` : ""}<section class="panel">${view.more ? `<p>${view.more} more pending.</p>` : ""}${form}</section>`,
		service,
	);
}
