# Rootbound Teams Control Center

The Control Center is the interactive MCP resource attached to `team.create` and `team.status`.

> On the Studio Lab branch, the current navigation is Agents, Inbox, Review and Library, with additional views under More. Open Agents → Workbench for the live task-tab and comparison view. See [the current design and launcher guide](teams-native-launcher.md#live-workbench-first-integration); the workflow descriptions below include earlier layouts. It is available when Teams is enabled and does not require the separate Rootbound Studio companion. Standard Rootbound remains unchanged with Teams disabled.

## Getting started

Install the Teams branch using the documented staged upgrade. For automatic write work, follow [automatic workspace setup](teams-automation.md); the persistent local policy enables Teams on the next start. The environment opt-in remains available for read-only/manual Git workflows. Refresh the ChatGPT plugin's tool list. Start with a read-only research team on an authorized project. Ask the leader to define a clear brief and explicit acceptance criteria per task, then ask it to open the Control Center. Open additional ChatGPT conversations yourself; each calls `team.join` and `team.claim`, then `team.inspect` to read its assignment.

Use the dashboard Refresh button or ask ChatGPT for `team.status` if direct widget calls are unavailable. A live tunnel smoke test must confirm both `openai/session` and `openai/subject` metadata on model-originated **and widget-originated** calls before treating the feature as ready for daily use. There is no fallback to invented identities and no new authority grant. Native launching is a user-initiated host request, not an autonomous runtime.

## Views

| View | What it shows |
|---|---|
| Overview | Members, last observed activity, active assignments, blockers, provisioning stages/failures before claim, submitted work and revoked workspace access. A small activity count highlights new coordination events after the initial snapshot. |
| Tasks | Task board, explicit dependency waiting states, brief, acceptance criteria, evidence, submission and review notes. Leader can assign, release, transfer and review. Workers can report evidence and blockers for their own active task. |
| Activity | Recent durable join/leave, assignment, progress, review and observed tool/command events, with work and communication filters. Addressed messages are visible to the entire team; not private messages or push notifications. |
| Review | Submitted work with evidence and explicit acceptance or correction request. Git inspection is an explicit action, with actual HEAD, changed path count, stat and bounded committed diff preview. No automatic merge. |
| Dependencies | Tasks grouped into prerequisite-depth lanes with links to their actual prerequisite tasks. |
| Resources | Actual buffered command queue and tracked long-command state. Leader may explicitly scan eligible workspaces for overlap or storage. Future snapshot exclusions can be appended only with local UI-exclusion consent; existing workspace rules are immutable. |

Inline is the default. The widget requests fullscreen or picture-in-picture only when the host advertises them; the host decides the actual display mode. Mini view shows a bounded set of attention items and active workers. Light/dark theme and narrow layouts are supported.

## Progress and review semantics

A criterion is `pending`, `reported` (worker-supplied evidence), or `verified` (explicit leader review of that evidence). A progress bar counts the latter two separately; it does not estimate remaining time, measure code quality, or claim automatic verification. Tasks with no criteria show that fact rather than a made-up percentage.

New tasks can include up to 24 explicit criteria via `team.tasks` action `add`. Use `team.control` actions `report`, `verify` and `reopen` with a criterion ID and an evidence or review note. Pending criteria prevent submission; unverified criteria prevent acceptance. A blocker prevents submission until resolved. A write task's prior verifications are demoted to reported at submission so the final committed version can be reviewed. Requesting changes likewise invalidates prior verifications. Evidence is retained for rechecking.

For write tasks, the original workflow still applies: worker commits in its assigned workspace, submits, leader inspects and integrates the actual submitted commit before acceptance. The widget never performs the merge. The leader can inspect a bounded diff and request corrections without weakening Git/permission checks.

## Recovery

If a worker conversation reaches a limit or becomes unusable, open a fresh conversation, join the same team under a new member name, then have the leader explicitly transfer the claimed task to that member via the task inspector or `team.control`. The transfer is refused while the task has an active tracked command or tool operation, or the target already owns an active task. It retains the workspace, base commit, criteria, evidence and blocker; the former conversation is no longer the task owner. The new worker should inspect the assignment and Git state before proceeding.

This does not restore a model's hidden reasoning, forcibly terminate another conversation, recover an inaccessible leader session, or wake a worker after an event. Review notes and shared memory are durable coordination context, not a model transcript.

## Workflows

The leader can create one of three built-in templates through the task board or `team.tasks` action `template`: research (two parallel investigations and synthesis), delivery (plan, implementation, independent QA), or audit (correctness/security and remediation plan). The provided project context is copied into each brief. Task creation and dependency links are one database transaction. These are reusable built-ins, not yet user-authored saved templates. Creating a template never starts agents.

## Performance and trust

The widget uses the documented MCP Apps JSON-RPC host bridge, with a compatibility fallback to the existing ChatGPT widget bridge. No new runtime frontend dependency is required. It polls the app-only `team.dashboard` tool after 5 seconds for active work and 15 seconds for idle teams, with backoff on failures. Polling stops when paused, hidden, offscreen or torn down. It is cursor-based for events (initial 50, subsequent batches of at most 100); the widget retains at most 250 recent events. It does not resolve Codex authority, inspect Git or scan storage on each poll. The dashboard reads current connection/project registry grants; file-accessing and mutating tools independently revalidate authority. Authorization failures clear the displayed team data; transient failures retain the previous snapshot and display the error.

Operation telemetry is derived from actual observed tool results, safe recognized command labels, and observed long-command state changes. Raw commands, stdout, stderr, patch contents and model reasoning are not automatically journaled. It cannot determine whether a remote conversation is currently generating text. A last-seen timestamp is not an online indicator.

Conflict/storage scans are leader-initiated, bounded, and timestamped. An overlapping changed path is a risk signal, not proof of a Git conflict. Scans may be partial when workspaces are unavailable, limits are reached, or Git state changes. Storage shows logical bytes and allocated blocks where supported; shared APFS blocks cannot be attributed uniquely to each clone. Read-only tasks create no extra checkout. Scans do not alter files or perform cleanup.

## Validation

- `npm run test:teams`: SQLite lifecycle, 1/4/8/16 member scenarios, cursor pagination, evidence gating, task transfer, MCP SDK tool/resource integration, concurrent claims, actual independent Git workspaces, overlapping paths and storage inspection.
- `npm run test:teams:mac`: real Apple Silicon model-free sandbox and native APFS cloning test.
- `test/team-widget-browser.mjs`: real Chromium in a sandboxed iframe with a simulated MCP host and real SQLite coordination state. It exercises review actions, messages, refresh failures, pause, multiple members, theme, narrow viewport and display-mode transitions. The dedicated GitHub Actions job installs a pinned browser test runner on Ubuntu 24.04; no browser-test dependency is added to the shipped runtime.

The live ChatGPT host/tunnel acceptance test remains necessary. The simulated host does not prove that the real ChatGPT host forwards the required metadata or honors every display mode. Keep the Teams branch experimental until that gate passes.
