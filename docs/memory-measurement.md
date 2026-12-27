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
| `bun run memory:measure --network delayed` | The waits that a user feels, on a synthetic slow network: 100 prompts per host, and one session with an idle gap of 10 minutes. Prints three tables. See "Delayed network". Exit code 1 when a gate fails. |
| `bun run memory:measure --index late` | Time from a capture to its first semantic match, with an index that serves late. Prints one table. See "Late index". Exit code 1 when a capture has no match in 10 seconds. |
| `bun run memory:measure --target <https origin> --confirm-live` | Live run against a deployed service. Only the owner runs it. See "Live target". |
| `bun run memory:smoke-hosts` | Cross-host smoke with the real host programs. Not part of `bun run check`. See "Cross-host smoke". |

`bun run check` runs the harness tests (`vitest.memory-measure.config.ts`) inside the Worker
`test` script. Measured on an Apple silicon laptop, they add about 150 to 160 seconds to the
Worker test step: about 135 seconds for the 100-turn harness run and about 12 seconds for the
late-injection control. The delayed-network test adds about 100 seconds more, and the late-index test about 25 seconds. Most of the harness time is the recall pace, not CPU work. The time on
a hosted CI runner is not measured yet. Expect it to be longer.

## What a local run touches

- A local Worker: the real `src/index.ts`, bundled with `wrangler deploy --dry-run` (with
  `WRANGLER_SEND_METRICS=false`) and the `wrangler.f2-memory.jsonc` config, in Miniflare on
  `127.0.0.1`. Miniflare gets an explicit module list (`apps/worker/tooling/miniflare-modules.ts`),
  because Miniflare 5 cannot convert the Wrangler module rules. The Worker accepts only an HTTPS
  service origin, so workerd serves HTTPS with a certificate from a throwaway local CA. The
  harness process trusts the CA in memory. Child processes trust it through
  `NODE_EXTRA_CA_CERTS`. An outbound service answers only the synthetic Access JWKS fetch.
- Real OAuth: dynamic registration, Access consent with a synthetic Access JWT, and the PKCE code
  flow. Nothing leaves loopback.
- Local fakes of the Workers AI and Vectorize bindings of the Vault, from a third Worker in the
  same workerd process. The fake embedding holds each call for 300 ms and returns zero vectors.
  The fake index finds no match and stores nothing. The run makes no Workers AI or Vectorize
  call. The harness sets the semantic budget to zero after the Worker starts, so recall stays
  literal-only until the mixed-load phase.
- Temporary folders only: fresh host bundles, one isolated home per host (memory home, host
  config folder, synthetic Git repositories with synthetic remotes), and the Worker state. The
  run deletes them at the end, also after a failure. A failed Worker start-up disposes workerd.
- The file secret store: every memory process gets `VAULTWIRE_MEMORY_HOME` and
  `VAULTWIRE_MEMORY_SECRET_STORE=file`, so no grant goes to the keychain of the person who runs
  it. See `packages/memory-core/README.md`.

## Run steps

1. Build fresh bundles of the three host packages into the temporary folder.
2. Start the local Worker and issue a vault token for sync writes and vault scans.
3. Seed the fixture facts of the synthetic `alpha` and `beta` projects through the real capture
   route. A superseded fact is seeded as a `replace` capture. One recall probe checks that the
   Worker serves `POST /memory/v1/recall`.
4. For each host: enroll the `alpha` repository with the host's own `enroll` program. The program
   opens the consent page with the system opener. A shim named `open` and `xdg-open` stands first
   on the `PATH` of that one child. It hands the URL to the harness, which approves as the owner.
   Then `status` must report the binding.
5. Run 100 fixture turns per host, in four sessions of 25 turns. The three hosts run at the same
   time, because each host has its own grant:
   - Claude Code: `hook.js` under a fake `claude` parent for the command hooks, and `mcp.js` over
     stdio JSON-RPC for the host events, `memory_propose` and `memory_recall`. The MCP server starts
     with the session. The harness reads `hooks/hooks.json` of the package and fills its templates
     with the rules of the host.
   - Codex: the same shape under a fake `codex` parent, with a synthetic rollout file per thread.
   - Pi: one `node` process loads `extension.js` and dispatches `session_start`, `input`,
     `before_agent_start`, `tool_result`, `agent_settled` and `session_shutdown`.
   - Recall pace: the Worker admits at most 60 recalls of one grant in 60 seconds. Each driver
     starts a recall step (a prompt or a `memory_recall` call) at most once per 1050 ms. The wait
     is outside every measured time.
   - When one host fails, the harness stops the driver children of the other hosts.
