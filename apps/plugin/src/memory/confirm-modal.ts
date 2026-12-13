import type { ConfirmRequest } from "@plugin/memory/memory-panel";
import { type App, Modal, Setting } from "@plugin/obsidian-api";

/**
 * Modal that asks the owner to confirm one destructive memory action. It resolves `true` only
 * after a click on the confirm button. A cancel, the Escape key or any other close resolves
 * `false`.
 */
class ConfirmModal extends Modal {
	private settled = false;

	/** Binds the modal to its text and to the resolver of its answer. */
	constructor(
		app: App,
		private readonly request: ConfirmRequest,
		private readonly resolve: (confirmed: boolean) => void,
	) {
		super(app);
	}

	/** Renders the title, the message as plain text, and the two buttons. */
	onOpen(): void {
		this.titleEl.setText(this.request.title);
		this.contentEl.empty();
		this.contentEl.createEl("p", { text: this.request.message });
		new Setting(this.contentEl)
			.addButton((button) =>
				button.setButtonText("Cancel").onClick(() => this.close()),
			)
			.addButton((button) =>
				button
					.setButtonText(this.request.confirmLabel)
					.setWarning()
					.onClick(() => {
						this.answer(true);
						this.close();
					}),
			);
	}

	/** Clears the content and resolves `false` when the owner did not confirm. */
	onClose(): void {
		this.contentEl.empty();
		this.answer(false);
	}

	/** Resolves the answer once. */
	private answer(confirmed: boolean): void {
		if (this.settled) return;
		this.settled = true;
		this.resolve(confirmed);
	}
}

/** Opens one confirmation modal and resolves the owner's answer. */
export function confirmInModal(
	app: App,
	request: ConfirmRequest,
): Promise<boolean> {
	return new Promise((resolve) => {
		new ConfirmModal(app, request, resolve).open();
	});
}
