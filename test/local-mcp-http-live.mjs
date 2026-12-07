import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { CodexPublicContextExecutor } from "../src/public-context-executor.mjs";

const bin = process.env.ROOTBOUND_LIVE_CODEX_BIN;
if (!bin || !path.isAbsolute(bin)) throw new Error("Set ROOTBOUND_LIVE_CODEX_BIN to an absolute path to the compatible Codex binary.");
const cwd = await mkdtemp(path.join(os.tmpdir(), "rootbound-http-smoke-"));
let calls = 0;
const requests = [];
// A minimal stateless Streamable HTTP fixture, bound only to loopback.
const server = http.createServer(async (req, res) => {
  if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
  if (req.method !== "POST") { res.writeHead(405).end(); return; }
  try {
    let body = "";
    for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    requests.push(message.method);
    if (message.id === undefined) { res.writeHead(202).end(); return; }
    let result;
    switch (message.method) {
      case "initialize":
        result = {protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"rootbound-fixture",version:"1.0.0"}}; break;
      case "tools/list":
        result = {tools:[{name:"echo",description:"Echo a synthetic value",inputSchema:{type:"object",properties:{value:{type:"string"}},required:["value"]}}]}; break;
      case "tools/call":
        if (message.params.name !== "echo") throw new Error("Unknown fixture tool");
        calls++;
        result = {content:[{type:"text",text:message.params.arguments.value}]}; break;
      case "ping": result = {}; break;
      default:
        res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({jsonrpc:"2.0",id:message.id,error:{code:-32601,message:"Method not found"}})); return;
    }
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({jsonrpc:"2.0",id:message.id,result}));
  } catch {
    res.writeHead(400).end();
  }
});
let context;
try {
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const name = "rootbound_http_fixture";
  const url = "http://127.0.0.1:"+server.address().port+"/mcp";
  context = new CodexPublicContextExecutor({codexBin:bin,defaultCwd:cwd,configOverrides:[
    'mcp_servers.'+name+'.url='+JSON.stringify(url),
    'mcp_servers.'+name+'.startup_timeout_sec=10',
    'projects.'+JSON.stringify(cwd)+'.trust_level="trusted"'
  ]});
  const inventory = await context.localMcpServers({cwd,serverName:name});
  assert.equal(inventory.length,1,"fixture discovered in execution thread");
  assert.ok(Object.values(inventory[0].tools??{}).some(t=>t.name==="echo"),"fixture tool discovered");
  const result = await context.localMcpCall({cwd,server:name,tool:"echo",arguments:{value:"rootbound-http-smoke"},requireDiscovered:true});
  assert.notEqual(result.isError,true);
  assert.equal(result.content[0].text,"rootbound-http-smoke");
  assert.equal(calls,1);
  assert.ok(requests.includes("initialize")&&requests.includes("tools/list"));
  console.log("local-mcp-http-live: ok (real app-server and HTTP fixture)");
} finally {
  try { await context?.close(); } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    await rm(cwd,{recursive:true,force:true});
  }
}
