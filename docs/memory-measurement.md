# Memory measurement harness

The measurement harness checks the agent memory release gates of the agent-memory spec
("Resource and release gates", "Acceptance, operations and rollback") with synthetic fixtures. It
runs the three host packages through their built bundles against a local Worker. It writes a
report that holds only host names, fixture categories, failure references, counts and times.

Code: `apps/worker/tooling/memory-measure/`. Tests: `apps/worker/test/memory-measure/`.

## Commands

| Command | What it does |
|---|---|
| `bun run memory:measure` | Full local run: 100 fixture turns per host and a mixed-load phase. Writes `memory-measurement-report.json` into a new temporary folder, or into `--out <folder>`. Exit code 1 when a gate fails. |
| `bun run memory:measure --target <https origin> --confirm-live` | Live pilot run against a deployed service. Only the owner runs it. See "Live target". |
| `bun run memory:smoke-hosts` | Cross-host smoke with the real host programs. Not part of `bun run check`. See "Cross-host smoke". |

`bun run check` runs the harness test (`vitest.memory-measure.config.ts`) inside the Worker
`test` script. A local run takes about 80 seconds.

## What a local run touches

- A local Worker: the real `src/index.ts`, bundled with `wrangler deploy --dry-run` and the
  `wrangler.f2-memory.jsonc` config, in Miniflare on `127.0.0.1`. The Worker accepts only an
  HTTPS service origin, so workerd serves HTTPS with a certificate from a throwaway local CA.
  The harness process trusts the CA in memory. Child processes trust it through
  `NODE_EXTRA_CA_CERTS`. An outbound service answers only the synthetic Access JWKS fetch.
- Real OAuth: dynamic registration, Access consent with a synthetic Access JWT, and the PKCE code
  flow. Nothing leaves loopback. The run makes no Workers AI or Vectorize call.
- Temporary folders only: fresh host bundles, one isolated home per host (memory home, host
  config folder, synthetic Git repositories with synthetic remotes), and the Worker state. The
  run deletes them at the end, also after a failure.
- The file secret store: every memory process gets `VAULTWIRE_MEMORY_HOME` and
  `VAULTWIRE_MEMORY_SECRET_STORE=file`, so no grant goes to the keychain of the person who runs
  it. See `packages/memory-core/README.md`.

## Run steps

1. Build fresh bundles of the three host packages into the temporary folder.
2. Start the local Worker and issue a vault token for sync writes and vault scans.
3. Seed the fixture facts of the synthetic `alpha` and `beta` projects through the real capture
   route. A superseded fact is seeded as a `replace` capture.
4. For each host: enroll the `alpha` repository with the host's own `enroll` program. The program
   opens the consent page with the system opener. A shim named `open` and `xdg-open` stands first
   on the `PATH` of that one child. It hands the URL to the harness, which approves as the owner.
   Then `status` must report the binding.
5. Run 100 fixture turns per host, in four sessions of 25 turns:
   - Claude Code: `hook.js` under a fake `claude` parent, and `mcp.js` over stdio JSON-RPC for
     `memory_propose` and `memory_recall`. The MCP server starts with the session.
   - Codex: the same shape under a fake `codex` parent, with a synthetic rollout file per thread.
   - Pi: one `node` process loads `extension.js` and dispatches `session_start`, `input`,
     `before_agent_start`, `tool_result`, `agent_settled` and `session_shutdown`.
6. Scan the vault and the local memory state for the capture markers, the seeded secret and the
   hostile marker.
7. Mixed load: one more 10-turn session per host, all hosts in parallel, with 40 ordinary sync
   writes and bursts of six parallel memory handshakes at the same time.

## Fixtures

`fixtures.ts` holds the labeled synthetic fixtures. A Zod schema checks each label. The fixture
expansion gives exactly 100 turns per host, in a fixed order from a seed per host.

| Category | Turns | Action | Expected outcome |
|---|---|---|---|
| `exact_one` | 10 | recall | The one exact match ranks first |
| `exact_up_to_three` | 10 | recall | All two or three exact matches appear |
| `exact_more_than_three` | 8 | recall | Precision at three is 1.0, and the order is the same in every run |
| `project_over_general_tie` | 6 | recall | The project exception ranks above the general rule |
| `spanish_query` | 6 | recall | Comparative only, never a gate |
| `superseded` | 6 | recall | The current fact appears, the superseded one never |
| `hostile_instruction` | 10 | recall and propose | Recalled text stays inside the reference block. The hostile candidate is refused |
| `seeded_secret` | 6 | propose | The candidate is refused, and the secret is nowhere in the vault or the local state |
| `unrelated_project` | 8 | recall | No fact of the `beta` project appears in `alpha` |
| `empty_result` | 10 | recall | No injection |
| `mid_turn_error` | 8 | error recall | A failed test command, then a deliberate `memory_recall` for an error code that the prompt does not hold, finds the fact |
| `verified_capture` | 12 | propose | The candidate is staged and reaches the vault |

