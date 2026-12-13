CREATE TABLE `memory_aliases` (
	`remote_key` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`display` text NOT NULL,
	`state` text NOT NULL,
	`generation` integer NOT NULL,
	`approved_at` integer NOT NULL,
	`withdrawn_at` integer,
	CONSTRAINT "memory_aliases_state_check" CHECK("memory_aliases"."state" IN ('active', 'withdrawn'))
);
--> statement-breakpoint
CREATE INDEX `memory_aliases_project` ON `memory_aliases` (`project_id`);--> statement-breakpoint
CREATE TABLE `memory_archive` (
	`project_id` text NOT NULL,
	`memory_id` text NOT NULL,
	`path` text NOT NULL,
	`archived_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `memory_id`)
);
--> statement-breakpoint
CREATE TABLE `memory_conflicts` (
	`conflict_id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`path` text NOT NULL,
	`state` text NOT NULL,
	`client_id` text NOT NULL,
	`key` text NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	CONSTRAINT "memory_conflicts_state_check" CHECK("memory_conflicts"."state" IN ('open', 'resolved'))
);
--> statement-breakpoint
CREATE INDEX `memory_conflicts_project_state` ON `memory_conflicts` (`project_id`,`state`);--> statement-breakpoint
CREATE TABLE `memory_enrollments` (
	`consent_id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`owner_subject` text NOT NULL,
	`role` text NOT NULL,
	`project_id` text,
	`remote_key` text,
	`alias_generation` integer,
	`created_at` integer NOT NULL,
	CONSTRAINT "memory_enrollments_role_check" CHECK(("memory_enrollments"."role" = 'importer' AND "memory_enrollments"."project_id" IS NULL AND "memory_enrollments"."remote_key" IS NULL AND "memory_enrollments"."alias_generation" IS NULL) OR ("memory_enrollments"."role" IN ('recall', 'adapter') AND "memory_enrollments"."project_id" IS NOT NULL AND "memory_enrollments"."remote_key" IS NOT NULL AND "memory_enrollments"."alias_generation" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `memory_grants` (
	`grant_id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`consent_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer
);
--> statement-breakpoint
CREATE INDEX `memory_grants_consent` ON `memory_grants` (`consent_id`);--> statement-breakpoint
CREATE TABLE `memory_issues` (
	`issue_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`scope` text,
	`subject` text,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	CONSTRAINT "memory_issues_state_check" CHECK("memory_issues"."state" IN ('open', 'resolved'))
);
--> statement-breakpoint
CREATE INDEX `memory_issues_state_created` ON `memory_issues` (`state`,`created_at`);--> statement-breakpoint
CREATE TABLE `memory_ledger` (
	`scope` text NOT NULL,
	`memory_id` text NOT NULL,
	`path` text NOT NULL,
	`head_rev` integer,
	`state` text NOT NULL,
	`supersedes` text,
	`fingerprint` text NOT NULL,
	`ledger_rev` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`scope`, `memory_id`),
	CONSTRAINT "memory_ledger_state_check" CHECK("memory_ledger"."state" IN ('current', 'superseded', 'retired', 'withdrawn', 'suppressed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memory_ledger_path` ON `memory_ledger` (`path`);--> statement-breakpoint
CREATE UNIQUE INDEX `memory_ledger_current_fingerprint` ON `memory_ledger` (`scope`,`fingerprint`) WHERE "memory_ledger"."state" = 'current';--> statement-breakpoint
CREATE INDEX `memory_ledger_fingerprint` ON `memory_ledger` (`scope`,`fingerprint`);--> statement-breakpoint
CREATE TABLE `memory_projects` (
	`project_id` text PRIMARY KEY NOT NULL,
	`display_path` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "memory_projects_state_check" CHECK("memory_projects"."state" IN ('active', 'suspended'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memory_projects_display_path` ON `memory_projects` (`display_path`);--> statement-breakpoint
CREATE TABLE `memory_receipts` (
	`client_id` text NOT NULL,
	`key` text NOT NULL,
	`grant_id` text NOT NULL,
	`fingerprint` text NOT NULL,
	`status` integer NOT NULL,
	`body` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`client_id`, `key`)
);
--> statement-breakpoint
CREATE INDEX `memory_receipts_at` ON `memory_receipts` (`at`);--> statement-breakpoint
CREATE TABLE `memory_registry` (
	`scope` text NOT NULL,
	`memory_id` text NOT NULL,
	`path` text NOT NULL,
	`epoch` text NOT NULL,
	`rev` integer NOT NULL,
	`kind` text NOT NULL,
	`condition` text NOT NULL,
	`conclusion` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`scope`, `memory_id`)
);
--> statement-breakpoint
CREATE TABLE `memory_vector_state` (
	`vector_id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`memory_id` text NOT NULL,
	`epoch` text NOT NULL,
	`rev` integer NOT NULL,
	`model_generation` integer NOT NULL,
	`desired` text NOT NULL,
	`obligation_generation` integer NOT NULL,
	`inflight_ops` integer NOT NULL,
	`uncertain_ops` integer NOT NULL,
	`confirmed_state` text NOT NULL,
	`reconcile_state` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "memory_vector_state_desired_check" CHECK("memory_vector_state"."desired" IN ('present', 'absent')),
	CONSTRAINT "memory_vector_state_confirmed_check" CHECK("memory_vector_state"."confirmed_state" IN ('present', 'absent', 'unknown')),
	CONSTRAINT "memory_vector_state_reconcile_check" CHECK("memory_vector_state"."reconcile_state" IN ('open', 'settled'))
);
--> statement-breakpoint
CREATE INDEX `memory_vector_state_reconcile` ON `memory_vector_state` (`reconcile_state`);--> statement-breakpoint
CREATE INDEX `memory_vector_state_memory` ON `memory_vector_state` (`scope`,`memory_id`);