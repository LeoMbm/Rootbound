# Automatic Teams workspaces

## Quick start

Connect an existing local directory once using the normal Rootbound connection flow if not already connected. It may be a Git repository, an uncommitted project or an ordinary directory.

```sh
rootbound stop
rootbound teams enable /path/to/project
rootbound start /path/to/project
```

Refresh the ChatGPT MCP connection once. The permission is persistent; future starts do not require environment variables or another approval for every worker. `rootbound teams status` lists the local policies and retained workspaces. Only a saved, scoped connection and an existing trusted project are eligible. The CLI grants consent for that specific project, connection and private sibling workspace directory. It does not initialize Git in the original project.

Ask ChatGPT to create a team and independent tasks with briefs and acceptance criteria. `team.create` accepts up to 16 initial tasks atomically. Use **Invite workers** in the Control Center to copy a short exact-ID invitation for each task into a new conversation. The worker claims its assignment and the runtime provisions its workspace automatically on demand. No workspace paths, branch names or Git commands are needed. Read-only tasks use the original project without creating another checkout.

## Isolation selection

Automatic writes use a Git-independent file snapshot for both Git and non-Git projects. This avoids requiring a clean HEAD or a worker commit; the source's Git metadata and history are never copied. If the original is a Git repository, applied files appear as ordinary working-tree changes and the user may commit them normally. The existing explicit isolated Git, sparse and full-worktree modes remain available for Git-specific workflows.

Native strict APFS Copy-on-Write is preferred on macOS, with no silent physical-copy fallback. The destination is a private sibling directory on the same volume. Other supported clone-capable filesystems are tried through the strict clone backend. To explicitly permit bounded physical copies if clone support is unavailable:

```sh
rootbound teams enable /path/to/project --allow-copy
```

Default admission limits: 4 GiB logical bytes per snapshot, 16 GiB across retained managed workspaces per project/connection, 8 workspaces, 30,000 directory entries and 256 MiB per file. These are not filesystem quotas. The total budget admits initial logical snapshot sizes (interrupted allocations reserve their limit), not growth in active workspaces or unique APFS physical allocation. Active workspaces are not rehashed during another worker's claim. Adjust local limits or exclude additional directories if needed:

```sh
rootbound teams enable /path/to/project --max-gb=8 --max-total-gb=32 --max-workspaces=4 --exclude=assets/generated --keep-workspaces
```

The snapshot engine includes ordinary project files, including uncommitted changes. It excludes Git metadata, common dependency/build/cache folders, common credential file names and symlinks. It applies root and nested `.gitignore` rules, preserving tracked files in Git projects unless a native or explicit Rootbound exclusion applies. `.rootboundignore` in the root supports Git-style patterns even in a plain folder. The matcher uses a pinned `ignore` dependency. Global Git excludes and `.git/info/exclude` are not currently imported. Secret discovery is not guaranteed; explicitly exclude sensitive files and large project-specific outputs. Excluded paths are reported (bounded preview). The rule contents, tracked-file inventory and local snapshot limits are captured and retained with each workspace. Modifying `.gitignore`, `.rootboundignore` or project settings later cannot hide existing submitted changes. Existing legacy workspaces keep their prior recorded local limits when settings are next updated; exclusions changed before this upgrade cannot be reconstructed. Empty directories and symlink contents are not replicated. Symlinks created by workers in the managed file set are refused during submission rather than interpreted as deletions. The file-snapshot workflow does not automatically install dependencies.

## Live projects and provisioning diagnostics

A verified per-file snapshot is allowed to outlive its source version. Rootbound hashes the initial inventory and verifies cloned content against that manifest; it no longer rehashes the entire original after successful cloning. Newly created source files after the capture do not invalidate a workspace. Any relevant source path changed before integration still triggers the existing conflict guard. This is not a filesystem-wide atomic snapshot.

