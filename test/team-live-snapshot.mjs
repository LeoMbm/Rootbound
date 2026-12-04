import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import {mkdtemp,realpath,mkdir,writeFile,readFile,copyFile,rm,lstat} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {resolveGitExecutable} from "../src/git-executable.mjs";
import {provisionFileWorkspace,inspectChangePlan,DEFAULT_LIMITS} from "../src/team-file-workspace.mjs";

const temp=await realpath(await mkdtemp(path.join(os.tmpdir(),"rootbound-live-snapshot-")));
const source=path.join(temp,"source"),qa=path.join(source,".caseclosed-qa","browser");
const copy=async pairs=>{for(const p of pairs)await copyFile(p.source,p.destination);};
try{
  await mkdir(qa,{recursive:true});
  await writeFile(path.join(source,".gitignore"),".caseclosed-qa/\n*.tmp\nignored/\n");
  await writeFile(path.join(source,".rootboundignore"),"local-artifacts/\n");
  await mkdir(path.join(source,"ignored"));await mkdir(path.join(source,"nested"));await mkdir(path.join(source,"local-artifacts"));
  await writeFile(path.join(source,"ignored","tracked.md"),"tracked");
  await writeFile(path.join(source,"ignored","untracked.md"),"ignored");
  await writeFile(path.join(source,"nested",".gitignore"),"!keep.tmp\n");
  await writeFile(path.join(source,"nested","keep.tmp"),"keep");
  await writeFile(path.join(source,"nested","drop.tmp"),"drop");
  await writeFile(path.join(source,"local-artifacts","x"),"ignored by Rootbound");
  await writeFile(path.join(qa,"run.json"),"volatile");
  await writeFile(path.join(source,"a.md"),"old");
  const git=await resolveGitExecutable();
  execFileSync(git,["init","-q"],{cwd:source});
  execFileSync(git,["add","-f","ignored/tracked.md"],{cwd:source});
  const destination=path.join(temp,"worker");
  const created=await provisionFileWorkspace({source,destination,clone:async pairs=>{
    await copy(pairs);
    // The original advances AFTER successful capture. It must not invalidate
    // a verified snapshot or be silently absorbed into its baseline.
    await writeFile(path.join(source,"a.md"),"external");
    await writeFile(path.join(qa,"new.json"),"QA continues");
    await writeFile(path.join(source,"new-after-capture.md"),"new");
  }});
  assert.equal(await readFile(path.join(destination,"a.md"),"utf8"),"old");
  assert.equal(await readFile(path.join(destination,"ignored","tracked.md"),"utf8"),"tracked");
  assert.equal(await readFile(path.join(destination,"nested","keep.tmp"),"utf8"),"keep");
  for(const name of [".caseclosed-qa","ignored/untracked.md","nested/drop.tmp","local-artifacts","new-after-capture.md",".git"])await assert.rejects(lstat(path.join(destination,name)),/ENOENT/);
  // A worker's changes to ignore files cannot alter the frozen review policy.
  await writeFile(path.join(destination,".gitignore"),"a.md\n");
  await writeFile(path.join(destination,"a.md"),"worker");
  await mkdir(path.join(destination,".caseclosed-qa"));
  await writeFile(path.join(destination,".caseclosed-qa","worker.json"),"not a deliverable");
  const plan=await inspectChangePlan({source,workspace:destination,baseline:created.baseline});
  assert.deepEqual(plan.changes.map(c=>c.file),[".gitignore","a.md"]);
  assert.deepEqual(plan.conflicts,["a.md"]);
  assert.ok(plan.skipped.includes(".caseclosed-qa"));

  // No Git required: root .gitignore and .rootboundignore work in plain folders.
  const plain=path.join(temp,"plain");await mkdir(plain);await mkdir(path.join(plain,".caseclosed-qa"));
  await writeFile(path.join(plain,".rootboundignore"),".caseclosed-qa/\n");
  await writeFile(path.join(plain,"doc.md"),"first");
  const phases=[];let attempts=0;
  const retried=await provisionFileWorkspace({source:plain,destination:path.join(temp,"retry"),clone:async pairs=>{
    if(++attempts===1)await writeFile(path.join(plain,"doc.md"),"second");
    await copy(pairs);
  },onProgress:p=>phases.push(p)});
  assert.equal(attempts,2);assert.ok(phases.some(p=>p.phase==="retrying"&&p.paths.includes("doc.md")));
  assert.equal(await readFile(path.join(retried.destination,"doc.md"),"utf8"),"second");
  const failed=path.join(temp,"failed");let changes=0;
  await assert.rejects(provisionFileWorkspace({source:plain,destination:failed,maxAttempts:3,clone:async pairs=>{
    await writeFile(path.join(plain,"doc.md"),"unstable "+ ++changes);await copy(pairs);
  }}),e=>e.code==="SNAPSHOT_SOURCE_CHANGED"&&e.paths.includes("doc.md"));
  assert.equal(changes,3);await assert.rejects(lstat(failed),/ENOENT/);

  // Four concurrent snapshot requests while an ignored QA writer is active.
  let stop=false,ticks=0;
  const writer=(async()=>{while(!stop){await writeFile(path.join(plain,".caseclosed-qa","run.json"),String(++ticks));await new Promise(r=>setTimeout(r,3));}})();
  try{
    const four=await Promise.all(Array.from({length:4},(_,i)=>provisionFileWorkspace({source:plain,destination:path.join(temp,"parallel-"+i),clone:copy,limits:DEFAULT_LIMITS})));
    for(const result of four){assert.equal(result.baseline.count,2);assert.equal(await readFile(path.join(result.destination,"doc.md"),"utf8"),"unstable 3");}
  }finally{stop=true;await writer;}
  console.log("team-live-snapshot: ok (frozen Git rules, live source, bounded retries, four concurrent snapshots)");
}finally{await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
