CREATE TABLE `memory_semantic_budget` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`daily_recalls` integer NOT NULL,
	`monthly_recalls` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "memory_semantic_budget_singleton_check" CHECK("memory_semantic_budget"."singleton" = 1),
	CONSTRAINT "memory_semantic_budget_values_check" CHECK("memory_semantic_budget"."daily_recalls" >= 0 AND "memory_semantic_budget"."daily_recalls" <= "memory_semantic_budget"."monthly_recalls")
);