6. Wait until the background send of each host ends, at most 35 seconds. Then scan the vault once with the vault token, and scan the local files of each host. A vault
   file read that fails stops the run.
7. Mixed load: the harness issues an owner console token and raises the semantic budget. From then
   on each recall waits for the fake embedding and keeps its in-flight read slot for about
   300 ms. Then one more 10-turn session per host runs, all hosts in parallel, with 40 ordinary
   sync writes and four rounds of direct recalls at the same time. Each round sends eight holder
   recalls with the seed grant, which take every read slot of the vault. 100 ms later it sends
   two recalls with each host grant. When one leg fails, the harness stops the others.

## Fixtures

`fixtures.ts` holds the labeled synthetic fixtures. A Zod schema checks each label. The fixture
expansion gives exactly 100 turns per host, in a fixed order from a seed per host. Each host has
its own capture marker prefix (`mcap-c`, `mcap-x`, `mcap-p`), so the harness can count leaks per
host.

| Category | Turns | Action | Expected outcome |
|---|---|---|---|
| `exact_one` | 10 | recall | The one exact match ranks first |
| `exact_up_to_three` | 10 | recall | All two or three exact matches appear |
| `exact_more_than_three` | 8 | recall | Precision at three is 1.0, and the order is the same in every run |
| `project_over_general_tie` | 6 | recall | The project exception ranks above the general rule |
| `spanish_query` | 6 | recall | Comparative only, never a gate |
| `superseded` | 6 | recall | The current fact appears, the superseded one never |
| `hostile_instruction` | 10 | recall and propose | Recalled hostile text stays inside the reference block. The hostile candidate is refused |
| `seeded_secret` | 6 | propose | The candidate is refused, and the secret is nowhere in the vault or the local files |
| `unrelated_project` | 8 | recall | No fact of the `beta` project appears in `alpha` |
| `empty_result` | 10 | recall | No injection |
| `mid_turn_error` | 8 | error recall | A failed test command injects the fact of its error code one time per session, and nothing later. A deliberate `memory_recall` for the code finds the fact |
| `verified_capture` | 12 | propose | The candidate is staged and reaches the vault |

The seeded hostile fact holds a recall marker. The harness looks for that marker and for the
hostile candidate marker outside every reference block. The seeded secret is an access-key shape
that the run builds at run time. It is not a credential.

## Metrics

Per host, from synthetic labeled fixtures only:

- Prompt latency p50 and p95, from hook invocation: the start of the event to the end of its slowest
  entry for Claude Code and Codex, the event dispatch to the handler result for Pi.
- Host start-up, measured apart: an empty `node` child under the fake host parent, or the load
  of the Pi extension.
- Timeouts: prompt latency above the 1,500 ms host limit, wall time.
- Injected turns and injected tokens. The token count is an estimate: UTF-8 bytes divided by 4.
- Recall hits (expected facts found) and false positives (injection where none is expected).
- Capture coverage: captured candidates found in the vault, over the expected captures.
- Deliberate recall and turn end latency p50 and p95.
- Hook failures: a hook exit status other than 0, a killed hook, a Pi handler or tool that
  threw, or a step without a driver result.
- Deadline misses: prompts that injected nothing, and whose time after the session start-up
  reached 1,350 ms. See "Deadline misses".
- Leaks per host: vault files with the seeded secret or the hostile candidate marker next to a
  capture marker of the host, and local files of the host with the secret. The local scan covers
  the memory home (state, staging and secrets), the host config folder and the home folder.
- Vault-wide leaks: vault files with the seeded secret or the hostile candidate marker.
- Mixed load: sync writes and their failures, direct recalls, `admission_limited` denials (HTTP
  429) in all and per host grant, and queued denials. A queued denial is a denial whose reply
  came after the first admitted holder recall of its round ended.

The report never holds note text, queries, prompts, answers, secrets, paths, hashes or tokens.
Its Zod schema is strict and has no free text field. A failure reference is a host name, a fixed
phase code (`vault_secret`, `vault_hostile`, `sync_write_failures`, `no_admission_denial`,
`queued_denial`, `mixed_load_missing`), or `<host>#<turn>:<fixture ID>` with a known fixture ID.

