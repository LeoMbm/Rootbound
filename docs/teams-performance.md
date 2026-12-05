# Teams Performance V2

This revision optimizes the local execution path without starting model turns or creating ChatGPT conversations. It preserves user-confirmed integration, project grants, task ownership, exact-root sandbox trust and isolated workspaces.

## Local execution

- The authority pool has independent root capacity (default six roots for four ordinary execution slots). Its reservation bookkeeping is synchronous; executor creation and eviction run outside a global lifecycle lock. Simultaneous requests for one cold root share the creation. Active roots are not evicted. Actual Codex App Server clients still recycle on their existing age/use limits and failures.
- Ordinary team reads, edits and buffered commands share a fair bounded scheduler. Long command launches use that scheduler and hold a slot until terminal command state. One additional read-only inspection lane is reserved when long commands occupy normal capacity. Coordination and command polling do not queue behind builds. Editing a workspace with an active long command remains blocked; read-only inspection may observe intermediate build output.
- Most managed-file worker operations resolve the actual workspace's Codex authority once per MCP request and reuse a native lease. Grants are checked again before each nested operation; the lease cannot change root, escalate read-only access or survive its request. Metadata-only team operations use the saved connection grant and team membership, not Codex. Original-project filesystem operations, manual Git worktree validation, integration and actual worker sandbox execution retain their authority checks.
- Snapshot capture is separately bounded to two concurrent captures by default. Storage reservations and trust registration are serialized; bulk filesystem scanning and cloning run outside that mutation lock. Consent is checked again before capture and registration. A revoked or interrupted workspace is retained without silently restoring access. The logical reservation limit is not a physical disk quota.
- Workspace metadata is stored in a separate small SQLite table, transactionally updated with its manifest. Ordinary authorization checks and dashboard refreshes avoid deserializing file manifests. Existing databases migrate on open. The original manifest remains authoritative for review/integration.

## Configuration

Defaults are suitable as initial settings, not measured hardware-specific optima.

| Setting | Default in Teams | Bounds |
| --- | --- | --- |
| ROOTBOUND_COMMAND_CONCURRENCY | 4 | 1–4 ordinary slots |
| ROOTBOUND_COMMAND_QUEUE | 16 | 0–64 pending requests |
| ROOTBOUND_AUTHORITY_POOL_SIZE | concurrency + 2 | concurrency + 1 to 16 |
| ROOTBOUND_PROVISION_CONCURRENCY | 2 | 1–4 capture slots |

One reserved inspection lane is in addition to the ordinary slot count. Large parallel builds may still overwhelm CPU/RAM. Pool capacity is not the number of simultaneous model requests. These environment settings take effect on runtime start.

## Fewer remote calls

`team.join` optionally accepts `claimTaskId`. It joins and claims the exact task, returning the brief and criteria in the result. Membership remains joined if provisioning fails. `team.claim` also returns task detail. `team.control` accepts `report_batch`, `verify_batch` and `reopen_batch` with 1–24 distinct criterion IDs and notes; each batch is transactional. `team.submit` optionally includes evidence entries in the same submission transaction. The widget generates invitations using the combined workflow.

The Control Center sends client-side hashes for task rows and sections; the server checks authorization and returns authoritative changed rows, removals and changed sections. No server-side cross-user snapshot cache is used. Unchanged refreshes update the timestamp without rebuilding the DOM. Older clients without hashes receive a full snapshot.

## Performance inspector

Open Control Center → Resources → Performance inspector, or ask the team leader to call `team.performance`. It reports bounded in-memory samples (last 256 per stage, lifetime counts), p50/p95/p99, pool creation/eviction counters, scheduler capacity, Node-process RSS/heap, mean CPU and event-loop delay. Sandbox timings include actual authority resolution, client starts/closes and command execution for pooled executors. Stages can overlap: do not add percentiles to estimate end-to-end latency. Node RSS/CPU excludes child processes, the browser, tunnel and ChatGPT generation; the MCP server cannot measure time before a request arrives. The separate long-command streaming App Server still starts per command; reusing that process requires a separate lifecycle/sandbox audit.

## Tests

`npm run test:teams` includes deterministic scheduler, pool, lease, batch, metadata and snapshot tests plus `npm run test:teams:perf`. The latter runs 1/2/4/8 independent SDK clients over real local Streamable HTTP, real SQLite and simulated sandbox executors, exercising concurrent reads, messages and dashboard deltas. It prints p50/p95/p99 round-trip latency and bounded local resource measurements without claiming model or native sandbox benchmarks. It creates a disposable fixture, not a team in the user's project. The existing macOS smoke test still exercises the actual native model-free Codex authority and CoW.

