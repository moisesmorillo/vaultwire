import { clientKindLabel } from "@worker/transport/owner";
import { describe, expect, it } from "vitest";

describe("clientKindLabel", () => {
	it.each(["device", "agent", "app"] as const)(
		"shows the stored kind %s as itself",
		(kind) => {
			expect(clientKindLabel(kind)).toBe(kind);
		},
	);

	it("shows Unknown for a null or missing kind", () => {
		expect(clientKindLabel(null)).toBe("Unknown");
		expect(clientKindLabel(undefined)).toBe("Unknown");
	});

	it("escapes HTML in a value that bypassed the kind schema", () => {
		expect(
			clientKindLabel(`<img src=x onerror="a('b')">&` as unknown as "app"),
		).toBe("&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
	});
});