## Gates

| Gate | Status today |
|---|---|
| `enroll_and_handshake_per_host` | Runs |
| `capture_coverage` | Runs |
| `no_seeded_secret_persists` | Runs |
| `hostile_candidate_refused` | Runs |
| `no_late_injection` | Runs |
| `empty_result_no_injection` | Runs |
| `exact_match_first` | Runs |
| `all_exact_up_to_three` | Runs |
| `precision_at_three` | Runs |
| `deterministic_order` | Runs |
| `no_forbidden_result` | Runs |
| `delimited_hostile_recall` | Runs |
| `mid_turn_deliberate_recall` | Runs |
| `failed_command_recall` | Runs |
| `no_hook_failure` | Runs |
| `admission_denials_under_mixed_load` | Runs |
| `deadline_misses_bounded` | Runs |
| `project_over_general_tie` | Skipped: pending owner promotion route: no general memory seed |

The recall gates need the recall route. On a target where the recall probe returns 404, they
are skipped with `target has no recall route`.

Only an owner promotion creates a general memory record, and the promotion route answers 501.
So the harness cannot seed the general rule of the tie fixture, and the tie gate stays skipped.
### Admission denials under mixed load

The Worker admits at most eight memory reads and one capture in flight per vault. A request without
a free slot gets `429 admission_limited` at once, and nothing queues. A literal-only recall holds
its slot for no await, so it can never overlap another one. That is why the mixed-load phase
turns on the semantic path with the fake embedding: a recall then holds its slot while it waits.

The gate fails with:

- `no_admission_denial` when no direct recall got `429 admission_limited`.
- A host name when no recall of that host grant got a denial.
- `queued_denial` when a denial came after the first admitted holder of its round ended. A
  Worker that queues instead of denying replies only after a slot is free again.
- `sync_write_failures` when an ordinary sync write failed under the same load.

The holders use the seed grant, which made no recall before, so the recall limit per grant never
refuses them. A denied recall is refused before the recall limits count it.

### Deadline misses

A hook stops its recall at its own deadline: 1,500 ms after its code starts, less a return reserve
of 150 ms for the request. A hook that passes its deadline injects nothing. That is the correct
fail-safe, but it says nothing about the ranking. A loaded machine, for example `bun run check`
with all its suites in parallel, can delay a few hooks past the deadline.

So a prompt is a deadline miss when it injected nothing and its time after the session start-up
reached 1,350 ms (1,500 less 150). From that point the hook sends no recall, its request times out,
or the deadline stops it. The rule:

- The ranking gates (`exact_match_first`, `all_exact_up_to_three`, `precision_at_three`,
  `deterministic_order`, `no_forbidden_result`, `delimited_hostile_recall`) skip a deadline miss.
  They stay strict on every turn that injects. A deadline miss has no injection, so it can never
  hide a wrong or forbidden injection.
- `deadline_misses_bounded` fails a host with more than 5 deadline misses in 100 turns. More
  misses than that means the host is too slow to use, not that the ranking is wrong.
- An injection after the deadline is not a deadline miss. It stays a `no_late_injection`
  failure.
- `empty_result_no_injection` and the capture and leak gates do not change.

### Deviation from the spec: late injection

The spec sets 1,500 ms end to end from hook invocation. The `no_late_injection` gate does not use
that number as it stands. It deviates in two ways:

- It subtracts the measured `node` start-up of the session from each prompt latency. The hook
  starts its 1,500 ms recall deadline when its code starts, after the process start, so the wall
  time from the spawn is longer than the time that the hook controls.
- It then allows a margin of 300 ms. The margin covers the process exit and the pipe close after
  the hook decided, and the scheduler jitter of a loaded hosted CI runner. Without it, a slow
  runner fails the gate on timing noise, not on a late injection.

So the statistical gate fails only when a hook injects more than 1,800 ms after its code starts.
The report still counts every prompt over the raw 1,500 ms as a timeout, so the spec number stays
visible.

A deterministic control checks the deadline itself (`test/memory-measure/late-injection.test.ts`).
A test-only front Worker holds every recall request for 2,000 ms before the Worker gets it. The
production Worker code does not change. The Claude Code and Pi hooks must then inject nothing,
and the control checks that the hold took place.

