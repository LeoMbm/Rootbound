import assert from "node:assert/strict";
import { CodexPublicContextExecutor } from "../src/public-context-executor.mjs";

const requests = [];
let running = false;
const fakeClient = {
  get running() { return running; },
  get initializedResult() { return { serverInfo: { name: "Codex" } }; },
  onNotification() {},
  async start() { running = true; return this.initializedResult; },
  async close() { running = false; },
  async request(method, params, options) {
    requests.push({ method, params, options });
    if (method === "thread/start") return { thread: { id: `thread-${requests.filter((r) => r.method === "thread/start").length}` } };
    if (method === "mcpServerStatus/list") {
      return params.cursor
        ? { data: [{ name: "second", tools: {} }], nextCursor: null }
        : { data: [{ name: "first", tools: {} }], nextCursor: "next-page" };
    }
    if (method === "mcpServer/tool/call") return { content: [{ type: "text", text: "pong" }], isError: false };
    throw new Error(`Unexpected RPC ${method}`);
  },
};

const context = new CodexPublicContextExecutor({
  codexBin: "unused-in-this-test", defaultCwd: "/trusted/root",
  clientFactory: () => fakeClient,
});
try {
  const servers = await context.localMcpServers({ cwd: "/trusted/root" });
  assert.deepEqual(servers.map((server) => server.name), ["first", "second"]);
  const result = await context.localMcpCall({ cwd: "/trusted/root", server: "first", tool: "ping", arguments: { value: 42 } });
  assert.equal(result.content[0].text, "pong");
  assert.equal(requests.filter((request) => request.method === "thread/start").length, 1);
  const invoke = requests.find((request) => request.method === "mcpServer/tool/call");
  assert.deepEqual(invoke.params, { server: "first", tool: "ping", threadId: "thread-1", arguments: { value: 42 } });
  assert.equal(invoke.options.timeoutMs, 60_000);
  assert.equal(requests.filter((request) => request.method === "mcpServerStatus/list").length, 2);

  const index = { cwd: "/trusted/root", server: "context-mode", tool: "ctx_index", arguments: { content: "Fictional marker", source: "fixture" } };
  await context.localMcpCall(index);
  const last = () => requests.filter(r => r.method === "mcpServer/tool/call").at(-1).params;
  assert.deepEqual(last(), { server: "context-mode", tool: "ctx_index", threadId: "thread-1", arguments: index.arguments, _meta: { "codex/sandbox-state-meta": { sandboxCwd: "/trusted/root" }, sessionId: "thread-1" } });
  await context.localMcpCall({ ...index, tool: "ctx_search", arguments: { queries: ["marker"], source: "fixture" } });
  assert.equal(last().arguments.scope, "session");
  assert.deepEqual(last()._meta, { "codex/sandbox-state-meta": { sandboxCwd: "/trusted/root" }, sessionId: "thread-1" });
  await context.localMcpCall({ ...index, tool: "ctx_stats", arguments: {} });
  assert.equal(last()._meta.sessionId, "thread-1");
  await context.localMcpCall({ ...index, cwd: "/trusted/second" });
  assert.deepEqual(last()._meta, { "codex/sandbox-state-meta": { sandboxCwd: "/trusted/second" }, sessionId: "thread-2" });

  const before = requests.length;
  for (const argumentsValue of [
    { path: "/outside/file", source: "fixture" },
    { url: "https://example.invalid", source: "fixture" },
    { content: "x", source: "fixture", _meta: { sessionId: "other" } },
    { content: "x" },
  ]) await assert.rejects(context.localMcpCall({ ...index, arguments: argumentsValue }), /Context Mode|Supply/);
  for (const argumentsValue of [
    { queries: ["marker"], source: "fixture", scope: "project" },
    { queries: ["marker"], source: "fixture", scope: "worktree" },
    { queries: ["marker"] },
    { queries: Array(6).fill("marker"), source: "fixture" },
    { queries: ["marker"], source: "fixture", offset: -1 },
  ]) await assert.rejects(context.localMcpCall({ ...index, tool: "ctx_search", arguments: argumentsValue }), /Context Mode|Supply/);
  await assert.rejects(context.localMcpCall({ ...index, tool: "ctx_stats", arguments: { unexpected: true } }), /Context Mode/);
  assert.equal(requests.length, before, "invalid requests never reach the app server");
  await context.localMcpCall({ ...index, server: "other-provider", tool: "ctx_index", arguments: { path: "unchanged" } });
  assert.equal(last()._meta, undefined);
  assert.deepEqual(last().arguments, { path: "unchanged" });
} finally { await context.close(); }

console.log("local-mcp-rpc: ok");