A real capture divergence is retried up to three times. No unstable business file is silently dropped. The dashboard shows queued, preparing, retrying and failed states independently of task ownership, with observed relative paths when available. It retains failed diagnostics even if the partial workspace was removed. The same worker can retry its exact task; the leader cannot impersonate or wake it. Provisioning is still serialized under the runtime mutation lock.

For volatile project artifacts, explicitly configure the exclusion for future snapshots:

```sh
rootbound teams enable /path/to/project --exclude=.caseclosed-qa
```

Repeated enable calls preserve prior preferences and append exclusions. To authorize leader UI changes to future exclusions, opt in locally with `--allow-ui-exclusions`; revoke this option with `--deny-ui-exclusions`. In the updated runtime, those changes are live and do not alter existing workspaces. The UI never automatically approves an exclusion or grants new project access. Replacing the installed runtime itself requires a restart, so allow active tasks to reach a safe stopping point first.

## Review and integration

A worker edits only the assigned workspace, reports acceptance evidence and calls `team.submit`. Rootbound computes the SHA-256 manifest digest rather than asking the model for a commit. The leader verifies criteria and opens **Inspect file changes**. The preview lists additions, modifications, deletions and any source conflicts; select an individual file for a bounded original/proposed text preview.

**Integrate reviewed files** is an explicit user-confirmed action. It checks the submitted digest and rejects any changed original path that no longer matches the baseline. All overwritten/deleted file bytes are backed up before applying changes; an intent journal is persisted before each file mutation. Existing files are replaced via staged rename; new files use atomic exclusive creation of a staged inode. No automatic integration of unreviewed output occurs. A file-count limit of 1,000 changes per integration applies; large previews must be reviewed separately. External applications must not concurrently edit the same paths during integration. The process is file-atomic with recoverable journaled rollback, not a filesystem-wide atomic transaction. Directory creation and empty directories are not rolled back; file bytes and recorded permission modes are.

After integration, the leader accepts the task. The engine verifies that the applied content still matches the receipt. By default it revokes the worker workspace connection grant and exact-root trust and removes only an unchanged, accepted workspace containing no excluded extra files. If uncertain, it retains the workspace and returns the reason. Backups and journals remain in private Rootbound state. `--keep-workspaces` disables automatic removal.

Before acceptance, the leader can roll back via the widget. With the runtime stopped, local recovery is available:

```sh
rootbound stop
rootbound teams recover TASK_ID --rollback
rootbound teams recover TASK_ID --retry
```

Retry resets only an unused reservation with no actual workspace directory. Rollback restores matching original file versions, refuses unrelated subsequent changes and never deletes retained backup records. An already accepted task requires the explicit `--rollback-accepted` flag. Its acceptance is invalidated and pending dependents remain blocked; recovery is refused if dependent work already started. A partially registered or unexpectedly changed workspace is retained for local inspection, never forcibly erased.

To disable automation:

```sh
rootbound teams disable /path/to/project
```

This disables provisioning/integration and revokes managed workspace connection grants. Files, journals and local trust records are retained. Stop Rootbound to terminate ongoing commands. A manually revoked workspace is never silently reauthorized.

## Boundaries and validation

The local CLI consent is the authorization for the narrowly scoped model-free runtime provisioning and integration service. Each managed root is registered exactly, and actual worker filesystem operations still use the existing Codex sandbox. The service never initializes Git or executes worker commands outside that sandbox. The same-account team/task guard is not a security boundary against a malicious local process or arbitrary untrusted project code.

Tests cover manifest hashing and excluded files, strict-clone failure and explicit fallback, conflicts, rollback, SDK session separation, automatic registration and connection grants, concurrent task claims, review gating, retained backups and cleanup. The Apple Silicon CI smoke test exercises native Gitless CoW and actual model-free sandbox write denial. The Chromium suite checks invitation and review interactions with a simulated host. The real ChatGPT tunnel must still be tested for model and widget session/subject metadata, UI bridge support and end-to-end provisioning on the user's actual filesystem.
