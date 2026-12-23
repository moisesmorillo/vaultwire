CREATE TABLE `memory_import_items` (
	`item_id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`grant_id` text NOT NULL,
	`client_id` text NOT NULL,
	`fingerprint` text NOT NULL,
	`kind` text NOT NULL,
	`condition` text NOT NULL,
	`learning` text NOT NULL,
	`origin` text NOT NULL,
	`scope_hint` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT "memory_import_items_kind_check" CHECK("memory_import_items"."kind" IN ('decision', 'convention', 'incident', 'procedure')),
	CONSTRAINT "memory_import_items_hint_check" CHECK("memory_import_items"."scope_hint" IN ('project', 'general'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memory_import_items_project_fingerprint` ON `memory_import_items` (`project_id`,`fingerprint`);--> statement-breakpoint
CREATE INDEX `memory_import_items_grant_created` ON `memory_import_items` (`grant_id`,`created_at`);