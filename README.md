<div align="center">

# Rootbound

**Your local codebase. ChatGPT as the coding agent.**

Build, inspect and test local projects from ChatGPT. Coordinate independent
conversations, review their work and recover interrupted development sessions.

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-25282c?style=flat-square)](LICENSE)
[![macOS: Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-25282c?style=flat-square&logo=apple)](#requirements)
[![Technical Preview](https://img.shields.io/badge/status-technical%20preview-25282c?style=flat-square)](#project-status)

[Quickstart](#quickstart) · [Teams](#teams) · [Architecture](#how-it-works) · [Documentation](#documentation) · [中文](README.zh-CN.md)

</div>

---

## Why Rootbound?

ChatGPT can reason about your code, but a normal conversation is not a local development environment. Rootbound bridges that gap through MCP: ChatGPT can inspect a real repository, edit files, run tests and read the results under your local Codex permission model.

Rootbound is the execution and coordination layer, not another coding model. Its public tools use model-free Codex App Server primitives rather than starting a second model turn.

| Capability | What you can do |
| :--- | :--- |
| **Local development** | Search, read, edit and test authorized projects directly from ChatGPT. |
| **Teams** | Divide work between conversations, review evidence and integrate isolated changes. |
| **Continuity** | Resume interrupted Codex work from local state and hand verified progress back. |
| **Visual feedback** | Inspect a local web application through the optional Studio companion. |
| **Context tools** | Retrieve targeted source context, structural candidates and approved MCP tools. |

## Quickstart

### Requirements

- Apple Silicon macOS, with Git and Node.js **22.13+**.
- A supported local [Codex](https://github.com/openai/codex) installation.
- OpenAI `tunnel-client` 0.0.12 or newer; **0.0.15+ is recommended**.
- Access to custom MCP app/connector actions in ChatGPT.

### 1. Install

To try this development branch:

```sh
git clone --branch design/studio-lab https://github.com/LeoMbm/Rootbound.git
cd Rootbound
sh ./bin/rootbound-install.sh
rootbound version
```

The installer stages the runtime in your user Library and links the CLI under `~/.local/bin`. Open a new terminal if the command is not yet on your PATH.

### 2. Connect a project

```sh
cd /path/to/your/project
rootbound connect .
```

The guided one-command setup handles project registration, exact-root trust, local permission approval, tunnel configuration and runtime startup. Connect another project the same way: one healthy runtime can serve multiple authorized workspaces, discoverable through `codex.workspace_list`.

### 3. Add Rootbound to ChatGPT

Create a custom MCP app/connector in ChatGPT with **Connection: Tunnel**. Select the tunnel belonging to the current Rootbound connection:

```sh
rootbound connection current
```

In a conversation with Rootbound available, try:

> List my authorized projects, open the project I select, and inspect its Git status.

Then ask it to locate a failing test, explain a component, or make a scoped change. ChatGPT decides the next steps; Rootbound executes the local operations.

```sh
rootbound status
rootbound self-test .
rootbound doctor "$PWD"
```

Refresh the ChatGPT connector after changing the installed tool surface. See the [operator reference](docs/operator-reference.md) for permissions, setup, upgrades and troubleshooting.

## Teams

**One project, multiple conversations, explicit ownership.**

Teams is an opt-in coordination system built into Rootbound. A leader defines tasks and acceptance criteria; workers claim individual assignments, share observations and submit evidence. Read-only workers inspect the original project. Write workers use separate authorized workspaces.

| Control Center | Purpose |
| :--- | :--- |
| **Agents** | Search assignments, inspect task ownership, dependencies and observed execution. |
| **Workbench** | Open task tabs, compare assignments, inspect results and evidence, publish team notes. |
| **Inbox** | Find blockers, launch issues and work needing a decision. |
| **Review** | Compare submitted changes, verify criteria and request corrections. |
| **Library** | Reuse instructional profiles and saved team structures. |

Reported evidence and verified evidence are separate states. A submitted task is not automatically accepted, and a delivery acknowledgement is not proof that a conversation has started.

### Enable Teams

For an already connected project:

```sh
rootbound stop
rootbound teams enable /path/to/project
rootbound start /path/to/project
```

Refresh the connector, then ask ChatGPT:

> Create a read-only architecture audit team for this project. Split the work into independent tasks with explicit acceptance criteria and open the Control Center.

Use the task invitations in separate conversations. On supported hosts, the **experimental native launcher** can request a new conversation or open an editable draft after a user action. Manual invitations remain available. The host chooses available models and generation behavior; Rootbound does not guarantee simultaneous generation or unlimited usage.

### Live Workbench

Open **Agents → Workbench** to work with task tabs, side-by-side comparisons, activity, results, file evidence and the existing review inspector. Notes are published to the team's shared log, not sent as private messages to another model. The Workbench uses actual authorized Teams data; it does not expose private ChatGPT transcripts or model-thinking telemetry.

The first live integration is part of this branch. Automated browser fixtures exercise the UI against Teams state; real ChatGPT host acceptance remains a separate check.

### Isolated work, deliberate review

Managed write tasks provision file snapshots on demand, including for non-Git directories. Strict filesystem cloning is preferred on macOS, with no silent physical-copy fallback. Snapshots exclude common dependency, build, credential and Git metadata paths; review exclusions before using sensitive projects.

The leader inspects submitted changes and evidence before explicit integration. The integration checks source drift against the captured baseline and keeps a recovery journal. Traditional isolated Git workspaces are also supported.

[Teams setup](docs/teams.md) · [Workspace isolation](docs/teams-automation.md) · [Control Center](docs/teams-control-center.md) · [Native launcher and Workbench](docs/teams-native-launcher.md#live-workbench-first-integration)

## More than a file bridge

### Continue interrupted work

Ask Rootbound to continue an authorized Codex task. It revalidates the project, thread and worktree, retrieves bounded saved context, and lets ChatGPT continue from the actual local state. A verified handoff can be injected into the original Codex thread without starting a model turn. Supported rescue mutations have conflict-aware rollback.

[Continuity and recovery](docs/continuity-runtime.md)

### Inspect a local application

Rootbound Studio provides visual feedback inside ChatGPT through a separately installed local companion. Open a loopback development page, select DOM elements, attach feedback and send it back to the conversation. The preview is image-based; it is not a general desktop automation interface or a second agent.

[Studio setup and limitations](docs/rootbound-studio.md)

### Retrieve useful context

Native exact reads and repository searches remain the default. Teams can optionally use:

| Engine | Role |
| :--- | :--- |
| **Context Mode** | Selective excerpts from large file pages through a disposable, isolated index. |
| **CodeGraph** | Candidate symbol locations, relationships and impact, gated by strict index readiness. |
| **RTK** | Explicitly lossy summaries of supported Git operations. |

These engines require local configuration; they are not bundled services. Context Mode capture additionally requires Node.js 24.15+, a reviewed pinned server and explicit grants. CodeGraph index preparation is a local operator action. Serena remains local-only pending runtime confinement validation.

Rootbound also exposes a separate bridge for explicitly approved tools from Codex-configured MCP servers. Tool grants are checked per call and do not themselves sandbox third-party servers. Active Teams tasks cannot use the generic bridge.

[Context providers and performance](docs/teams-performance.md) · [Local MCP permissions](docs/local-mcp.md)

## How it works

```mermaid
flowchart TD
    Chat["ChatGPT conversations"] <-->|MCP| Tunnel["OpenAI tunnel"]
    Tunnel <-->|Loopback transport| RB["Rootbound runtime"]
    RB <--> Scope["Project scope & task guards"]
    Scope <--> Authority["Codex App Server permissions"]
    Authority <--> Files["Authorized local projects"]
    RB <--> State["Local task, command & continuity state"]
    RB <--> UI["Teams & Studio MCP Apps"]
```

ChatGPT supplies reasoning. Rootbound routes requests, persists coordination state and manages local operations. Codex App Server remains the local execution authority.

The normal ChatGPT setup uses a managed tunnel with Streamable HTTP on loopback. Older managed STDIO profiles remain supported. A direct, tunnel-free ChatGPT Desktop installation is not documented as a validated workflow for this preview.

## Performance

Rootbound batches independent searches and file reads, reuses local authority clients, limits concurrent commands and separates compact context retrieval from exact evidence. The Teams Performance Inspector reports actual server-side operation timings and resource measurements, not estimated model progress.

Earlier four-worker Teams trials recorded 48.5 seconds for a batched workflow versus 133.0 seconds for the initial workflow. A later balanced-context trial reduced delivered page bytes by 81.8% across four successful captures. These are workload-specific observations on earlier builds, not promises of end-to-end speed or token savings.

[Measured trials and limitations](docs/teams-trials.md) · [Benchmark methodology](docs/teams-performance.md) · [Runtime performance](docs/performance.md)

## Security

Rootbound is designed to fail closed, not to give the model unrestricted access to your computer.

- Explicit exact-root trust and per-connection project grants.
- Project-facing requests are scope-checked; ambiguous multi-project requests return `PROJECT_SCOPE_REQUIRED`.
- Codex permission profiles enforce local execution authority. The approved runtime-only named profile can write inside the authorized workspace, including Git metadata, and permits outbound network access.
- Sensitive-path filtering, bounded output and diagnostic redaction reduce accidental exposure; they are not complete secret discovery or content sanitization.
- Teams applies assignment guards, isolated write workspaces and explicit review/integration. Read-only reports do not reserve a conversation indefinitely after submission.
- No public Rootbound tool starts a Codex model turn. ChatGPT usage limits still apply.

Read [SECURITY.md](SECURITY.md) before approving access. Third-party MCP tools and configured executables have their own trust boundaries.

## Documentation

| Guide | Contents |
| :--- | :--- |
| [Operator reference](docs/operator-reference.md) | Detailed installation, everyday CLI, tool reference, persistence, troubleshooting and manual setup. |
| [Multi-project runtime](docs/multi-project-runtime.md) · [Connections](docs/multi-connection.md) | Workspace routing, saved connections and runtime lifecycle. |
| [Teams](docs/teams.md) · [Automatic workspaces](docs/teams-automation.md) | Roles, task ownership, snapshot policies and integration. |
| [Control Center](docs/teams-control-center.md) · [Native launcher](docs/teams-native-launcher.md) | Agent supervision, launch recovery, Workbench, profiles and saved teams. |
| [Continuity](docs/continuity-runtime.md) · [Studio](docs/rootbound-studio.md) | Resume interrupted work and collect visual feedback. |
| [Local MCP](docs/local-mcp.md) · [Performance](docs/performance.md) | Tool grants, execution measurements and limitations. |
| [Teams performance](docs/teams-performance.md) · [Preview history](docs/preview-history.md) | Context experiments, benchmarks and previous release changes. |

## Project status

**Apple Silicon macOS Technical Preview** · Current preview: **0.1.0-preview.6**

Windows support is implemented in parts of the codebase but is **not part of this public preview yet**. Teams, native launching and external context providers are experimental. Host message support and session metadata must be available for the relevant Teams features.

The base contract exposes 39 public tools on `rootbound-public-preview-v7`; enabling Teams adds 17 tools, including app-only operations. See the [base surface contract](src/surface-contracts.mjs) and [Teams registrations](src/team-tools.mjs).

This branch contains the live Control Center/Workbench integration and a separate [Design Lab](design-lab/README.md). The standalone [Agent Workbench V2](design-lab/AGENT-WORKBENCH.md) HTML is a browser-only prototype with simulated data, not a released desktop IDE or an autonomous agent runtime.

## Development

```sh
npm ci
npm run check:syntax
npm run test:contract
npm run validate:release
```

Use the [V5 acceptance plan](docs/plans/rootbound-v5.md), [platform validation guide](docs/multi-project-runtime.md) and [native launcher acceptance lab](docs/teams-native-launcher.md) for release gates. Automated fixture tests do not replace real host validation.

## License

[Apache-2.0](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Rootbound is an independent project. It is not an OpenAI product and does not imply OpenAI endorsement.

Thanks to [@liyana31811](https://github.com/liyana31811), creator of [Codexless](https://github.com/liyana31811/Codexless), for early inspiration.
