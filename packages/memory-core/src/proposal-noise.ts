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
	"sin (?:cambiar|editar|modificar) (?:los |ningun )?archivos?",
];

/**
 * Phrases that tie a text to the request or the run in which the model wrote it. The past tense is
 * on purpose: "when the user asks for a release" is a rule for later.
 */
const ONE_REQUEST = anyOf(
	"the (?:user|owner) (?:[a-z]+ )?(?:asked|requested|wanted)",
	"(?:in|during|for|of|outside|from) (?:this|the current) (?:[a-z-]+ )?(?:run|session|task|request|execution|turn|diagnosis|diagnostic)",
	"this session",
	"read-only (?:request|mode|diagnosis|troubleshooting)",
	"(?:el|la) (?:usuario|usuaria) (?:[a-z]+ )?(?:pidio|solicito)",
	"esta (?:ejecucion|sesion|peticion|solicitud)",
	"(?:en|durante|para) (?:esta tarea|este turno|este diagnostico)",
	"modo de solo lectura",
	...NO_FILE_CHANGE,
);

/**
 * An observation that reports a request, and not a statement. It names the user, because a rule can
 * hold the same verbs: "when a refund is requested, the API answers 202".
 */
const REQUEST = anyOf(
	"the (?:user|owner)\\b.*\\b(?:asked|requested|wanted)",
	"(?:el|la) (?:usuario|usuaria)\\b.*\\b(?:pidio|solicito)",
	"no (?:cambies|edites|modifiques) (?:los |ningun )?archivos?",
	...NO_FILE_CHANGE,
);

/** Words of a rule or a decision that stays. A request that holds one can state a rule. */
const STANDING = anyOf(
	"always|never|every|all|from now on|decided|decision|rule|must|convention|agreed",
	"siempre|nunca|cada|todos|todas|de ahora en adelante|a partir de ahora|desde ahora",
	"decidio|decidimos|decidieron|decision|regla|acordo|acordamos|acordaron|quedamos",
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

/** Whether `text` speaks about the request or the run of its author, and not about the project. */
export function aboutOneRequest(text: string): boolean {
	return ONE_REQUEST.test(fold(text));
}

/**
 * Whether the evidence only says that the user asked for some work. Each item is then a user
 * statement that reports a request and holds no word of a rule or a decision.
 */
export function onlyAsksForWork(
	evidence: MemoryCandidate["evidence"],
): boolean {
	return evidence.every((item) => {
		if (item.type !== "user_statement") return false;
		const observation = fold(item.observation);
		return REQUEST.test(observation) && !STANDING.test(observation);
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
