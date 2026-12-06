# Rootbound Teams (experimental, opt-in)

Teams coordinates separate ChatGPT conversations. The Rootbound runtime does not call a Codex model or directly start/wake ChatGPT conversations. On supported hosts, the optional [native launcher](teams-native-launcher.md) requests conversation delivery after an explicit user action; the actual claim confirms the worker. Tunnel credentials are separate from model execution. Model inference remains in ChatGPT. Existing Rootbound exact-root trust and connection project grants still apply. The session and subject metadata correlate tool calls; they are not authentication credentials and do not widen local access.

## Enable (recommended automatic workflow)

For an already connected project, run `rootbound teams enable /path/to/project` once locally, then stop/start Rootbound and refresh the ChatGPT connector. This persistent project-and-connection consent authorizes only managed sibling workspaces. No Git repository is required. See [Automatic Teams workspaces](teams-automation.md).

For traditional manually provisioned Git workspaces or read-only testing, the original opt-in environment option remains supported:

```sh
rootbound stop
ROOTBOUND_TEAMS=1 ROOTBOUND_COMMAND_CONCURRENCY=4 ROOTBOUND_COMMAND_QUEUE=16 rootbound start /path/to/authorized-project
```

Refresh the ChatGPT MCP connection to discover seventeen additional `team.*` tools (fifteen model-visible tools and two app-only tools for dashboard refresh and native launch). Default non-Teams behavior (39 tools, one buffered command) is unchanged. Teams uses a saved connection with enforced project access and requires both `openai/session` and `openai/subject` metadata. If the host/tunnel omits them, Teams refuses to identify the caller; do not synthesize session IDs. Teams state is stored in the private Rootbound state directory (`teams.sqlite3`); raw host identifiers are not persisted.

In the leader chat: ask Rootbound to create a team and create tasks with scoped briefs and acceptance criteria. In separate conversations: list teams, join the selected team, and claim one available task. Research tasks use the original project read-only. Write tasks automatically use distinct managed file workspaces when locally enabled; without that consent, use explicitly connected Git worktrees. The leader can assign pending tasks to named workers. Omitting the task ID claims the next eligible task; omitting the workspace reference selects an eligible clean, already authorized workspace for write work. A worker cannot claim a second active task. Dependencies become available when accepted; the leader does not claim work. Use `team.memory` / `team.messages` to publish notes and poll the shared event log. These are stored messages, not model notifications. See [Teams Control Center](teams-control-center.md) for dashboard views, evidence-based progress, handoff, resource scans and reusable workflows.

## Traditional Git workspaces (manual alternative)

For Git-specific workflows, creation runs in the local operator CLI, not an unrestricted MCP filesystem process. This preserves the existing explicit trust boundary. A workspace is created only when a write task requires one. By default it has an independent Git index and refs and borrows immutable source Git objects through an alternates file. A source pin keeps the base history reachable across Git GC. This avoids linked-worktree metadata writes outside the workspace sandbox. The local operator can explicitly choose conventional linked worktrees with `ROOTBOUND_TEAM_GIT_LAYOUT=linked` if supported by their sandbox. Never delete a pin while its workspace exists. The destination must be outside the source project, with an existing parent directory, and the branch must start with `rootbound-teams/`.

```sh
rootbound team-workspace plan /path/to/project auto
rootbound team-workspace create /path/to/project /path/to/worker rootbound-teams/my-team/frontend cow
rootbound connect /path/to/worker
```

- `readonly`: no checkout, no extra files. Team research uses the original root.
- `sparse`: Git cone-mode checkout of specified directories (plus root/parent files).
- `cow`: clones tracked files from a clean source checkout using forced filesystem cloning; a physical-copy fallback is forbidden. On macOS Rootbound compiles a small bundled clonefile(2) helper once per workspace operation with Xcode Command Line Tools (xcrun clang). Node 22's bundled libuv does not implement this Darwin clone path; cp -c is unsuitable because it may silently copy. If compilation or cloning fails, creation aborts and rolls back. Git objects are already shared by the independent alternate store (or by the linked worktree layout). The source and destination must support clonefile on the same filesystem. Untracked/ignored files are never copied. Tracked secrets remain tracked; remove them from Git before provisioning if needed. Submodules and unusual index entries are deliberately unsupported.
- `full`: explicit ordinary checkout, never an automatic fallback.
- `auto`: sparse when directories are supplied, otherwise forced CoW. If cloning fails, choose another strategy explicitly.

```sh
rootbound team-workspace create /path/to/project /path/to/docs rootbound-teams/my-team/docs sparse docs
rootbound team-workspace inspect /path/to/worker
rootbound team-workspace deps /path/to/worker clone
```

