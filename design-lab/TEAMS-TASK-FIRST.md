# Teams — task-first redesign

Base: design/studio-lab at 1d2bae9db729e909fd2d321d0c9c0031fe2283ff. The live widget is modified, not the simulated design lab. No runtime, permissions, storage, launch, integration, or MCP protocol changes.

## Interaction decisions

- Tasks (formerly Agents) is the task list; Agents (formerly Members) is the actual member directory. Task view is the focused reading/comparison mode. The original task list, board, inbox, library and diagnostics are retained.
- One labelled navigation row in Task view, one task shelf with readable names and actual status text, no duplicate title or metrics. Details are closed initially. Horizontal tabs appear only in split view. Existing selection and note drafts remain scoped to tasks.
- Submitted and accepted tasks open the Result tab by default; active or unassigned tasks open Activity. Explicit user tab choices persist.
- Review controls appear beside the result for coordinators. Approval remains gated on verified criteria and managed integration; the existing backend review call, confirmation, and authorization remain unchanged. Git changes still require the existing merge policy. Secondary comparison offers review navigation, not direct mutation.
- Posting a note uses team.messages, not a model turn. Do not promise to wake or message an inactive ChatGPT conversation.
- No fake transcripts, ungrounded activity, or upstream assets. Model-free authority and access revocation remain unchanged.

## Research references

Orca: https://orca.dev/ and https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/agents-sessions.mdx — tasks/workspaces with contextual activity.
cmux: https://github.com/manaflow-ai/cmux — compact workspace navigation and actionable notifications.
Vibe Kanban: https://github.com/BloopAI/vibe-kanban/blob/main/docs/reviewing-code.mdx — review results and changes in context.
Firetower: see AGENT-WORKBENCH.md for the previous source review and license notes.

This iteration adapts these interaction patterns, not their UI code. It intentionally retains the existing review and launch authority boundary. The browser suite tests real SQLite fixtures via the MCP bridge and captures desktop/compact screenshots. Actual ChatGPT-host visual validation is still required.

## Agent Experience

Document-first result with DOM-only Markdown subset (headings, emphasis, flat lists, checklists, code, tables, quotes, HTTP(S) links). No raw HTML, embedded media, or executable links. Old P0/P1/P2 labels gain paragraph breaks without rewriting content. New invitation prompts encourage structured findings and honest test limitations. Activity and team-wide Notes are separate views. Criteria and review controls sit after the report; existing review forms and authority checks remain in the details panel. Single-task reading uses the page scroll rather than a fixed nested viewport. Split view retains independent scrolling. No claim that observed activity is a conversation transcript.