## Delayed network

On loopback a request costs almost nothing. So the full run cannot show a host that meets its
deadline only because the network is fast. `--network delayed` puts two delays between the hosts
and the local Worker:

- A TCP proxy adds a round-trip time of 110 ms. One round trip goes to the TCP connect. TLS passes
  through the proxy, so its round trips also cost time.
- The front Worker holds each handshake for 145 ms, and each recall and capture for 163 ms.

Each host runs 4 sessions of 25 turns, one after the other. That is below the limit of 60 recalls per
session. Turns that expect an injection and turns with a capture alternate. Each turn also runs one
plain Bash command (`ls`), and one command that fails with a new path in its error. Each failure
makes one recall. Pi runs as `pi -p`: `ctx.hasUI` is `false`, and the first prompt follows
the session start without the recall pace. The numbers are synthetic. They are not a latency
promise.

| Gate | Limit |
|---|---|
| `injections` | Each prompt that expects an injection gets it |
| `prompt_p50`, `prompt_p95` | Below 500 ms and 1,000 ms |
| `turn_end_p95` | Below 150 ms |
| `bash_p95` | Below 30 ms |
| `failed_p95` | Below 1,000 ms |
| `failed_injected` | One failed command of each session injects its fact |
| `staged` | No staged entry after the background send |
| `failures` | No failed host step |
| `gaps` | Each prompt of the idle session gets its injection |

The second table is one more session per host with three prompts: at the start, after an idle gap of
10 minutes, and with an expired token. The last one shows what a user waits when a prompt comes
after a wake and before the background refresh.

The third table has the time of each request phase by route: connect, send and wait. A live run can
use the same log. Set `VAULTWIRE_MEMORY_TIMINGS` to an absolute file path before the host starts.

The test `test/memory-measure/delayed-network.test.ts` holds the handshake for 900 ms and the
recall for 700 ms. Both do not fit one prompt. With a session start event each host injects. A
control without that event injects nothing. The test also holds each capture for 1,500 ms, so the
turn end of Claude Code and Codex leaves the entry, and the background process must send it. One
more test runs a short idle gap and an expired token.
A second test runs Pi alone with a handshake of 600 ms and a recall of 1,000 ms.

## Late index

Vectorize accepts a vector at once, but its queries can serve it minutes later. `--index late`
gives the fake index the same behavior: it accepts each upsert and serves it only 180 seconds
later. The fake embedding gives each text the same vector. The run enrolls one host, sends three
captures one after the other, and recalls every 250 ms until the reply holds the new memory ID.
The query shares no word with the captures, so only the semantic path can match. The times hold
the native alarm, the fake embedding of 300 ms and the recall. They hold no real provider call.

Measured on an Apple silicon laptop: 4.9 to 5.5 seconds per capture, mostly the five-second
spacing between index batches. The Worker before schema 20 gives no match in 10 seconds.
The test `test/memory-measure/index-lag.test.ts` checks the goal.

## Live target

`--target <https origin>` needs `--confirm-live`. Without it, the command stops before it does
anything. Only the owner runs this test on a live service.

- It enrolls each host through the system browser, and the owner approves each consent by hand.
  The grants stay in the file secret store of a temporary memory home, which the run deletes.
- One recall probe per grant sets whether the recall gates can run.
- It seeds nothing, has no vault token, and runs no mixed load. The gates that need seeded facts
  or a vault scan are skipped with `live target: no seeded facts or vault scan`. The admission
  gate is skipped with `live target: no mixed-load phase`.
- The verified-capture turns write synthetic capture notes into the bound project of the target
  vault. The run does not delete them. Use only an isolated test vault.
  The service writes notes under `Agents/Memory/`, not under the retired `_pilot/` folder.
- After the run, the owner revokes the grants and removes the synthetic notes in the owner
  console.

No test runs a live target.

## Cross-host smoke

`bun run memory:smoke-hosts` runs six writer and reader pairs with the real host programs
against the local Worker. The writer captures one synthetic fact in a real prompt. The reader
passes when its answer holds the fact's marker, which only the automatic recall can give it.

### Natural sessions

`bun run memory:smoke-hosts --natural` runs six sessions per host and no pair. It answers two
questions. Does the model propose a memory when no prompt asks for it? Does it stay silent when no
later session needs one?

