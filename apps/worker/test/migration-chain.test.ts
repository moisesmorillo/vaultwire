import {
	mergeRelationalMigrations,
	relationalSchemaDefinitions,
} from "@worker/infrastructure/sqlite/migration-chain";
import { describe, expect, it } from "vitest";

describe("versioned relational migration chain", () => {
	it("merges sequential migration statements and rejects a missing version", () => {
		const migrations = [
			{
				name: "0000_initial.sql",
				sql: "CREATE TABLE `meta` (`key` text);",
			},
			{
				name: "0001_exports.sql",
				sql: "CREATE TABLE `packed_exports` (`id` text);",
			},
		];
		expect(mergeRelationalMigrations(migrations)).toEqual([
			"CREATE TABLE `meta` (`key` text);",
			"CREATE TABLE `packed_exports` (`id` text);",
		]);
		expect(relationalSchemaDefinitions(migrations)).toEqual(
			new Map([
				["meta", "CREATE TABLE `meta` (`key` text)"],
				["packed_exports", "CREATE TABLE `packed_exports` (`id` text)"],
			]),
		);
		const first = migrations[0];
		const second = migrations[1];
		if (!first || !second) throw new Error("Migration fixture is incomplete");
		expect(() =>
			mergeRelationalMigrations([
				first,
				{ ...second, name: "0002_exports.sql" },
			]),
		).toThrow("Expected sequential relational migration files");
	});

	it("folds an added column into its table definition before table constraints", () => {
		const migrations = [
			{
				name: "0000_initial.sql",
				sql: 'CREATE TABLE `ledger` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`state` text NOT NULL,\n\tCONSTRAINT "ledger_state_check" CHECK("ledger"."state" IN (\'a\', \'b\'))\n);--> statement-breakpoint\nCREATE TABLE `plain` (\n\t`id` text\n);',
			},
			{
				name: "0001_route.sql",
				sql: "ALTER TABLE `ledger` ADD `route` text;--> statement-breakpoint\nALTER TABLE `plain` ADD `kind` text;",
			},
		];
		expect(mergeRelationalMigrations(migrations)).toHaveLength(4);
		expect(relationalSchemaDefinitions(migrations)).toEqual(
			new Map([
				[
					"ledger",
					'CREATE TABLE `ledger` ( `id` text PRIMARY KEY NOT NULL, `state` text NOT NULL, `route` text, CONSTRAINT "ledger_state_check" CHECK("ledger"."state" IN (\'a\', \'b\')) )',
				],
				["plain", "CREATE TABLE `plain` ( `id` text, `kind` text )"],
			]),
		);
	});

	it("rejects an added column for an unknown table and other statements", () => {
		expect(() =>
			relationalSchemaDefinitions([
				{
					name: "0000_initial.sql",
					sql: "ALTER TABLE `missing` ADD `x` text;",
				},
			]),
		).toThrow("Unknown relational table: missing");
		expect(() =>
			relationalSchemaDefinitions([
				{ name: "0000_initial.sql", sql: "DROP TABLE `meta`;" },
			]),
		).toThrow("Invalid relational migration statement");
	});
});
