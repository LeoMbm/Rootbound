# Rootbound Studio — session ownership and capability plan

## Decision

Keep Native Chat and the validated mission/claim/review/recovery engine. Do not copy Orca's UI before establishing the execution contract. Orca owns its agent sessions; a ChatGPT MCP iframe does not own ChatGPT conversations.

### Native Chat (implemented increment)

- The Session view combines the actual task brief, recent recorded tool events, current tool operation, latest submitted report and review controls. It is not a full transcript and does not stream reasoning or assistant text. Polling remains the existing dashboard refresh (5s while working, 15s otherwise).
- The coordinator can link a private https://chatgpt.com/c/<uuid> URL supplied by the user to the task's current member. Links follow the member on transfer/reuse, persist in SQLite, and are hidden from worker dashboards. A link is a navigation bookmark, not proof of chat ownership or authorization. The user must verify it is the correct chat. No share links, arbitrary origins or credential-bearing URLs. Links can be removed. Open chat asks the host to open the permalink; if unsupported, the user can copy it from Edit chat link. This does not start a turn. Copy resume instruction explicitly supports a manual follow-up.
- Existing Result, Activity, Files, Notes, review gates, launcher and isolation remain. Mission teams default to Session. Existing project authorization checks still apply.

### Managed sessions (proposed, not implemented)

Official documentation: https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server and https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt . Eligible open-source/personal apps can use separately consented ChatGPT plan usage. This is NOT a bridge into existing ChatGPT consumer chats. The authorization is distinct from identity-only OAuth; eligibility, model access and limits must be tested with actual completed inference. No token extraction from the installed ChatGPT or Codex app, private endpoints, cookie reuse, or background UI automation.

Rootbound already has src/codex-app-server-client.mjs; the existing authority executor is model-free. Do not turn that executor into a model process. Add a separate, opt-in adapter only after a local proof:
1. Explicit local user sign-in using the official supported flow. Separate process and credential store, no tokens in MCP, browser UI, logs or SQLite.
2. Start a dedicated read-only disposable workspace thread; persist the returned thread ID scoped to project/member. Start a harmless turn, display actual item/agentMessage/delta, wait for turn/completed status completed. Model discovery alone does not establish entitlement.
3. Restart the adapter, resume exactly that thread, read its available history, send a second turn and correlate notifications by threadId and turnId. Reject stale or cross-thread events. Test failed/interrupted turn, quota and disconnect. No automatic replay of ambiguous sends.
4. Only then implement a durable journal, explicit dispatch/acknowledgement state, and direct follow-up in the Studio composer. Reuse existing ownership and integration gates; don't grant a managed agent implicit access to the main project or bypass sandbox/approval. Native Chat remains available. Do not label managed sessions as imported consumer ChatGPT conversations.

MCP extended message sending: https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#extended-message-sending — current or new conversation, not arbitrary existing conversation. No official full consumer-chat history/stream integration identified. See https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations for limitations (including hosted tools and background requests).

### Browser annotations

Already present as a separate companion (docs/rootbound-studio.md): local Playwright screenshots + DOM picker + SQLite notes, scoped project grants and authenticated loopback bridge. Verify the current companion on a disposable localhost page before integrating into the workspace. Reuse its selector, geometry, sanitized styles and screenshot rather than introducing a public localhost proxy. Existing widget sends feedback to current ChatGPT conversation, not a chosen existing agent. For managed sessions, attach a user-reviewed annotation to the exact authorized thread using the adapter. Require explicit selection and send, bound payload sizes, no secret-bearing page content or credential capture. No browser integration changes in this increment.

### Git and layout

Existing team.inspect(gitEvidence) and managed workspace preview are the source of truth. No fabricated file edits or diffs. Next visual increment: inline per-file diff and changed-files tab; test actual modified fixture, revocation and no-Git snapshot. Next navigation increment: project/mission/member tree with persisted tabs and split panes. Full Orca-style Studio is not complete.

References: https://github.com/stablyai/orca/tree/main/src/renderer/src/components/native-chat ; https://github.com/stablyai/orca/tree/main/src/shared/orchestration ; https://github.com/stablyai/orca/tree/main/src/main/browser . Independently implement the interactions; no wholesale copy of code.

## Local sign-in and session proof

An isolated macOS-only text lab is now available in [labs/studio-session-proof](../labs/studio-session-proof/README.md). It uses the official DevKit with OS credential encryption. Live inference is not yet validated. The proof checks new app-owned sessions, targeted messages, streamed response chunks and persisted completed history, without any production runtime change. It is not the proposed Codex App Server adapter, and does not provide project tools or access to existing ChatGPT conversations.
