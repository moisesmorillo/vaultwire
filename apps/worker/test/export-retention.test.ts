import {
	EXPORT_ARCHIVE_RETENTION_MS,
	exportArchiveRemovedBefore,
	isExportArchiveRetained,
} from "@worker/application/export-retention";
import { describe, expect, it } from "vitest";

describe("export archive retention rule", () => {
	it("keeps an archive for 15 days after its export ended, and not at 15 days", () => {
		const now = 1_900_000_000_000;
		expect(EXPORT_ARCHIVE_RETENTION_MS).toBe(15 * 86_400_000);
		expect(exportArchiveRemovedBefore(now)).toBe(now - 15 * 86_400_000);
		expect(isExportArchiveRetained(now, now)).toBe(true);
		expect(isExportArchiveRetained(now - 15 * 86_400_000 + 1, now)).toBe(true);
		expect(isExportArchiveRetained(now - 15 * 86_400_000, now)).toBe(false);
		expect(isExportArchiveRetained(0, now)).toBe(false);
	});
});
