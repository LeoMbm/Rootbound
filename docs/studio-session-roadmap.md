# Rootbound Studio — session ownership and capability plan

## Decision

Keep Native Chat and the validated mission/claim/review/recovery engine. Do not copy Orca's UI before establishing the execution contract. Orca owns its agent sessions; a ChatGPT MCP iframe does not own ChatGPT conversations.

### Native Chat (implemented increment)

- The Session view combines the actual task brief, recent recorded tool events, current tool operation, latest submitted report and review controls. It is not a full transcript and does not stream reasoning or assistant text. Polling remains the existing dashboard refresh (5s while working, 15s otherwise).
- The coordinator can link a private https://chatgpt.com/c/<uuid> URL supplied by the user to the task's current member. Links follow the member on transfer/reuse, persist in SQLite, and are hidden from worker dashboards. A link is a navigation bookmark, not proof of chat ownership or authorization. The user must verify it is the correct chat. No share links, arbitrary origins or credential-bearing URLs. Links can be removed. Open chat asks the host to open the permalink; if unsupported, the user can copy it from Edit chat link. This does not start a turn. Copy resume instruction explicitly supports a manual follow-up.
- Existing Result, Activity, Files, Notes, review gates, launcher and isolation remain. Mission teams default to Session. Existing project authorization checks still apply.

### Native Chat only

Rootbound is model-free. Native Chat is the only supported source of model inference for this roadmap. Do not add a separate Electron client, Sign in with ChatGPT token-sharing backend, managed model runtime, or Codex model turns. The existing model-free authority executor is unchanged. Normal host quotas still apply; Rootbound does not promise a separate or unlimited ChatGPT quota.

First validate Global and Thread Entrypoints, host deep links, and current-conversation messaging in the real ChatGPT client. A thread panel must select the authenticated member/task from trusted session metadata, not from an unverified conversation ID. Opening a panel or bookmark must never join, claim, transfer, or start a model turn automatically.

A durable instruction mailbox can store addressed messages and receipts. Delivery and read acknowledgment are different from inference or completion. An inactive chat cannot be woken by writing a message to SQLite. Never display fake streaming, online indicators, or successful send receipts. Native full transcript and arbitrary existing-chat send remain unsupported unless an official host feature is verified.

### Browser and Git

Reuse the existing local Studio companion (docs/rootbound-studio.md), with current-project authorization checked for every action and explicit user selection and confirmation. No public localhost proxy. Existing team.inspect(gitEvidence) and managed workspace previews remain the source of truth for changes. Preserve all workspace boundaries and acceptance gates.

Reference: https://github.com/openai/mcp-extensions/blob/main/docs/spec.md

## Native entrypoint proof

`team.status` remains the global entrypoint; `team.thread` is the new thread entrypoint. Open it in an already joined native worker chat: the server derives the active task using authenticated session metadata, not client-supplied task ownership. If no active task exists, the panel lists joined authorized teams. Opening does not claim or start a model turn. The Session view can prepare an editable resume message for the current thread only, after server-side ownership and workspace checks. It uses the official `ui/message` active target with `send:false`; the user must verify and submit the draft. No cross-chat delivery or read receipt is claimed. Live host availability of the entrypoint and draft still needs to be tested. The Global panel cannot impersonate a worker. Full mailbox with persistent delivery/read acknowledgments and deep-link routing are subsequent work.

## Global Studio workspace

The global `team.status` entrypoint now opens the workspace directly when a team is selected. Its catalog groups authorized teams by actual project; switching to another joined mission rechecks authorization with the dashboard call. Unjoined teams still use the existing explicit resume approval path. The current mission's sidebar identifies assigned agents and tasks; the center retains session activity, result, files and notes, with visible tabs and split comparison. Legacy task management and review remain reachable. This increment does not import native transcripts, add an inference runtime or auto-send to other chats. The real host is still the acceptance target; browser CI exercises the sandbox bridge.

## Responsive Studio acceptance

