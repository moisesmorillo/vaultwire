/**
 * Rules that refuse a proposal which no later session needs (agent-memory spec, "Candidate
 * channel and schema"). A model often proposes the limits of one request, such as "do not change
 * files", or the report of one run. Such a text comes back later as verified project memory and
 * can stop a session that must change the file.
 *
 * The rules read only the text of the proposal and the recalled memories, with closed lists in
 * English and Spanish, and no model. They are a second barrier after the tool texts, so they
 * prefer a missed case to a lost decision.
 * @packageDocumentation
 */
import {
	isCommonFailureName,
	isFailureClass,
	isFailureCode,
} from "@memory-core/failure-names";
import { holdsTerm } from "@memory-core/failure-signature";
import type { RecalledSnippet } from "@memory-core/session";
import { type MemoryCandidate, memoryQueryTerms } from "@vaultwire/protocol";

/** Join alternative patterns that match whole words of a {@link fold | folded} text. */
function anyOf(...patterns: string[]): RegExp {
	return new RegExp(`(?<![a-z0-9])(?:${patterns.join("|")})(?![a-z0-9])`);
}

/** Lower-case `text` without accents and with single spaces. */
function fold(text: string): string {
	return text
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/\s+/g, " ");
}

/** "Change no file" as a limit of the work, in English and Spanish. */
const NO_FILE_CHANGE = [
	"(?:without|no)[ -](?:any )?file[ -](?:changes?|edits?)",
	"without (?:changing|editing|modifying) (?:any |the |project |repository )*files?",
	"(?:do not|don't) (?:change|edit|modify) any files?",
	"not to (?:change|edit|modify) (?:any |the )*files?",
	"sin (?:cambiar|editar|modificar) (?:los |ningun )?archivos?",
];

/** The user as the source of a request. The past tense is on purpose: "asks" starts a rule. */
const USER_ASKED =
	"(?:the (?:user|owner) (?:[a-z]+ )?(?:asked|requested|wanted)|(?:el|la) (?:usuario|usuaria) (?:[a-z]+ )?(?:pidio|solicito))";

/** Words that name the work of an agent, and seldom a thing of the project. */
const AGENT_WORK =
	"(?:diagnos(?:e|es|is|ing|tic|tico|ticar)|troubleshoot(?:ing)?)";

/**
 * Words that limit a text to one run or one request. Alone they are normal words of a project:
 * "the trace ID of the current request goes in every log line".
 */
const SCOPE = anyOf(
	"(?:this|the current) (?:[a-z-]+ )?(?:run|session|task|request|execution|turn)",
	"read-only",
	"(?:esta|la) (?:ejecucion|sesion|peticion|solicitud|tarea)",
	"este turno|solo lectura",
	...NO_FILE_CHANGE,
);

/** {@link AGENT_WORK} as whole words. */
const WORK = anyOf(AGENT_WORK);

/** The user asked, in one sentence, for work that only an agent does. */
const ASKED_FOR_WORK = anyOf(
	`${USER_ASKED}\\b[^.]*\\b(?:${[
		AGENT_WORK,
		"(?:run|execute) (?:the|a|this) (?:command|script)",
		"(?:ejecutar|correr) (?:el|un|este) (?:comando|script)",
		...NO_FILE_CHANGE,
	].join("|")})`,
);

/**
 * An observation that reports a request for work of the agent. It starts with the user or it is an
 * order to change no file, because the model also quotes rules: "after the user requested a
 * refund, create a credit note".
 */
const REQUEST = new RegExp(
	`^\\W*(?:the (?:user|owner)|(?:el|la) (?:usuario|usuaria))\\b.*\\b(?:asked|requested|wanted|pidio|solicito)\\b.*\\b(?:${[
		AGENT_WORK,
		"why|how|explain(?:ing)?|explicar|por que|como",
		...NO_FILE_CHANGE,
	].join(
		"|",
	)})\\b|\\b(?:do not|don't) (?:change|edit|modify) any files?\\b|\\bno (?:cambies|edites|modifiques) (?:los |ningun )?archivos?\\b`,
);

