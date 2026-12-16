CREATE TABLE `memory_local_vectors` (
	`scope` text NOT NULL,
	`memory_id` text NOT NULL,
	`vector_id` text NOT NULL,
	`epoch` text NOT NULL,
	`rev` integer NOT NULL,
	`model_generation` integer NOT NULL,
	`vector` blob NOT NULL,
	PRIMARY KEY(`scope`, `memory_id`),
	CONSTRAINT "memory_local_vectors_size_check" CHECK(length(vector) = 4096)
);
