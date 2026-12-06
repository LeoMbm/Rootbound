# Preview history

[Back to Rootbound](../README.md) · [Operator reference](operator-reference.md)

Historical release notes migrated from the former README. These describe the base runtime at the time of each preview; optional Teams, native launcher and design changes are documented separately. For current setup, follow the main README.

## What's new in 0.1.0-preview.6?

### Local MCP bridge

- Discover MCP servers already configured in Codex and inspect their tools through ChatGPT without starting a Codex model turn.
- Call only tools approved from the local interactive terminal. `rootbound mcp allow SERVER` approves the whole server (including future tools); `rootbound mcp allow SERVER TOOL` approves just one tool.
- `rootbound mcp deny SERVER TOOL` excludes an individual tool from a server-wide grant, while `rootbound mcp deny SERVER` revokes the entire server.
- Per-connection grants are stored privately, checked on each invocation, and migrated from older tool-only policies without broadening access.

### Since the previous tagged release

- Rootbound Studio can open a visual MCP App inside ChatGPT and use the local companion for annotation workflows.
- Runtime and tool performance improvements include recyclable App Server authority, faster repository searches, bounded long polling, and tighter command concurrency.

## Previously: 0.1.0-preview.4

`0.1.0-preview.4` hardens the managed ChatGPT tunnel/runtime boundary after real-world connector failures.

### Resilient managed tunnel runtime

- new Rootbound-managed profiles use loopback Streamable HTTP at `http://127.0.0.1:7690/mcp` between `tunnel-client` and Rootbound;
- existing managed stdio profiles remain supported and are not silently rewritten at startup;
- `tunnel-client` versions below `0.0.12` are refused, while `0.0.15+` is recommended;
- startup readiness is tracked separately from current tunnel liveness/readiness;
- `rootbound status` and `rootbound doctor` expose passive tunnel health observations without generating synthetic MCP traffic;
- the supervisor restarts a still-running tunnel only after repeated local health-server failures, avoiding restart loops on stale or externally degraded observations;
- the separately supervised HTTP MCP child is included in stop/recovery cleanup on macOS and Windows;
- installer failures now surface the exact required doctor checks that failed;
- legacy/default connections remain compatible and can be explicitly migrated to the HTTP profile through `rootbound connection repair <name>`.

The public MCP contract exposes **39 tools** on `rootbound-public-preview-v7`.

### Also retained from preview.3

`0.1.0-preview.3` removed Rootbound's one-active-project limitation without introducing one daemon or tunnel per repository.

### One runtime, several authorized projects

Connect each project once on the active Rootbound connection:

```sh
cd ~/Documents/Dev/project-a
rootbound connect .

cd ~/Documents/Dev/project-b
rootbound connect .
```

The healthy supervised runtime is reused. Each saved connection keeps its own project allowlist, and ChatGPT can discover the allowed projects with `codex.workspace_list`.

The project that bootstraps the runtime becomes its **anchor**, but the anchor is infrastructure state only. It is never a hidden “current project”. If several projects are available and a project-facing request is not safely scoped, Rootbound returns `PROJECT_SCOPE_REQUIRED` instead of guessing.

The public MCP contract is now **39 tools** on `rootbound-public-preview-v7`.

### Security and lifecycle guarantees

- project grants are isolated per saved connection;
- canonical path routing rejects cross-project and nested-project allowlist bypasses;
- commands, Git, edits, browser/context reads and continuity share the same central project-scope guard;
- long commands retain their durable `projectRef` / `cwd` identity;
- the detached Windows command worker independently revalidates connection scope before execution;
- connection switching validates the current runtime anchor on the target connection and can roll back transactionally on failure;
- `rootbound stop` and `rootbound stop --force` terminate the complete detached runtime process tree — supervisor, tunnel and MCP child — so stale MCP servers cannot survive a normal restart or upgrade;
- existing one-connection installs can migrate trusted registered projects to that single connection, but no implicit grant migration occurs once multiple saved connections exist.

See [`docs/multi-project-runtime.md`](multi-project-runtime.md) for routing, errors, retries, concurrency and the real-Mac acceptance test.

### Also retained from preview.2

Apple Silicon macOS can capability-probe a newly bundled, unknown Codex build before use instead of failing solely because its exact version string changed. Unknown builds are accepted for the current process only after the model-free App Server/permission probe succeeds; trust is never widened to a wildcard version range.

You can inspect that compatibility contract with:

```sh
npm run probe:codex -- --cwd /path/to/trusted/project
```

See [`docs/multi-connection.md`](multi-connection.md), [`docs/multi-project-runtime.md`](multi-project-runtime.md), and [`docs/continuity-runtime.md`](continuity-runtime.md) for the detailed runtime contracts.

---
