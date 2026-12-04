import assert from "node:assert/strict";
import {mkdtemp,mkdir,realpath,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createConnectionScopedAuthorityExecutor} from "../src/connection-scoped-runtime.mjs";
const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),"rootbound-lease-")));
try{
  const cwd=path.join(dir,"workspace"),other=path.join(dir,"other");await mkdir(cwd);await mkdir(other);
  const projects=[{projectRef:"a",root:cwd,trusted:true},{projectRef:"b",root:other,trusted:true}];let grants=["a","b"],resolutions=0,commands=0,trust=cwd;
  const base={async withAuthority(input,fn){resolutions++;return fn({nativeLease:true,access:input.access,effectiveCwd:input.cwd,trustedAncestor:trust,permissionProfile:input.access==="readOnly"?":read-only":"rootbound",async exec(args){commands++;return args.access;}});},async exec(){throw Error("unexpected independent execution");}};
  const scoped=createConnectionScopedAuthorityExecutor({base,store:{listProjects:()=>projects},projectAccessProvider:async()=>({enforced:true,connectionId:"test",projectRefs:grants})});
  let captured;
  await scoped.runWithExactAuthority({cwd,access:"inherit"},async()=>{
    assert.equal(await scoped.exec({cwd,access:"readOnly"}),"readOnly");
    await scoped.withAuthority({cwd,access:"readOnly"},async lease=>{
      captured=lease;assert.equal(await lease.exec({}),"readOnly");
      await assert.rejects(lease.exec({access:"inherit"}),/escalate/);
    });
    await assert.rejects(scoped.exec({cwd:other,access:"readOnly"}),/change workspace/);
    grants=["b"];await assert.rejects(scoped.exec({cwd,access:"readOnly"}),/not allowed/i);grants=["a","b"];
  });
  assert.equal(resolutions,1);assert.equal(commands,2);
  await assert.rejects(captured.exec({}),/ended/);
  await scoped.runWithExactAuthority({cwd,access:"readOnly"},async()=>{await assert.rejects(scoped.exec({cwd,access:"inherit"}),/escalate/);});
  trust=dir;await assert.rejects(scoped.runWithExactAuthority({cwd,access:"readOnly"},()=>{}),/exact-root/);
  console.log("team-request-authority: ok");
}finally{await rm(dir,{recursive:true,force:true});}
