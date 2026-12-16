/**
 * Structural types of the Pi 1.8 extension API subset that the memory extension uses. The
 * package does not depend on `@earendil-works/pi-coding-agent`: Pi passes its real objects, and
 * these types name only the members that the extension reads or calls. The README records the
 * probe that confirmed each event shape.
 * @packageDocumentation
 */

/** Notice level of `ctx.ui.notify`. */
export type PiNotifyLevel = "info" | "warning" | "error";

/** Members of the Pi `ExtensionContext` that the extension uses. */
export interface PiContext {
	/** Working directory of the session. */
	cwd: string;
	/** `true` in the TUI and RPC modes, `false` in print and JSON modes. */
	hasUI: boolean;
	/** User interface. */
	ui: {
		/** Show one line to the user. A no-op without a UI. It never throws. */
		notify(message: string, level?: PiNotifyLevel): void;
	};
	/** Read-only session state. */
	sessionManager: {
		/** Current session ID: a UUID, unless `--session-id` sets another text. */
		getSessionId(): string;
		/** Folder of the session files of this working directory. */
		getSessionDir(): string;
		/** Path of the current session file, or `undefined` for an ephemeral session. */
		getSessionFile(): string | undefined;
		/**
		 * Entries of the current branch, root first. A forked session holds the entries that it
		 * copied from its parent.
		 */
		getBranch(): PiSessionEntry[];
	};
	/** Abort signal of the active run, or `undefined` when no run is active. Esc aborts it. */
	signal?: AbortSignal;
}

/**
 * One session entry, as far as the extension reads it. A `custom_message` entry is a message
 * that an extension injected, for example a recall block.
 */
export interface PiSessionEntry {
	/** Entry type, for example `message` or `custom_message`. */
	type: string;
	/** Extension message type of a `custom_message` entry. */
	customType?: string;
	/** Text, or text and image blocks, of a `custom_message` entry. */
	content?: unknown;
	/** Message of a `message` entry, for example a tool result. */
	message?: {
		/** Message role, for example `toolResult`. */
		role?: string;
		/** Tool name of a `toolResult` message. */
		toolName?: string;
		/** Text, or text and image blocks. */
		content?: unknown;
	};
}

/** `input`: user input arrives, before skill and template expansion. */
export interface PiInputEvent {
	/** `"interactive"` (typed), `"rpc"` (API) or `"extension"` (`pi.sendUserMessage`). */
	source: "interactive" | "rpc" | "extension";
}

/** `session_start`: a session starts, loads or reloads. */
export interface PiSessionStartEvent {
	/** Why the session starts. */
	reason: "startup" | "reload" | "new" | "resume" | "fork";
	/** Session file of the session before it, for `new`, `resume` and `fork`. */
	previousSessionFile?: string;
}

/** `before_agent_start`: a run starts after input handling. */
export interface PiBeforeAgentStartEvent {
	/** `"user"` for a prompt, `"custom"` for a run that an extension message started. */
	messageType: "user" | "custom";
	/** Prompt text. Present only for `messageType: "user"`. */
	prompt?: string;
}

/** Message that a `before_agent_start` handler injects into the run. */
export interface PiInjectedMessage {
	/** Extension-owned message type. */
	customType: string;
	/** Text that Pi sends to the model and stores in the session. */
	content: string;
	/** Whether the TUI shows the message. */
	display: boolean;
}

/** `agent_settled`: Pi will not continue the run. Pi awaits the handler before the next run. */
export interface PiAgentSettledEvent {
	/** `true` when the run ended because the user aborted it. */
	aborted: boolean;
}

/**
 * `tool_result`: one tool call finished. For `bash`, `input.command` is the command. Pi 1.8
 * sets `details` for `bash` only when it truncated the output. The extension does not read it.
 */
export interface PiToolResultEvent {
	/** Tool name, for example `bash`. */
	toolName: string;
	/** Tool arguments after validation. */
	input: unknown;
	/** Whether the result is an error. */
	isError: boolean;
	/** Content blocks for the model, for example text and images. */
	content?: unknown[];
	/**
	 * Structured result. For `bash`, Pi sets `exit_code` only when the command ended. An abort,
	 * a timeout or an end without an exit code throws, and the result then has no `exit_code`.
	 */
	structuredContent?: unknown;
}

/**
 * Change of one tool result. Pi drops the structured content when a change has only `content`,
 * so the extension always gives both (`docs/extensions.md`, "tool_result").
 */
export interface PiToolResultChange {
	/** All content blocks, the original ones included. */
	content: unknown[];
	/** Original structured content. */
	structuredContent: unknown;
}

/** `session_shutdown`: Pi tears down the session runtime and awaits the handler. */
export interface PiSessionShutdownEvent {
	/** Why the session ends. */
	reason: "quit" | "reload" | "new" | "resume" | "fork";
}

/** Result of one tool call. */
export interface PiToolResult {
	/** Text blocks for the model. */
	content: { type: "text"; text: string }[];
	/** Structured data for renderers. The extension sends none. */
	details: Record<string, never>;
	/** `true` when the call refused or failed. The model then sees an error result. */
	isError?: boolean;
}

/** One model-facing tool definition for `pi.registerTool`. */
export interface PiToolDefinition {
	/** Tool name. */
	name: string;
	/** Short label for the TUI. */
	label: string;
	/** Text that tells the model when and how to call the tool. */
	description: string;
	/** Rule bullets that Pi appends to the system prompt while the tool is active. */
	promptGuidelines: string[];
	/** JSON Schema of the arguments. Pi validates arguments against it before `execute`. */
	parameters: Record<string, unknown>;
	/** Run one call. `ctx` is the session context at call time. */
	execute(
		toolCallId: string,
		params: unknown,
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		ctx: PiContext,
	): Promise<PiToolResult>;
}

/** Events that the extension subscribes to, with their event and result types. */
export interface PiEventMap {
	/** User input arrives. `undefined` passes the input on unchanged. */
	input: { event: PiInputEvent; result: undefined };
	/** A session starts. Notification only. */
	session_start: { event: PiSessionStartEvent; result: undefined };
	/** A run starts. The handler can return one message to inject. */
	before_agent_start: {
		event: PiBeforeAgentStartEvent;
		result: { message: PiInjectedMessage } | undefined;
	};
	/** A run settled. Notification only. */
	agent_settled: { event: PiAgentSettledEvent; result: undefined };
	/** A tool call finished. `undefined` keeps the result unchanged. */
	tool_result: {
		event: PiToolResultEvent;
		result: PiToolResultChange | undefined;
	};
	/** The session runtime ends. */
	session_shutdown: { event: PiSessionShutdownEvent; result: undefined };
}

/** Handler of one event in {@link PiEventMap}. */
export type PiHandler<K extends keyof PiEventMap> = (
	event: PiEventMap[K]["event"],
	ctx: PiContext,
) => Promise<PiEventMap[K]["result"]>;

/** Members of the Pi `ExtensionAPI` that the extension uses. */
export interface PiExtensionApi {
	/** Subscribe one handler to one event. */
	on<K extends keyof PiEventMap>(event: K, handler: PiHandler<K>): void;
	/** Register one model-facing tool. */
	registerTool(tool: PiToolDefinition): void;
}
