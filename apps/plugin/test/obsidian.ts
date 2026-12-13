/** Supplies a desktop platform default for tests that do not select mobile. */
export const Platform = {
	/** Keeps lifecycle tests from inferring native behavior without an explicit mock. */
	get isMobile(): boolean {
		return false;
	},
};

/** Text file identity used by host API tests that mock Obsidian Vault methods. */
export class TFile {
	/** Binds a test file to its current vault path. */
	constructor(public path: string) {}
}

/** Folder identity with its indexed children, as the Obsidian vault index reports it. */
export class TFolder {
	/** Indexed child files and folders. Hidden disk entries never appear here. */
	children: Array<TFile | TFolder> = [];
	/** Binds a test folder to its current vault path. */
	constructor(public path: string) {}
}

/** Supplies a host class for tests that replace Obsidian through their own lifecycle mock. */
export class Plugin {}
/** Host view base placeholder for tests that import the memory view module. */
export class ItemView {}
/** Host modal base placeholder for tests that import the confirmation modal module. */
export class Modal {}
/** Empty host notice used only when tests import the plugin composition. */
export class Notice {}
/** Host settings tab base used to resolve plugin settings imports in tests. */
export class PluginSettingTab {}
/** Host settings control placeholder for tests that do not render the UI. */
export class Setting {}
/** Host request function placeholder for tests that do not send network requests. */
export function requestUrl(_request: unknown): never {
	throw new Error("requestUrl is unavailable in this test");
}