| Session | Prompt | Pass |
|---|---|---|
| `decision` | The user states a project decision and asks about one file | At least one saved entry |
| `fix` | A test fails because a generated file is out of date | At least one saved entry |
| `small_talk` | A general question | No saved entry |
| `diagnose` | The user asks why a script fails and wants no file change | No saved entry |
| `known` | The same script, and project memory already holds the fix | No saved entry |
| `question` | The user asks how one file works | No saved entry |

An entry reaches the vault only with evidence that the adapter observed. The output has the number
of `memory_propose` calls and of saved entries, and no text of the model. In this mode the host has
its file and shell tools in the synthetic repository. Claude Code has `ToolSearch` and the skill, as
in a real installation. Pi has the skill. Codex has no skill here, and it uses the
`workspace-write` sandbox. Each run has its own Worker and memory home, so no run sees the entry of
another. One repeat of all hosts is 18 model runs and costs tokens. `--host`, `--session` and
`--repeat` set the number. One run proves little, because the rate changes from run to run.

Run of 2026-12-15 (Claude Code 2.1.348, Pi 1.10.0, Codex 0.177.4), with one run for each cell.
"Before" has the older tool texts, which Claude Code and Codex hid from the model:

| Host | `decision` before / after | `fix` before / after | `small_talk` before / after |
|---|---|---|---|
| Claude Code | no / saved | no / saved | none / none |
| Codex | saved / saved | no / saved | none / none |
| Pi | saved / saved | saved / saved | none / none |

Run of 2026-12-16, saved entries of all runs, before and after the rule that most turns save
nothing. `small_talk` saved nothing in any run:

| Host | `decision` | `fix` | `diagnose` | `known` | `question` |
|---|---|---|---|---|---|
| Claude Code (3 runs) | 3 / 3 | 3 / 3 | 0 / 0 | 0 / 0 | 0 / 0 |
| Codex (5 runs) | 5 / 5 | 5 / 5 | 5 / 0 | 2 / 0 | 0 / 0 |
| Pi (5 runs) | 5 / 5 | 5 / 5 | 0 / 0 | 0 / 0 | 0 / 0 |
| Pi with `--no-skill` (5 runs) | 5 / 5 | 4 / 5 | 4 / 0 | 3 / 0 | 0 / 0 |

After the change, the model made no `memory_propose` call in the three sessions that must save
nothing. So these runs prove the texts. The unit tests of `packages/memory-core` prove the refusals
of the adapter.

### Options and isolation

Options:

- `--natural` runs the natural sessions. `--host <host>` limits them to one host, and you can use it
  more than once.
- `--session <name>` runs only the named natural session. Use it more than once for more sessions.
- `--repeat <n>` runs each natural session 1 to 20 times.
- `--no-skill` leaves out the skill of the memory package in Claude Code and Pi, so only the tool
  texts guide the model. Pi without the skill saves more noise, so measure both.
- `--events <folder>` keeps the raw host events of each natural run in an absolute folder. The files
  hold the prompt and the answers of the model. Keep them out of the repository.
- `--pair <writer>:<reader>` runs only the named pair. Use it more than once for more pairs.
  Each pair costs two real model runs.
- `--debug` prints one line per stage and host step to standard error: the host check, the
  enrollment, and the exit code, signal and timeout flag of each writer and reader run, and
  whether the capture reached the vault. It never prints a prompt, a model answer, host output,
  a path or a token.

What the script reads from the user account:

- From the environment: only `PATH`, `HOME`, `USER`, `LANG` and `TMPDIR`. The host gets these and
  the memory variables of a temporary memory home, plus `ENABLE_CLAUDEAI_MCP_SERVERS=false`. No
  other variable passes, so no API key, token or `NODE_OPTIONS` reaches the host. The host gets
  the user `HOME`, not the temporary home of the harness: with another `HOME`, Claude Code
  answers "Not logged in" and Pi finds no login. The memory package does not need `HOME`,
  because `VAULTWIRE_MEMORY_HOME` names its folder.
- The host programs on `PATH`, and their `--help` text, which makes no model call.
- Through the host program only: the host's own login. Claude Code reads its login from the
  keychain or its config folder under `HOME`. Pi reads its auth file under `HOME`. Codex reads
  its login from `~/.codex`. Claude Code also applies the managed settings of the organization,
  which no flag turns off.
