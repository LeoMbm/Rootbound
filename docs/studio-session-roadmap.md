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