/** Words of a rule or a decision that stays. A request that holds one can state a rule. */
const STANDING = anyOf(
	"always|never|every|all|from now on|decided|decision|rule|must|convention|agreed",
	"siempre|nunca|cada|todos|todas|de ahora en adelante|a partir de ahora|desde ahora",
	"decidio|decidimos|decidieron|decision|regla|acordo|acordamos|acordaron|quedamos",
);

/**
 * A new value that the user stated, such as "the limit is now 3600". It needs a digit, because "the
 * script is now broken" only reports the failure.
 */
const NEW_VALUE = anyOf(
	"(?:is|are) now [^ ]*[0-9][^ ]*",
	"ahora (?:es|son) (?:de )?[^ ]*[0-9][^ ]*",
);

/** An explicit request to keep a fact. "Save the file" and "out of memory" are not one. */
const REMEMBER = anyOf(
	"remember|memorize|(?:save|store|keep|put) .*\\b(?:in|to) (?:the |project )*memory",
	"recuerd[ae]|recordar|memoriz(?:a|ar|e)|guard(?:a|ar|e) .*\\ben (?:la )?memoria",
);

/**
 * Whether a user statement of the evidence asks to remember something. The user decided that the
 * fact is worth a memory, so no rule of this file can refuse it.
 */
export function asksToRemember(evidence: MemoryCandidate["evidence"]): boolean {
	return evidence.some(
		(item) =>
			item.type === "user_statement" && REMEMBER.test(fold(item.observation)),
	);
}

/**
 * Whether `text` speaks about the request or the run of its author, and not about the project. It
 * needs a word about the work of an agent next to each word such as "session" or "request". A lost
 * decision is worse than one useless record, so an unclear text gives `false`.
 */
export function aboutOneRequest(text: string): boolean {
	const folded = fold(text);
	return (
		ASKED_FOR_WORK.test(folded) || (SCOPE.test(folded) && WORK.test(folded))
	);
}

/** Whether a user statement of the evidence holds a word of a rule or a decision that stays. */
export function statesRule(evidence: MemoryCandidate["evidence"]): boolean {
	return evidence.some(
		(item) =>
			item.type === "user_statement" && STANDING.test(fold(item.observation)),
	);
}

/**
 * Whether the evidence only says that the user asked for some work. Each item is then a user
 * statement that reports a request and holds no word of a rule or a decision, and no new value.
 */
export function onlyAsksForWork(
	evidence: MemoryCandidate["evidence"],
): boolean {
	return evidence.every((item) => {
		if (item.type !== "user_statement") return false;
		const observation = fold(item.observation);
		return (
			REQUEST.test(observation) &&
			!STANDING.test(observation) &&
			!NEW_VALUE.test(observation)
		);
	});
}

/**
 * Whether `term` names one thing of the project: an exception class, an error code that few
 * failures share, or a name with an underscore, such as an environment variable. A path names only
 * a place, so two facts about one file stay apart.
 */
function isSpecificName(term: string): boolean {
	return (
		(isFailureClass(term) || isFailureCode(term) || /^\w+_\w+$/.test(term)) &&
		!isCommonFailureName(term)
	);
}

/**
 * ID of the first recalled memory that shares a specific name with `text`, or `undefined`. An
 * assignment such as `LABEL_TRAY=north-2` counts as its name.
 */
export function recalledNameIn(
	text: string,
	recalled: readonly Pick<
		RecalledSnippet,
		"memory_id" | "condition" | "conclusion"
	>[],
): string | undefined {
	return recalled.find(({ condition, conclusion }) =>
		memoryQueryTerms(`${condition} ${conclusion}`.replaceAll("=", " ")).some(
			(term) => isSpecificName(term.text) && holdsTerm(text, term.text),
		),
	)?.memory_id;
}
