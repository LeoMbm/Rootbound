# Native Agent Launcher (experimental)

The launcher uses the official [OpenAI MCP extensions specification](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#ui-message-extensions). It never requests a model directly, uses credentials, drives the browser DOM or invokes a private ChatGPT API. Native Chat and Teams Performance V2 remain model-free on the Rootbound side.

## Model choice

Rootbound does not impose Instant or select a specific GPT model. The documented message extension has no model or reasoning-effort field. **Launch agent / Launch selected** requests a new conversation and sends the exact invitation using the host's available default. **Choose model in draft** opens an editable draft with the exact same invitation, without sending it. Select any model or reasoning effort offered by your ChatGPT account and then send. Draft launch is single-task only. Model availability, quotas and actual generation are governed by ChatGPT, not Rootbound. We do not claim unlimited usage or automatic per-agent model selection.

## Usage and lab

1. In a saved, scoped Rootbound connection in ChatGPT Desktop, create a disposable Teams team containing one read-only task. Open its Control Center and choose Launch agents.
2. Confirm that native messaging is advertised. Click Launch agent. Verify that a separate conversation receives the exact invitation and calls Rootbound team.join with the matching launchId and taskId. A host acknowledgement alone is not a pass.
3. Verify that the worker claims and submits, with no writes to the original project. Test a new single-task draft, choose a different available ChatGPT model or reasoning effort, send and verify its separate claim.
4. Create an independent team with four comparable read-only tasks. Select up to four and click Launch selected. Verify four separate actual claims and results, with no duplicates. Compare Performance Inspector metrics and observed time. Verify whether background conversations continue to work on that client.
5. Interrupt a launch or close the widget. Reopen team status from the original leader conversation. Reserved invitations survive. Recover the exact invitation, or invalidate the old one after checking the original draft/chat. Do not retry blindly.
6. Verify classic web/unsupported hosts expose manual invitations rather than invoking a host message. A host may advertise the extension while rejecting a particular target/send combination; Rootbound stops the batch on the first ambiguous response.

The launcher sends up to four host requests sequentially per explicit click. It does not open four browser tabs itself, guarantee the widget stays alive during navigation, start models in the background, or guarantee simultaneous generations. Only actual worker claims establish that tasks started. The live Desktop acceptance lab is required before promotion from experimental.

## Persistent state and recovery

Every task has at most one current launch record in the existing Teams SQLite database, with a unique launchId, provider ID, delivery mode, attempt counter, worker name, hashed worker session and timestamps. Only a leader with current project access may prepare or invalidate an invitation. Preparation reserves an unassigned pending task whose dependencies are satisfied; the same task cannot be reserved twice. It does not grant filesystem access. An app-only tool records delivery receipts; these are not trusted evidence of model execution. The invite is correlated to the first actual worker conversation in the same scope using existing session metadata. The launchId is a correlation identifier, not authentication.

States:
- dispatching: reservation persisted before the host request; delivery unknown after interruption.
- sent / draft: host acknowledged the request, not the worker's execution.
- uncertain: timeout/rejection or ambiguous host response. Never automatically resend.
- joined: actual worker handshake, exclusive task assignment; provisioning may still fail.
- claimed: actual task claim and existing workspace authorization completed.
- cancelled: invitation invalidated; late old launchId cannot claim a task.

When the worker has joined, prefer recovering provisioning in that same conversation. If it is lost, the leader can explicitly invalidate an unclaimed joined reservation (not while the task is provisioning or the worker owns active work); the pending assignment is released, any workspace is retained, and late claims using the old launchId are refused. Existing task release, leave, handoff and review mechanisms remain applicable. To retry an unresolved attempt, explicitly invalidate it, then create a fresh invitation; the old token is rejected. Cancellation does not delete a ChatGPT conversation or stop its generation. Team dependencies, ownership, permissions and workspace cleanup are not changed by delivery acknowledgements. Existing manual joins remain supported when no active launch reservation prevents the claim.

The Control Center advertises a global entrypoint through documented tool metadata. It may appear in supported host navigation. The entrypoint accepts empty arguments and lists authorized teams. It does not impersonate a leader in a different thread. A separate conversation must explicitly resume coordination using the locally approved recovery flow below. No raw conversation IDs are stored, and reopening an arbitrary host thread is not claimed.

## Future autonomous provider

The launch provider boundary is in src/team-launch-provider.mjs. The persisted provider ID, mode, correlation ID, task identity and receipt/handshake separation are shared lifecycle concepts. Native delivery runs only in the authorized widget via the host message extension. A future autonomous provider would implement its own consent, model discovery/selection, authentication, process lifecycle, usage accounting and worker identity adapter, then reuse the existing scheduler, task ownership, review and workspace isolation. It must not simulate ChatGPT metadata or bypass the existing authority checks. No autonomous provider, OAuth flow, model transport, placeholder model list or hidden background execution is implemented or exposed in this release.

## Tests

Run npm run test:teams:launcher for SQLite restart/receipt/race/recovery tests. The existing SDK tool test covers the actual MCP schema, app-only visibility, wrong scope/leader, concurrent native join and claimed dashboard delta. Chromium exercises the actual widget in an isolated iframe with a simulated host: four direct sends, editable draft with no model restriction, rejection/stop/recovery, unsupported-host manual fallback. Tests do not send real ChatGPT messages. The live host lab is distinct from CI.

## Agent Experience P0

The launcher now persists the selected ordered batch in SQLite. A widget interruption leaves the unsent portion ready to resume; a prepared but unacknowledged invitation blocks the queue until it is reconciled. The explicit resume action never repeats an existing launch. Unsent tasks are planned, not exclusively reserved until dispatch; if a task is taken by an existing worker before its turn, it is skipped with a reason. Discarding a queue affects only unsent entries. A paused queue is not an autonomous job. Launch diagnostics identify timeout/rejection/interruption without persisting raw host errors.

Launcher Lab creates isolated 1- or 4-task read-only diagnostic teams on an already authorized project. Project tools are refused during the diagnostic task; the handshake and submission are actual Teams state. Reported launch-to-claim timings include host/model/transport latency, not proof of overlapping model generation. Use the Teams navigation to return to the original team.

Agent Inbox derives unresolved items from current task state. Agent Monitor shows observed operation/task events and claim timings, not live model-thinking status. Agent Library contains six built-in profiles and editable custom profiles; mode must match existing task permissions, and applying a profile freezes its version in the task. Skills are references to the worker's available skill catalog: the invitation guides the worker to existing authorized skill discovery/read tools. A label does not install a skill, guarantee its existence, or grant extra privileges. Saved teams contain task structure, briefs, criteria, profile snapshots and dependencies (maximum 16 tasks); instantiation remaps dependencies to new IDs without copying files, results or old ownership. Profiles and templates are scoped to the saved connection and subject. Recheck project-specific briefs before reusing a saved team on another authorized project. Nothing selects a model automatically or introduces an autonomous runtime.

## Studio design refresh

The Control Center is organized into four primary areas: Agents (search, status filter, compact list or status board), Inbox, Review and Library. Activity, Members, Dependencies, Resources and Launcher Lab live under More. The inspector is a side rail at wide widths and a focused screen with a back action at compact widths. The host-provided theme selects light/dark semantic tokens; all visuals and icons are packaged locally. The UI distinguishes assigned tasks from actually observed tool activity, host delivery acknowledgement from confirmed worker joins, and submitted work from accepted results.

Agent rows and filter inputs retain their DOM identity across ordinary dashboard updates. Navigation and summary counts update independently. Open evidence/profile editors retain their draft values; permission revocation clears affected data. The board is a read-only status representation, not a drag-and-drop mechanism for changing task state. Existing approval, integration, recovery, model choice, and native messaging semantics remain unchanged.

The Chromium suite includes 1360px, 820px, 390px and 320px widths, both themes, list/board filters, stable row identity on delta refresh, responsive inspector navigation, and screenshots of the agent, inbox, library, launcher and mini views. CI publishes screenshots as the rootbound-studio-visuals artifact. This validates the widget in a simulated MCP host; actual ChatGPT Desktop rendering remains a separate acceptance check.


## Live Workbench (first integration)

Open **Agents → Workbench** in the existing Teams Control Center. This is the live implementation of the graphite V2.2 design study; the standalone design-lab HTML remains a simulation and the original list/board is still available through Agents.

- Workspace search, task tabs, activity/result/file evidence views and comparison panes are populated from the authorized team dashboard and task inspection. No private ChatGPT transcript, arbitrary project file browser, or model-thinking telemetry is exposed. Activity is bounded to the recent observed team events.
- The active task shares the existing inspector and its evidence verification, assignment, blocker, review and integration actions. The comparison pane retrieves authorized task detail separately; open it as the active workspace to perform reviews and inspect changes.
- Team notes use the actual team.messages tool, with the task title as context. They are shared with the team, not privately sent to an agent, and do not wake inactive conversations. Drafts are local to the current widget session, independent by task, not persisted on disk. On an ambiguous publication failure the draft remains; check the shared event log before retrying.
- Search keyboard shortcut is Ctrl/Cmd+K; Ctrl/Cmd+Enter publishes a note. Split panes stack at compact widths. The host chooses the color scheme; the widget does not impersonate a desktop host.
- The launch button routes through the existing native invitation queue and preserves the exact claim and launchId protections. Existing Inbox, Review, Library and Resources remain available. No backend contract changes or autonomous model execution.
- Browser tests exercise the real SQLite-backed fixtures through the MCP host bridge, including task switching, note publication, evidence verification, comparison, and revoked workspace access. Live ChatGPT Desktop/Web capability and rendering still need a separate acceptance check.

## Resume an existing named team

Ask Rootbound to list teams using \`team.status\`, or find an exact name with \`team.status {teamName}\`. The name is unique within the current saved connection and ChatGPT subject. An unjoined conversation sees the matching list entry, not its private task details. Search the team list in the Control Center, then choose Resume.

1. \`team.control {action:"request_resume",teamId}\` creates a request bound to this exact conversation, current coordinator, connection, and team. Requests expire after ten minutes.
2. Run the returned \`rootbound teams approve-resume REQUEST_ID\` command yourself in your local Terminal. Do not ask a remote agent to approve its own request.
3. Choose Open after approval, or invoke \`team.control {action:"resume",teamId,requestId}\` from the requesting chat. Then open \`team.status\` by name or ID.

This transfers the single active coordinator role transactionally; the old chat loses team membership. Existing workers, task IDs, workspace grants, submissions, evidence, profiles, invitations, launch queues and historical event actors are retained. The former coordinator can request a new transfer from their old chat. Worker conversations (including those that left a team) cannot use this flow. The local operator can only approve requests on the selected saved connection with a currently trusted, granted project. The request ID is not a bearer credential; approval and the matching hashed session are both required. Concurrent coordination requests may require a retry, without repeating local approval. A name change uses \`team.control {action:"rename",teamId,name}\` and is leader-only. No schema change to existing task ownership, no new model-visible tool name, and no new project authorization is introduced.

## Mission orchestration V1 (experimental)

Create a new empty team with team.create, then use team.control action mission_plan with objective, parallelism (1–4), and 1–16 tasks. Each task has a unique key, title, brief, mode, criteria, deps (other task keys, including forward references), and priority (0–100; higher first). The plan is inserted atomically using the existing task DAG. Identical retries return the same task IDs; different plans require a new team. Existing teams and tasks are not migrated into missions. The plan is immutable in V1; ordinary additional tasks are not included in its progress.

Use team.control mission_status or the launcher Mission panel. Launch next wave is an explicit user click; an app-only action calculates and persists the next wave in the same SQLite transaction as the existing launch queue. Existing ready/reconcile queues must be resumed or resolved. Parallelism counts claimed tasks, assigned pending tasks, and reserved pending invitations across the team. This is a conservative planning limit for mission launches, not a global concurrency cap on manual launch actions or model generations. Higher priority wins among ready tasks. The planner is derived from persistent task state at read/dispatch, not a periodic model heartbeat. Existing task acceptance and workspace integration gates remain required; submitted is not accepted. The worker invitation instructs workers to read direct accepted prerequisite reports through team.inspect, which retains workspace access checks. An inaccessible report is a blocker, not implicit authorization. Manual invitations and normal Teams remain compatible.

No background model start, automatic review, wake-up of old conversations, autonomous engine, automatic merge, or indefinite unattended execution. A mission needs another click after each wave and coordinator review. The previous native 4-worker live test does not prove this new multi-wave path. Run npm run test:teams:mission and test the multi-wave read-only mission on ChatGPT Desktop before trying writes.
