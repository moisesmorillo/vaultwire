CREATE TABLE `memory_deletion_receipts` (
	`receipt_id` text PRIMARY KEY NOT NULL,
	`preview_hash` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `memory_grant_controls` (
	`grant_id` text PRIMARY KEY NOT NULL,
	`capture_enabled` integer NOT NULL,
	`recall_enabled` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "memory_grant_controls_flags_check" CHECK("memory_grant_controls"."capture_enabled" IN (0, 1) AND "memory_grant_controls"."recall_enabled" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `memory_owner_grants` (
	`client_id` text PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memory_owner_grants_grant` ON `memory_owner_grants` (`grant_id`);--> statement-breakpoint
CREATE TABLE `memory_owner_state` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`owner_revision` integer NOT NULL,
	`daily_recalls` integer NOT NULL,
	`monthly_recalls` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "memory_owner_state_singleton_check" CHECK("memory_owner_state"."singleton" = 1),
	CONSTRAINT "memory_owner_state_budget_check" CHECK("memory_owner_state"."daily_recalls" >= 0 AND "memory_owner_state"."daily_recalls" <= "memory_owner_state"."monthly_recalls")
);