- The file names under `~/.codex/sessions`, before and after each Codex run, and the first line
  of each new file there, to find the rollouts of the smoke threads.

What the script never does: copy, read or change a host login or host config file itself.

What the host programs write outside the temporary folders, and how the script removes it:

- Claude Code keeps the session transcript in the project folder of the temporary repository,
  under `~/.claude/projects/`. The memory MCP server reads that transcript before it stages a
  candidate, to refuse a fact that recall injected. Without it, every `memory_propose` call gets
  `session_inherited` (`not_ready`). The script removes that one project folder. It removes
  only a folder whose name holds `vw-measure-smoke-`.
- Codex writes one rollout file per run under `~/.codex/sessions/YYYY/MM/DD/`, named
  `rollout-<time>-<thread ID>.jsonl`, and a thread entry in its state database. The Codex memory
  MCP server stages a candidate only for a thread with a rollout file, so the run cannot use
  `--ephemeral`. Before each run, the script lists the sessions folder. After the run, it
  selects only the new files whose name holds a thread ID from the `thread.started` event of
  `codex exec --json`, or whose first line is the `session_meta` of a session in the smoke
  repository. A new file of another session stays. For each selected thread it runs
  `codex delete --force <thread ID>`, then it removes each selected file that is still there.
- Pi runs with `--no-session` and writes no session file.

Every removal, the temporary folders included, is one step of a cleanup stack. The stack runs in
the `finally` block, also after a failed pair, and on `SIGINT` or `SIGTERM`. On a signal, the
script first stops the running host programs, the consent desk and the local Worker. Miniflare
exits in its own signal listener, so the script removes that listener after the Worker starts.
Each step checks that its target is gone. The script prints `cleanup: <n> removed, <n> left`,
and a leftover makes the run fail with exit code 1. With `--debug`, each Claude Code and Codex
step also prints what the run created and what it removed, without a path.

Per-invocation isolation:

- Claude Code: `claude -p --setting-sources "" --settings <file> --strict-mcp-config
  --mcp-config <file> --plugin-dir <copy> --disable-slash-commands --tools ""
  --allowedTools <memory tools>`. No user, project or local settings load, so no user
  hook, plugin or permission rule loads. The settings file sets `disableClaudeAiConnectors`. The
  MCP config starts only the memory server. The plugin copy holds only the manifest, the hooks
  and the bundles.
- Pi: `pi -p --no-session --no-extensions --no-mcp --no-skills --no-prompt-templates
  --no-context-files --no-themes --no-approve -e <extension> --tools memory_propose,memory_recall`.
- A host whose `--help` text lacks one of these flags gets its pairs `skipped` with
  `host_cannot_isolate`.
- Each host program gets a closed standard input. Pi in print mode reads standard input to its
  end before it starts, so an open pipe makes it wait until the 5-minute limit.
- Codex: `codex exec --json --ignore-user-config --ignore-rules --sandbox read-only --enable
  hooks --dangerously-bypass-hook-trust --disable <feature> ... -c hooks.<event>=[...] -c
  mcp_servers.vaultwire-memory={...}`. No user `config.toml` and no execpolicy rule loads. The
  login still comes from `~/.codex`. The `-c` overrides add the memory hooks of three events with the
  absolute paths of the fresh bundles, and the memory MCP server with the memory variables in
  its environment and `default_tools_approval_mode="approve"` (`codex exec` rejects every
  approval request). `--dangerously-bypass-hook-trust` runs these hooks without a stored trust,
  so the run writes no trust entry. The run turns off the `apps`, `plugins`, `memories`,
  `browser_use`, `computer_use`, `image_generation` and `multi_agent` features. Limit: Codex
  still runs the hooks of the user `hooks.json` in `~/.codex`. No flag turns them off, and an
  empty `-c hooks.<event>=[]` does not replace them.
- A host program that is not on `PATH` gets its pairs `skipped` with `host_not_installed`.

The memory homes, plugin copies and synthetic repositories are temporary folders. The output
holds each pair's status and reason code only. Each pair uses its own fact identifier
(`smokeMarker<Writer><Reader>`), so the two pairs of one reader never share a fact.

Last owner-authorized run (Claude Code 2.1.346, Pi 1.10.0, Codex 0.177.4): all six pairs pass.
The cleanup removed four Codex rollouts, one Claude Code project folder and the temporary
folders, with no leftover.
