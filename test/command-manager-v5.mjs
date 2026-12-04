import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCommandScheduler } from "../src/team-scheduler.mjs";
import { createCommandManager } from "../src/command-manager.mjs";
import { resolveRootboundPaths } from "../src/state-paths.mjs";
import { openStateStore } from "../src/state-store.mjs";

const root = await mkdtemp(path.join(os.tmpdir(), "rootbound-command-manager-"));
const projectRoot = path.join(root, "project");
await mkdir(projectRoot);
const paths = resolveRootboundPaths({ env: { ROOTBOUND_HOME: path.join(root, "home") } });
const store = await openStateStore({ paths });
let clock = 1_000;
let resolveResult;
const resultPromise = new Promise((resolve) => { resolveResult = resolve; });
let writeCall = null;
let terminateCalls = 0;
let closeCalls = 0;
let emitOutput = null;

const sessionFactory = async ({ processId, onOutput }) => {
  emitOutput = (stream, text) => onOutput({ stream, data: Buffer.from(text) });
  onOutput({ stream: "stdout", data: Buffer.from("hello ") });
  onOutput({ stream: "stderr", data: Buffer.from("warn\n") });
  return {
    processId,
    result: resultPromise,
    async write(payload) { writeCall = payload; return { processId, writtenBytes: payload.data?.length ?? 0, closeStdin: payload.closeStdin }; },
    async terminate() { terminateCalls += 1; return { processId, terminated: true }; },
    async close() { closeCalls += 1; },
  };
};

const scheduler=createCommandScheduler({concurrency:1,queueLimit:4,reserveRead:1});
const manager = createCommandManager({
  executionScheduler:scheduler,
  store,
  continuityState: null,
  authorityExecutor: { resolveAuthority() { throw new Error("sessionFactory stub should own authority resolution"); } },
  codexBin: "/usr/bin/codex",
  packageRoot: root,
  env: { ROOTBOUND_HOME: paths.root },
  platform: "darwin",
  now: () => ++clock,
  sessionFactory,
});

try {
  const started = await manager.start({ command: ["echo", "hello"], cwd: projectRoot, access: "readOnly", timeoutMs: 10_000 });
  assert.match(started.commandId, /^command_[0-9a-f-]{36}$/i);
  assert.equal(started.status, "running");
  assert.equal(started.mode, "streaming");
  assert.equal(started.interactive, true);
  assert.equal(scheduler.snapshot().longActive,1);
  const inspection=await scheduler.acquire({kind:"read",key:"other"});assert.equal(scheduler.snapshot().reservedReads,1);inspection();

  const first = manager.poll(started.commandId, { cursor: 0, limit: 10 });
  assert.equal(first.status, "running");
  assert.deepEqual(first.chunks.map((chunk) => [chunk.stream, chunk.text]), [["stdout", "hello "], ["stderr", "warn\n"]]);
  assert.ok(first.nextCursor > 0);

  const waitStartedAt = Date.now();
  const waitPromise = manager.pollWait(started.commandId, { cursor: first.nextCursor, limit: 10, waitMs: 1_000 });
  setTimeout(() => {
    emitOutput("stdout", "later\n");
  }, 20);
  const waited = await waitPromise;
  assert.ok(Date.now() - waitStartedAt < 900, "pollWait should wake on output instead of waiting for the full timeout");
  assert.deepEqual(waited.chunks.map((chunk) => chunk.text), ["later\n"]);

  await manager.write(started.commandId, { data: "world\n", closeStdin: true });
  assert.equal(writeCall.data.toString("utf8"), "world\n");
  assert.equal(writeCall.closeStdin, true);

  const termination = await manager.terminate(started.commandId);
  assert.equal(termination.terminated, true);
  assert.equal(terminateCalls, 1);

  resolveResult({ exitCode: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  const finished = manager.poll(started.commandId, { cursor: waited.nextCursor, limit: 10 });
  assert.equal(finished.status, "completed");
  assert.equal(finished.exitCode, 0);
  assert.equal(finished.chunks.length, 0);
  assert.equal(closeCalls, 1);
  assert.equal(scheduler.snapshot().active,0);

  const beforeRejected = store.db.prepare("SELECT COUNT(*) AS count FROM commands").get().count;
  await assert.rejects(
    manager.start({ command: ["curl", "--token", "super-secret-token-value"], cwd: projectRoot, access: "readOnly", timeoutMs: 10_000 }),
    (error) => error?.code === "SECRET_PERSISTENCE_BLOCKED" && JSON.stringify(error?.details ?? {}).includes("super-secret-token-value") === false
  );
  const afterRejected = store.db.prepare("SELECT COUNT(*) AS count FROM commands").get().count;
  assert.equal(afterRejected, beforeRejected, "rejected secret argv must not create a durable command row");

  await assert.rejects(
    manager.start({ command: ["/usr/bin/codex", "--version"], cwd: projectRoot, access: "readOnly", timeoutMs: 10_000 }),
    (error) => error?.code === "CODEX_MODEL_LANE_DISABLED"
  );
} finally {
  scheduler.close();await manager.close();
  store.close();
}
console.log("command-manager-v5: ok");
