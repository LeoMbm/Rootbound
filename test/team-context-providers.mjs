import assert from "node:assert/strict";
import {providerCatalogue,providerArguments,runContextProvider} from "../src/team-context-providers.mjs";
const cwd="/fixture/project",bin="/opt/approved/rtk",graph="/opt/approved/codegraph";
const env={ROOTBOUND_RTK_BIN:bin,ROOTBOUND_CODEGRAPH_BIN:graph};
const calls=[];
const fs={
  async realpath(p){return p;},
  async lstat(p){return {mode:0o755,isFile:()=>!p.endsWith(".codegraph"),isDirectory:()=>p.endsWith(".codegraph"),isSymbolicLink:()=>false};}
};
const authorityExecutor={async exec(args){calls.push(args);return {exitCode:0,stdout:"fixture result",stderr:""};}};
const options={cwd,mode:"readonly",authorityExecutor,env,platform:"darwin",fs};
assert.equal(providerCatalogue({},"darwin").providers.every(p=>!p.configured),true);
assert.equal(providerCatalogue(env,"darwin").providers.every(p=>p.configured),true);
assert.equal(providerCatalogue(env,"win32").providers.every(p=>!p.configured),true);
assert.deepEqual(providerArguments("rtk","status",undefined,cwd),["git","status","--short"]);
assert.throws(()=>providerArguments("rtk","log","--exec=oops",cwd),/Unsupported/);
assert.throws(()=>providerArguments("codegraph","context","--path=/other",cwd),/CLI options/);
assert.throws(()=>providerArguments("codegraph","init","x",cwd),/Unsupported/);
await assert.rejects(runContextProvider({...options,provider:"rtk",operation:"status",env:{}}),/disabled/);
await assert.rejects(runContextProvider({...options,provider:"rtk",operation:"status",env:{ROOTBOUND_RTK_BIN:cwd+"/bin"}}),/outside/);
await assert.rejects(runContextProvider({...options,provider:"codegraph",operation:"context",query:"foo",mode:"write"}),/read-only tasks/);
assert.equal(calls.length,0);
const r=await runContextProvider({...options,provider:"rtk",operation:"status"});
assert.equal(r.lossy,true);assert.equal(r.status,"ok");
assert.equal(calls[0].access,"readOnly");assert.equal(calls[0].cwd,cwd);
assert.deepEqual(calls[0].command,["/usr/bin/env","RTK_TELEMETRY_DISABLED=1","CODEGRAPH_TELEMETRY=0","GIT_OPTIONAL_LOCKS=0",bin,"git","status","--short"]);
const g=await runContextProvider({...options,provider:"codegraph",operation:"context",query:"foo"});
assert.equal(g.indexFreshness,"not_verified");assert.ok(calls[1].command.includes("--no-code"));assert.ok(calls[1].command.includes(cwd));
await assert.rejects(runContextProvider({...options,provider:"codegraph",operation:"context",query:"foo",fs:{...fs,lstat:async p=>{if(p.endsWith("codegraph.db"))return null;return fs.lstat(p);}}}),/index/);
const large=await runContextProvider({...options,provider:"rtk",operation:"status",authorityExecutor:{async exec(){return {exitCode:0,stdout:"x".repeat(13000)}}}});
assert.equal(large.status,"failed");assert.equal(large.outputOmitted,true);assert.equal(large.stdout,undefined);
const failed=await runContextProvider({...options,provider:"rtk",operation:"status",authorityExecutor:{async exec(){return {exitCode:1,stderr:"failure"}}}});
assert.equal(failed.status,"failed");assert.equal(failed.exitCode,1);
console.log("team-context-providers: ok");
