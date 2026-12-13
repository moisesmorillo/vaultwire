import type { MemoryPanel } from "@plugin/memory/memory-panel";
import { ItemView, type WorkspaceLeaf } from "@plugin/obsidian-api";

/** Obsidian view type of the owner Memory view. */
export const MEMORY_VIEW_TYPE = "vaultwire-memory";

/**
 * Obsidian view that hosts one memory panel. The panel owns the rendering and the owner calls.
 * Closing the view unmounts the panel, which drops the owner state from memory.
 */
export class MemoryView extends ItemView {
	/** Binds the view to its leaf, its panel and the callback that runs after close. */
	constructor(
		leaf: WorkspaceLeaf,
		private readonly panel: MemoryPanel,
		private readonly onClosed: () => void,
	) {
		super(leaf);
	}

	/** Returns the registered view type. */
	getViewType(): string {
		return MEMORY_VIEW_TYPE;
	}

	/** Returns the tab title. */
	getDisplayText(): string {
		return "Vaultwire memory";
	}

	/** Returns the Lucide icon name of the tab. */
	getIcon(): string {
		return "brain";
	}

	/** Mounts the panel and reads the owner state when an owner approval is live. */
	async onOpen(): Promise<void> {
		this.panel.mount(this.contentEl);
		await this.panel.load();
	}

	/** Unmounts the panel and reports the close to the plugin. */
	async onClose(): Promise<void> {
		this.panel.unmount();
		this.onClosed();
	}
}