The desktop layout keeps the project/agent rail left of the editor at 520 CSS pixels and above. Smaller widths default to the editor with an explicit project drawer; opening the drawer does not push the editor below it. Worker groups use the exact member name as the grouping key (only the display label strips the native invitation suffix), and tasks remain individually selectable. No inferred model activity or fake conversation history. Browser tests assert bounding-box placement, editor position and sidebar proportion at 520, 600, 700, 820 and 1360 CSS px, and the compact drawer at 390 px. These checks are structural, not a guarantee of visual parity with Orca; real ChatGPT host feedback remains necessary.

## Task instruction mailbox

Coordinator instructions are stored separately from team-wide notes. A send requires a claimed task, its exact current owner, and an idempotency key. Only the coordinator and addressed conversation can read its receipt; other workers get no entries. Acknowledgment is explicit, recipient-only, and means receipt rather than execution. Transfer, release or submission closes the old instruction delivery; a replacement never inherits instructions addressed to the previous owner. The coordinator can inspect the history and reissue an appropriate instruction. The limit is 32 instructions per task, 2,000 characters each. Opening/polling the widget does not acknowledge, send, or wake a native conversation. The Session and Instructions views expose actual queue and acknowledgment states. Agents can use mailbox_list and mailbox_ack through team.control, or acknowledge via the widget. No automatic chat wake or native transcript access is claimed.

A successful guarded project tool call now appends a short text-only notification if the current authorized worker has pending instructions. The original structured response is untouched; the text does not include instruction content. This helps an already-active agent discover changes on its next tool call, not between calls or while the native conversation is inactive. It does not acknowledge the message or grant permission. Restart and transfer receipts are covered by the persistent SQLite fixture.

## Central changes editor

Reference reviewed at Orca commit 419b7ded22b81eec44ac735fdd7b4363ea72d47f: CombinedDiffViewer.tsx, browse-files/combined-diff-file-tree-row.tsx (24px tree rows), load-sections/fetch-combined-diff-section.ts (on-demand, reject stale operations), diff/monaco-view/DiffViewer.tsx (Monaco, line numbers and large-file fallback), review-controls/combined-diff-toolbar.tsx. Rootbound independently implements a compact read-only central Changes tab rather than embedding Monaco. Git comparisons use committed base → pinned HEAD; uncommitted changes are explicitly excluded. File selection is validated against actual changed paths and uses literal Git pathspecs. Snapshot comparisons use complete UTF-8 previews, bounded line LCS (800 lines per side), and fall back to excerpts for large/binary/truncated/unavailable text. No write, staging, commit, revert, automatic application, or native chat wake. Existing integration/review gates remain. Inline diff comments, side-by-side mode and working-tree Git changes are future work.

### Line review instructions

The Changes editor can queue a comment on a visible original or proposed line of an active assigned write task. The coordinator explicitly confirms the recipient and text. The server re-inspects the authorized file, verifies its comparison fingerprint, line, and (for Git) committed HEAD, and uses the existing addressed mailbox. The anchor and comment are persisted in the instruction text, and exact matching comparisons show the message and receipt inline. Changed comparisons keep their old comments in Instructions rather than silently moving them to different lines. Submitted tasks cannot receive new mailbox instructions; incomplete diffs cannot be annotated. No file write, model turn, or automatic conversation wake occurs. The existing per-task history limit and receipt semantics apply.

### Live Changes

The Git Changes editor offers Working tree (task base to the effective checkout, including staged and unstaged modifications and non-ignored untracked files) and Commits (task base to committed HEAD). These are separate comparisons; a staged version overwritten in the checkout is not shown as a third independent state. Active Git tasks default to Working tree. Optional auto-refresh runs only while the Changes tab is selected, the widget is visible and the active task is claimed; it pauses while writing or editing a form and stops on inspection errors. A refresh reloads the selected file when it still appears in the list. Git inspection does not stage, commit, or merge. Untracked directories, links and ambiguous index/checkout paths cannot be previewed; ignored files are excluded, and dirty nested submodules are not inspected. Each line instruction includes the comparison mode and exact fingerprint; reinspection rejects stale anchors. The existing snapshot workspace and committed evidence used for integration are unchanged. This is bounded polling, not a filesystem event stream or a guarantee of an atomic whole-workspace snapshot.