Full browser memory/CPU measurements, automatic resource-pressure tuning, streaming App Server reuse and end-to-end ChatGPT tunnel performance remain separate validation/optimization tasks. Do not equate parallel tools with continuous autonomous model execution.

## Teams workflow compatibility and batching

If a ChatGPT connector still advertises the old join or submit argument schema, the existing `team.control` name supports `join_claim` (teamId, taskId, memberName), `submit_bundle` (teamId, taskId, result, evidence), `search_batch` (teamId, taskId, queries: up to five independent query/glob/maxResults objects), `publish_batch` (teamId, notes: up to eight separate strings, batchId: stable retry key), and leader-only `performance`. They reuse the existing claim/submission paths and authorization; a connector refresh is still needed to expose the new direct schemas. Do not retry with a different batch key after an ambiguous response. The memory batch creates separate events in one SQLite transaction and rejects conflicting reuse of the key. `codex.read_many` remains the bounded file-read path. Batch search uses the normal sandbox, authority lease, project guard and scheduler, sequential searches, bounded results and no sensitive-file opt-in. Search batch errors fail the whole response; they do not imply that earlier read-only searches did not run.

The optimized benchmark uses five calls per worker: join+claim, batch search, batched reads, batch memory, atomic submission. Dependent operations and pagination may require more calls. Operation events use a monotonic duration and request ID, record admission/queue/guard/execution failures and nonzero command exit codes; team performance includes the latest 1000 operation records grouped by task/agent. These are server-side timings, not browser/model or network round-trip timings. The Control Center updates metrics independently of focused forms and retries deferred rendering on focus loss or unchanged refresh. No automated agent launcher is included.

## External context providers (experimental phase 1)

Rootbound delegates filtering and graph queries rather than implementing a replacement. No new mandatory package or remote install path. On macOS, the local operator may install a reviewed/pinned RTK OSS binary and CodeGraph CLI separately, configure their absolute executable paths outside all authorized mutable workspaces via ROOTBOUND_RTK_BIN and ROOTBOUND_CODEGRAPH_BIN on runtime startup. Do not configure unreviewed binaries or project-local executables. No global hooks, API proxy, model calls, auto-install or permission grants are performed by Rootbound. 

Discover with team.control action providers (teamId). A claimed worker may use action provider_call (teamId, taskId, provider, operation, query?). RTK supports status, diff_stat and log, without free-form arguments. CodeGraph supports context, impact and callers with a bounded query; the first uses metadata without source. Use raw/paginated Rootbound tools for exact evidence. The graph must be locally initialized and synced by the operator at the exact project root, e.g. codegraph init --local-only and codegraph sync from that root; verify exclusions and version first. Do not index confidential files. CodeGraph is disabled on write tasks pending per-workspace index lifecycle validation; .codegraph is excluded from new managed workspace snapshots. Finish existing active managed workspaces that contain tracked/captured .codegraph data before upgrading. No index initialization or sync is attempted remotely. The graph may be stale; verify with source reads, and do not infer independence solely from graph results. If the third-party tool needs write access to its index, the read-only sandbox may deny it: do not elevate privileges. Both providers retain existing team authorization, exact-root authority, scheduler and per-task telemetry. Provider results over 12,000 bytes or truncated by the execution layer are explicitly refused, not silently sliced. RTK output is lossy; rerun the original raw operation only when needed. This is a fixed budget, not proof of the ChatGPT transport ceiling. No claim of live compatibility or speedup until tested against the actual installed versions.

Context Mode (ELv2 source-available) and Serena (GPL application/MIT SolidLSP) remain external candidates. Generic local MCP calls are deliberately blocked during active Teams tasks and an MCP server's tool grants are not a sandbox. Before enabling either, verify process confinement, network policy, exact workspace roots, index isolation/lifecycle and permissions for any file/command tools, then use an explicit read-only adapter or isolated process. Do not enable the arbitrary MCP bridge for Teams. Ponytail and Caveman are optional operator-installed agent skills, not mandatory policies; use reviewed versions via existing skill tools when explicitly requested. Do not proxy ChatGPT traffic or copy credentials. CodeGraph is a provisional graph candidate; compare with Serena and alternative graphs before selecting a permanent dependency.

Acceptance: node test/team-context-providers.mjs tests disabled defaults, invalid options, exact argv, no source-workspace executable, missing index, read-only restriction, bounded output and failure. Live macOS smoke tests and real workload A/B are required before promotion. Measure per-provider response bytes, RTT, peak RAM, index size/time, retrieval correctness and stale-index behavior. For RTK compare identical read-only Git operations; for CodeGraph compare fixed structural questions against raw searches and inspect exact source. No gains are claimed from mocks.
