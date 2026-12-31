import { parseForms } from "@worker/test-fixtures/html-forms";
import { renderConsentPage } from "@worker/transport/pages/consent";
import { describe, expect, it } from "vitest";

/** A vault consent page with synthetic values. */
const PAGE = renderConsentPage({
	locale: "en",
	theme: null,
	clientName: "Synthetic client",
	clientId: "client-0001",
	host: "service.test",
	redirectUri: "https://client.test/callback",
	requestedOn: null,
	scopes: ["vault:read", "vault:write", "vault:delete"],
	handle: "consent-handle",
});

/** Replace the one occurrence of `from` in the page. Throws when the page does not have it once. */
function mutate(from: string, to: string): string {
	if (PAGE.split(from).length !== 2)
		throw new Error(`Expected one occurrence of ${from}`);
	return PAGE.replace(from, to);
}

describe("form reader of the page tests", () => {
	it("reads the page as it is", () => {
		expect(parseForms(PAGE)).toHaveLength(1);
	});

	it.each([
		[
			"inert on the actions",
			'<div class="vw-actions">',
			'<div class="vw-actions" inert>',
		],
		[
			"inert on an ancestor of the form",
			'<body class="vw-stage">',
			'<body class="vw-stage" inert="">',
		],
		[
			"a disabled field group",
			'<ul class="vw-scopes">',
			'<fieldset disabled><ul class="vw-scopes">',
		],
		[
			"a form encoding",
			'<form method="post"',
			'<form enctype="text/plain" method="post"',
		],
		[
			"a form target",
			'<form method="post"',
			'<form target="_blank" method="post"',
		],
		[
			"a submitter action",
			'name="decision" value="approve"',
			'name="decision" value="approve" formaction="https://evil.test/"',
		],
		[
			"a submitter method",
			'name="decision" value="deny"',
			'name="decision" value="deny" formmethod="get"',
		],
		[
			"a submitter encoding",
			'name="decision" value="deny"',
			'name="decision" value="deny" formenctype="text/plain"',
		],
		[
			"a control of another form",
			"<h1>",
			'<input name="scope" value="vault:delete" form="x"><h1>',
		],
		[
			"a form owner on the form controls",
			'name="decision" value="deny"',
			'name="decision" value="deny" form="other"',
		],
		[
			"a second approve path outside the form",
			"<h1>",
			'<button form="f" name="decision" value="approve">x</button><h1>',
		],
	])("rejects %s", (_label, from, to) => {
		expect(() => parseForms(mutate(from, to))).toThrow();
	});
});
