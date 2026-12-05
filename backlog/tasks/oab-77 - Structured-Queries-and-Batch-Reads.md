---
id: OAB-77
title: Structured Queries and Batch Reads
status: To Do
assignee: []
created_date: '2026-12-05T01:37:26Z'
updated_date: '2026-12-05T01:37:54Z'
labels: []
dependencies: []
documentation:
  - docs/spec.md
ordinal: 119000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Observed problem

A client listed 61 records and then read notes in parallel through individual MCP calls. The reads failed with `Code Mode execution timed out.` Text search with selective reads worked. The perceived wait exceeded five minutes. No per-layer timing exists, and the cause is unknown.

### Proposed contracts

- `query_notes` would select metadata and specified note properties without returning note bodies. Combine typed predicates with AND: `eq`, `ne`, `in`, `exists`, `gt`, `gte`, `lt`, and `lte`. Distinguish absent values, `null`, and `false`. Support field projection and stable sort with path as the tie-breaker. Use an opaque cursor. The proposed default is 20 results and the proposed maximum is 100.
- Keep the canonical note `url` distinct from `properties.url`. Return the vault epoch, each row’s ETag, the next cursor when present, and coverage information. Parse YAML with safe, bounded rules. Return per-note errors. Do not accept arbitrary SQL.
- `read_notes` would accept an ordered list of paths with optional ETags per item. Keep output in input order. Deduplicate equivalent reads without bypassing ETag checks. Use the same permissions and epoch contract as individual reads. Bound concurrency and per-item and total bytes. Return typed partial errors and explicit truncation. The proposed maximum is 25 paths.
- Consider projection on `list_notes` only if it serves a measured need. Leave native Obsidian Bases and existing clients unchanged. No formula engine.

### Measurement and design questions

- Compare current read and search paths with a structured index keyed by vault, path, and ETag. The storage design is open. Evaluate incremental backfill and reconciliation after mutation, rename, delete, and epoch changes. If consistency is eventual, define coverage, report lag, and handle stale cursors explicitly.
- Which operator and property type rules, cursor invalidation rules, and coverage fields make the proposed contract clear? Which page, batch, concurrency, and byte limits work under the measured load? Does `list_notes` need projection?
- Use content-free correlation to separate authorization, indexing, storage, parsing, and serialization time from client and MCP timing. Report p50, p95, and p99, bytes, call counts, errors, indexing lag, and backpressure.
- Use synthetic fixtures of 61, 500, and 5,000 records. Include malformed YAML, missing fields, large files, and concurrent updates. Use 30 cold/warm runs and report the sample count by condition. Compare list plus sequential reads, list plus bounded parallel reads, text search plus selective reads, structured queries, and batch reads.
- No personal vault reads, deployed tests, deployment, or note deletion. Use local synthetic fixtures for all cases, including delete reconciliation.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Filter synthetic active, unprocessed records by typed properties. Sort and project without note bodies. Test absent, null, and false values, malformed YAML, per-note errors, coverage, and distinct URL fields.
- [ ] #2 Test authorization, vault isolation, epoch and ETag checks, stable cursor pagination, and behavior after concurrent updates, renames, and deletions. Existing clients and native Bases keep their current behavior.
- [ ] #3 Test a batch of 25 ordinary notes without a timeout against the agreed budget. Verify order, deduplication, optional per-item ETags, concurrency and byte limits, and typed partial results for failures or truncation.
- [ ] #4 Publish baseline comparisons and per-layer timings. Test the tentative target with all 61 records in one query call. Check p95 at most 1 s warm and at most 3 s cold. Check at least 80% fewer response bytes than list plus individual reads.
- [ ] #5 Document synthetic usage examples, migration and rollback, measured results, and any differences from the tentative limits. Describe coverage, backfill, reconciliation, and stale cursor behavior for the chosen design.
<!-- AC:END -->