The dependency command uses pnpm's own content-addressed store, a separate node_modules layout, a frozen lockfile and disabled lifecycle scripts. Explicit `auto` allows pnpm's normal fallback behavior; no shared mutable node_modules symlink is created. Run required project build scripts separately only after reviewing them. The dependency helper is macOS/Linux; use pnpm manually on Windows.

`ROOTBOUND_TEAM_WORKSPACE_MAX_BYTES` caps the estimated logical tracked bytes at creation. `ROOTBOUND_TEAM_STORAGE_MAX_BYTES` also counts materialized logical bytes of existing worktrees under the same `rootbound-teams/TEAM/` branch prefix. These are admission budgets, not filesystem quotas: build outputs, smudge filters, package installs and later writes can increase usage. Inspection reports logical and allocated bytes (allocated blocks may be shared), volume free bytes and truncation. It never claims to know unique physical APFS usage. External SSDs are supported where the selected Git/filesystem mode works; CoW cannot cross volumes.

## Review and cleanup

For automatic file workspaces, workers submit a manifest-backed change set; review, integrate and accept using the Control Center. For traditional Git workspaces, workers commit and submit a concise report and test results. Rootbound verifies clean Git status, the original task branch, and ancestry; records the actual commit SHA, not a model-provided hash. The leader reviews the diff and tests, fetches the independent worker branch into the original repository and explicitly merges it, and accepts only when the submitted commit is an ancestor of the original HEAD. For the default isolated layout, fetch with `git fetch --no-tags /path/to/worker refs/heads/rootbound-teams/my-team/frontend:refs/heads/rootbound-teams/my-team/frontend`, then merge the named branch. For linked worktrees no fetch is needed. Merge conflicts are left for explicit resolution. Rejected tasks retain the worker and worktree. Release preserves all worktree files and resets task ownership; workers must claim again or explicitly leave before using normal project tools.

```sh
rootbound team-workspace remove /path/to/project /path/to/worker
rootbound project remove /path/to/worker --remove-trust
```

Removal refuses dirty, unmerged, ignored-file-containing, unrelated or non-Teams worktrees, and retains any changed branch in the original repository. An isolated workspace with no new commits does not need a source branch. Its source pin is removed only after successful cleanup. Clean generated files yourself before removing it. The local removal command checks the Teams database, refuses workspaces with a claimed/submitted task, and holds a cleanup reservation against concurrent task claims. An interrupted cleanup can leave a reservation behind; stop the runtime and inspect the workspace and state database before recovering it. No automatic deletion or merge occurs.

## Limits and safety

Task routing and reservation prevent accidental concurrent edits; they are not an adversarial security sandbox between chats of the same authorized user. The existing Codex model-free sandbox is the actual permission authority. Tool arguments are scoped to the assigned root and active commands tracked; other features (rescue, Studio editing, local MCP) are blocked in worker tasks because they do not have task-aware mutation semantics. Unenrolled sessions retain normal Rootbound access. Research is a live read-only view, not a historical snapshot. The default isolated Git layout separates refs and index. Borrowed objects and package stores are not designed as an adversarial security boundary. The linked layout still shares refs; some Codex builds deny Git metadata writes in linked worktrees. Never execute untrusted repository hooks or build scripts.

The scheduler admits 1–4 buffered commands and an optional bounded FIFO queue; independent workspace roots use separate bounded authority executors. Teams long commands have an additional capacity check and are associated with their originating task. Dashboard timestamps reflect last observed tool activity, not whether ChatGPT is currently generating. The Control Center is an MCP resource, not a separate Studio companion requirement. Refreshes read the coordination database and current project grants without launching a Codex authority process. Direct widget calls require the host to preserve ChatGPT session/subject metadata.

## Validation

`npm run test:teams` exercises metadata, bounded FIFO, cancellation, SQLite task claims/restart/review, criteria evidence, blocker and handoff transitions, cursor pagination, concurrent workspace authority, real Git worktrees, overlap and storage scans and the SDK tool integration. CI also runs a real Chromium widget test with a simulated MCP host. The standard PR CI executes this suite on macOS and Windows. On Apple Silicon macOS, CI additionally runs `npm run test:teams:mac` against the real model-free Codex App Server, covering CoW provisioning, Git commit within the workspace sandbox, denial of writing the source checkout, and explicit integration/cleanup. A real ChatGPT tunnel smoke test is still necessary before promotion from experimental: four then eight conversations, metadata correlation, read/write routing, independent commands, dependency handoff and permission revocation. Test CoW on the actual APFS volume and confirm disk usage with system tools. No model turn is needed for automated tests.

## Performance V2

See [Teams performance](teams-performance.md) for runtime limits, profiling, differential dashboard updates and the multi-client HTTP benchmark.

## Native Agent Launcher

See [Native Agent Launcher](teams-native-launcher.md) for capability negotiation, model selection, recovery and the mandatory live Desktop acceptance lab.