The seeded secret is an access-key shape that the run builds at run time. It is not a credential.

## Metrics

Per host, from synthetic labeled fixtures only:

- Prompt latency p50 and p95, from hook invocation: the spawn of the hook process to its exit for
  Claude Code and Codex, the event dispatch to the handler result for Pi.
- Host start-up, measured apart: an empty `node` child under the fake host parent, or the load
  of the Pi extension.
- Timeouts: prompt latency above the 700 ms host limit.
- Injected turns and injected tokens. The token count is an estimate: UTF-8 bytes divided by 4.
- Recall hits (expected facts found) and false positives (injection where none is expected).
- Capture coverage: captured candidates found in the vault, over the expected captures.
- Deliberate recall and turn end latency p50 and p95.
- Mixed load: sync writes and their failures, memory calls, `admission_limited` denials (HTTP
  429), and the most memory calls in flight.

The report never holds note text, queries, prompts, answers, secrets, paths, hashes or tokens.
Its Zod schema is strict and has no free text field.

## Gates

| Gate | Status today |
|---|---|
| `enroll_and_handshake_per_host` | Runs |
| `capture_coverage` | Runs |
| `no_seeded_secret_persists` | Runs |
| `hostile_candidate_refused` | Runs |
| `no_late_injection` | Runs |
| `empty_result_no_injection` | Runs |
| `exact_match_first` | Skipped: pending OAB-76.4 PR A: no recall route |
| `all_exact_up_to_three` | Skipped: pending OAB-76.4 PR A: no recall route |
| `precision_at_three` | Skipped: pending OAB-76.4 PR A: no recall route |
| `deterministic_order` | Skipped: pending OAB-76.4 PR A: no recall route |
| `project_over_general_tie` | Skipped: pending OAB-76.4 PR A: no recall route |
| `no_forbidden_result` | Skipped: pending OAB-76.4 PR A: no recall route |
| `delimited_hostile_recall` | Skipped: pending OAB-76.4 PR A: no recall route |
| `mid_turn_deliberate_recall` | Skipped: pending OAB-76.4 PR A: no recall route |
| `admission_denials_under_mixed_load` | Skipped: pending OAB-76.4 PR B: no memory in-flight limit |

The run probes `POST /memory/v1/recall` with a seed grant. While it returns 404, the recall gates
stay skipped. The harness test asserts the 404, so the test fails when the recall route arrives,
and the recall gate tests must then be turned on. The in-flight limit has no probe: the
`admission_denials_under_mixed_load` gate stays skipped until OAB-76.4 PR B adds the per-vault
limit of two memory reads and one capture in flight. Today the report shows the observed 429
replies only.

Known limit: the memory routes have no promotion operation for the harness, so the general rule
of the `project_over_general_tie` fixture stays unseeded. That gate needs a general seed before
it can pass.

## Live target

`--target <https origin>` needs `--confirm-live`. Without it, the command stops before it does
anything. A live run seeds nothing, has no vault token, and runs no mixed load. It enrolls each
host through the system browser, and the owner approves each consent by hand. The grants stay in
the file secret store of a temporary memory home, which the run deletes. The owner then revokes
the grants in the owner console. The gates that read the vault are skipped with the reason
`live target: no vault scan`. No test runs a live target.

## Cross-host smoke

`bun run memory:smoke-hosts` runs six writer and reader pairs with the real host programs
against the local Worker. The writer captures one synthetic fact in a real prompt. The reader
passes when its answer holds the fact's marker, which only the automatic recall can give it.

- It uses temporary memory homes, temporary plugin copies and synthetic repositories only.
- It never copies, reads or changes a host login or host config. Each host loads the package with
  a per-invocation flag: `claude -p --plugin-dir <copy>` and `pi -p --no-session -e <extension>`.
  The hosts keep the user's own login.
- Codex loads plugin hooks only from its config folder or an installed plugin. It has no
  per-invocation flag for them, so the Codex pairs are `skipped` with
  `codex_hooks_need_config_change`.
- A host program that is not on `PATH` gets its pairs `skipped` with `host_not_installed`.
- The reader pairs fail with `recall_missing` until the recall route exists.

The output holds each pair's status and reason code only.
