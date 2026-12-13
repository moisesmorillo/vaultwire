CREATE TABLE `transfer_grants` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`client_id` text NOT NULL,
	`grant_id` text NOT NULL,
	`scopes` text NOT NULL,
	`path` text NOT NULL,
	`epoch` text NOT NULL,
	`hash` text NOT NULL,
	`size` integer NOT NULL,
	`etag` text,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	CONSTRAINT "transfer_grants_kind_check" CHECK("transfer_grants"."kind" IN ('upload', 'download')),
	CONSTRAINT "transfer_grants_state_check" CHECK("transfer_grants"."state" IN ('open', 'used')),
	CONSTRAINT "transfer_grants_size_check" CHECK("transfer_grants"."size" >= 0 AND ("transfer_grants"."kind" = 'download' OR "transfer_grants"."size" > 0))
);
--> statement-breakpoint
CREATE INDEX `transfer_grants_client_expiry` ON `transfer_grants` (`client_id`,`expires_at`);--> statement-breakpoint
CREATE INDEX `transfer_grants_expiry` ON `transfer_grants` (`expires_at`);