import assert from "node:assert/strict";
import { mkdir,mkdtemp,realpath,writeFile,readFile,rm } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createSmartWorkspace,removeSmartWorkspace } from "../src/smart-workspace.mjs";
import { resolveCompatibleCodexRuntime } from "../src/codex-compatibility.mjs";
import { withRootboundPermissionOverrides } from "../src/rootbound-permission-profile.mjs";
import { cloneFilesStrict } from "../src/strict-file-clone.mjs";
import { provisionFileWorkspace,inspectChangePlan,applyChangePlan } from "../src/team-file-workspace.mjs";
import { resolveGitExecutable } from "../src/git-executable.mjs";

if(process.platform!=="darwin"||process.arch!=="arm64"){
  throw new Error("The real Teams authority smoke test requires Apple Silicon macOS");
}
// Keep both checkouts outside the system temp directory. The standard
// workspace sandbox may allow writes to TMPDIR, invalidating a denial test.
const temp=await mkdtemp(path.join(import.meta.dirname,"..","node_modules",".rootbound-team-authority-"));
const dir=await realpath(temp);
const source=path.join(dir,"source"),work=path.join(dir,"work"),home=path.join(dir,"codex");
const originalHome=process.env.CODEX_HOME;
const gitBin=await resolveGitExecutable();
const git=(cwd,...args)=>execFileSync(gitBin,["-C",cwd,...args],{stdio:["ignore","pipe","pipe"]}).toString().trim();
const branch="rootbound-teams/test/authority";
let executor;
try {
  await mkdir(source);await mkdir(home);
  git(source,"init");git(source,"config","user.name","Test");git(source,"config","user.email","test@example.invalid");
  await writeFile(path.join(source,"a.txt"),"base");git(source,"add",".");git(source,"commit","-m","base");
  await createSmartWorkspace({source,destination:work,branch,mode:"cow"});
  await writeFile(path.join(home,"config.toml"),[source,work].map(root=>"[projects."+JSON.stringify(root)+"]\ntrust_level = \"trusted\"\n").join("\n"));
  process.env.CODEX_HOME=home;
  const runtime=await resolveCompatibleCodexRuntime({
    cwd:work,profileOverride:"rootbound",
    configOverrides:withRootboundPermissionOverrides([],{profileOverride:"rootbound"}),
    maxTimeoutMs:120000,
  });
  executor=runtime.executor;
  assert.equal(runtime.modelTurnStarted,false);
  const run=command=>executor.exec({cwd:work,access:"inherit",command,timeoutMs:15000});
  const edit=await run([process.execPath,"-e","require('node:fs').writeFileSync('a.txt','worker')"]);
  assert.equal(edit.exitCode,0,edit.stderr);
  const add=await run([gitBin,"add","a.txt"]);assert.equal(add.exitCode,0,add.stderr);
  const commit=await run([gitBin,"commit","-m","worker"]);assert.equal(commit.exitCode,0,commit.stderr);
  assert.equal(await readFile(path.join(source,"a.txt"),"utf8"),"base");
  const forbidden=await run([process.execPath,"-e","require('node:fs').writeFileSync(process.argv[1],'unexpected')",path.join(source,"a.txt")]);
  assert.notEqual(forbidden.exitCode,0,"worker sandbox must not write the source checkout");
  assert.equal(await readFile(path.join(source,"a.txt"),"utf8"),"base");
  git(source,"fetch","--no-tags",work,"refs/heads/"+branch+":refs/heads/"+branch);
  git(source,"merge","--ff-only",branch);
  assert.equal(await readFile(path.join(source,"a.txt"),"utf8"),"worker");
  await executor.close();executor=null;
  await removeSmartWorkspace({source,destination:work});
  const plain=path.join(dir,"plain"),snapshot=path.join(dir,"snapshot");
  await mkdir(plain);await writeFile(path.join(plain,"a.txt"),"plain base");
  await mkdir(path.join(plain,".caseclosed-qa"));await writeFile(path.join(plain,".rootboundignore"),".caseclosed-qa/\n");
  await writeFile(path.join(plain,".caseclosed-qa","run.json"),"initial");
  const created=await provisionFileWorkspace({source:plain,destination:snapshot,clone:async pairs=>{
    await cloneFilesStrict(pairs);
    await writeFile(path.join(plain,".caseclosed-qa","run.json"),"changed during native capture");
    await writeFile(path.join(plain,"new-after-clone.txt"),"new");
  }});
  assert.ok(!Object.hasOwn(created.baseline.entries,".caseclosed-qa/run.json"));
  assert.ok(!Object.hasOwn(created.baseline.entries,"new-after-clone.txt"));
  assert.equal(created.mode,"cow");
  await writeFile(path.join(home,"config.toml"),[plain,snapshot].map(root=>"[projects."+JSON.stringify(root)+"]\ntrust_level = \"trusted\"\n").join("\n"));
  const fileRuntime=await resolveCompatibleCodexRuntime({cwd:snapshot,profileOverride:"rootbound",
    configOverrides:withRootboundPermissionOverrides([],{profileOverride:"rootbound"}),maxTimeoutMs:120000});
  executor=fileRuntime.executor;
  assert.equal(fileRuntime.modelTurnStarted,false);
  const runFile=command=>executor.exec({cwd:snapshot,access:"inherit",command,timeoutMs:15000});
  const fileEdit=await runFile([process.execPath,"-e","require('node:fs').writeFileSync('a.txt','plain worker')"]);
  assert.equal(fileEdit.exitCode,0,fileEdit.stderr);
  const fileForbidden=await runFile([process.execPath,"-e","require('node:fs').writeFileSync(process.argv[1],'unexpected')",path.join(plain,"a.txt")]);
  assert.notEqual(fileForbidden.exitCode,0,"file snapshot sandbox must not write the original");
  assert.equal(await readFile(path.join(plain,"a.txt"),"utf8"),"plain base");
  const plan=await inspectChangePlan({source:plain,workspace:snapshot,baseline:created.baseline});
  await applyChangePlan({source:plain,workspace:snapshot,baseline:created.baseline,expectedDigest:plan.digest,journal:path.join(dir,"file-journal")});
  assert.equal(await readFile(path.join(plain,"a.txt"),"utf8"),"plain worker");
  console.log("team-mac-authority: ok (real model-free App Server, native CoW, isolated Git and Gitless file snapshot)");
}finally{
  await executor?.close();
  if(originalHome===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=originalHome;
  await rm(dir,{recursive:true,force:true});
}
