CREATE TABLE `memory_external_calls` (
	`call_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`vector_id` text,
	`instance_id` text NOT NULL,
	`state` text NOT NULL,
	`started_at` integer NOT NULL,
	CONSTRAINT "memory_external_calls_kind_check" CHECK("memory_external_calls"."kind" IN ('embed', 'query', 'upsert', 'delete', 'get')),
	CONSTRAINT "memory_external_calls_state_check" CHECK("memory_external_calls"."state" IN ('active', 'unconfirmed'))
);
--> statement-breakpoint
CREATE INDEX `memory_external_calls_state` ON `memory_external_calls` (`state`);--> statement-breakpoint
CREATE TABLE `memory_semantic_use` (
	`period` text PRIMARY KEY NOT NULL,
	`recalls` integer NOT NULL,
	`embeddings` integer NOT NULL,
	`queried_dimensions` integer NOT NULL,
	`stored_dimensions` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "memory_semantic_use_counts_check" CHECK("memory_semantic_use"."recalls" >= 0 AND "memory_semantic_use"."embeddings" >= 0 AND "memory_semantic_use"."queried_dimensions" >= 0 AND "memory_semantic_use"."stored_dimensions" >= 0)
);
--> statement-breakpoint
CREATE INDEX `memory_semantic_use_updated` ON `memory_semantic_use` (`updated_at`);