import type {
	PiContext,
	PiEventMap,
	PiExtensionApi,
	PiHandler,
	PiNotifyLevel,
	PiSessionEntry,
	PiToolDefinition,
} from "@memory-pi/pi-api";

/** Fake Pi API that records the handlers and tools that an extension registers. */
export interface FakePi extends PiExtensionApi {
	/** Handlers by event name, in registration order. */
	handlers: Map<string, PiHandler<keyof PiEventMap>[]>;
	/** Registered tools by name. */
	tools: Map<string, PiToolDefinition>;
	/** Run every handler of `event` and return the last result. */
	emit<K extends keyof PiEventMap>(
		event: K,
		payload: PiEventMap[K]["event"],
		ctx: PiContext,
	): Promise<PiEventMap[K]["result"]>;
}

/** Make one {@link FakePi}. */
export function fakePi(): FakePi {
	const handlers = new Map<string, PiHandler<keyof PiEventMap>[]>();
	const tools = new Map<string, PiToolDefinition>();
	return {
		handlers,
		tools,
		/** Append `handler` to the list of `event`. */
		on(event, handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler as unknown as PiHandler<keyof PiEventMap>);
			handlers.set(event, list);
		},
		/** Keep `tool` by name. A later tool of the same name replaces it. */
		registerTool(tool) {
			tools.set(tool.name, tool);
		},
		/** Await each handler of `event` in order and return the last result. */
		async emit(event, payload, ctx) {
			let result: unknown;
			for (const handler of handlers.get(event) ?? [])
				result = await (handler as (e: unknown, c: PiContext) => unknown)(
					payload,
					ctx,
				);
			return result as never;
		},
	};
}

/** Fake Pi context with its recorded notices. */
export interface FakeContext extends PiContext {
	/** Every `notify` call, in order. */
	notices: { message: string; level?: PiNotifyLevel }[];
}

/** Options of {@link fakeContext}. */
export interface FakeContextOptions {
	/** Working directory. Defaults to `/work/repo`. */
	cwd?: string;
	/** Whether the context has a UI. Defaults to `true`. */
	hasUI?: boolean;
	/** Session folder. Defaults to a path that does not exist. */
	sessionDir?: string;
	/** Current session file. Defaults to `undefined`. */
	sessionFile?: string;
	/** Entries of the current branch. Defaults to none. */
	branch?: PiSessionEntry[];
	/** Abort signal of the active run. */
	signal?: AbortSignal;
}

/** Make one {@link FakeContext} for `sessionId`. */
export function fakeContext(
	sessionId: string,
	options: FakeContextOptions = {},
): FakeContext {
	const notices: FakeContext["notices"] = [];
	return {
		cwd: options.cwd ?? "/work/repo",
		hasUI: options.hasUI ?? true,
		notices,
		signal: options.signal,
		ui: {
			/** Record one notice. */
			notify(message, level) {
				notices.push({ message, level });
			},
		},
		sessionManager: {
			getSessionId: () => sessionId,
			getSessionDir: () => options.sessionDir ?? "/nonexistent/sessions",
			getSessionFile: () => options.sessionFile,
			getBranch: () => options.branch ?? [],
		},
	};
}
