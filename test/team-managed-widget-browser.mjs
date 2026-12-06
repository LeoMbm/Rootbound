import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdir,mkdtemp,realpath,writeFile,readFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {openTeamStore} from "../src/team-store.mjs";
import {reviewVersion,reviewInstruction} from "../src/team-review-anchor.mjs";
import {provisionFileWorkspace,inspectChangePlan,previewFileChange,applyChangePlan} from "../src/team-file-workspace.mjs";
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.ROOTBOUND_PLAYWRIGHT_PATH||"playwright");
const script=await readFile(new URL("../src/teams-widget.js",import.meta.url),"utf8");
const html=(await readFile(new URL("../src/teams-widget.html",import.meta.url),"utf8")).replace("/* ROOTBOUND_TEAMS_SCRIPT */",()=>script);
const temp=await realpath(await mkdtemp(path.join(os.tmpdir(),"rootbound-managed-ui-")));
const source=path.join(temp,"source"),workspace=path.join(temp,"worker");
const store=openTeamStore(":memory:");
const leader={scope:"scope",session:"lead"},worker={scope:"scope",session:"worker"};
let browser;
try{
  await mkdir(source);await writeFile(path.join(source,"a.md"),"Original document");
  const baseline=(await provisionFileWorkspace({source,destination:workspace,allowCopy:true,clone:async()=>{throw new Error("copy fixture");}})).baseline;
  const team=store.create(leader,{name:"File research",projectRef:"main",memberName:"Lead",tasks:[{title:"Research",brief:"Edit a.md",mode:"write",criteria:["Check content"]}]}),teamId=team.team.id,taskId=team.tasks[0].id;
  let integrated=false;
  const snapshot=(args={})=>{
    const value=store.dashboard(leader,teamId,args);
    return {...value,setup:{automatic:true},tasks:value.tasks.map(t=>({...t,workspaceAuthorized:true,managed:t.workspace?{mode:"copy",status:"ready",integrated}:null}))};
  };
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:1024,height:900}});
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  await page.exposeFunction("managedCall",async(name,args)=>{
    try{
      assert.equal(args.teamId,teamId);
      if(name==="team.dashboard")return {structuredContent:snapshot(args)};
      if(name==="team.inspect"&&args.file){
        const preview=await previewFileChange({source,workspace,baseline,relative:args.file});
        return {structuredContent:{id:taskId,preview,reviewVersion:reviewVersion(preview)}};
      }
      if(name==="team.control"&&args.action==="mailbox_review"){
        const preview=await previewFileChange({source,workspace,baseline,relative:args.file});
        return {structuredContent:store.sendInstruction(leader,teamId,taskId,args.memberName,reviewInstruction(preview,args),args.requestKey)};
      }
      if(name==="team.inspect"){
        const plan=await inspectChangePlan({source,workspace,baseline});
        return {structuredContent:{...store.detail(leader,teamId,taskId),files:{...plan,totalChanges:plan.changes.length,truncated:false}}};
      }
      if(name==="team.integrate"){
        assert.equal(args.confirmed,true);
        await applyChangePlan({source,workspace,baseline,expectedDigest:args.digest,journal:path.join(temp,"journal")});
        integrated=true;return {structuredContent:{integrated:true}};
      }
      if(name==="team.review"){
        assert.equal(integrated,true);
        return {structuredContent:store.review(leader,teamId,taskId,args.accept,args.note)};
      }
      throw new Error("Unexpected "+name);
    }catch(error){return {isError:true,structuredContent:{error:error.message}};}
  });
  await page.setContent('<iframe id="app" sandbox="allow-scripts" style="width:100%;height:800px;border:0"></iframe>');
  await page.evaluate(({html,initial})=>{
    const frame=document.getElementById("app"),send=(source,msg)=>source.postMessage({jsonrpc:"2.0",...msg},"*");
    window.addEventListener("message",async e=>{
      if(e.source!==frame.contentWindow||e.data?.jsonrpc!=="2.0")return;
      const m=e.data;
      if(m.method==="ui/initialize")send(e.source,{id:m.id,result:{hostContext:{theme:"light",displayMode:"inline",availableDisplayModes:["inline"]}}});
      else if(m.method==="ui/notifications/initialized")send(e.source,{method:"ui/notifications/tool-result",params:{structuredContent:initial}});
      else if(m.method==="tools/call")send(e.source,{id:m.id,result:await window.managedCall(m.params.name,m.params.arguments)});
    });
    frame.srcdoc=html;
  },{html,initial:snapshot()});
  const ui=page.frameLocator("#app");
  await ui.getByRole("button",{name:"Launch agents",exact:true}).click();
  const prompt=await ui.getByLabel("Invite prompt for Research").inputValue();
  assert.ok(prompt.includes(teamId)&&prompt.includes(taskId));
  await ui.getByRole("button",{name:"Back to tasks",exact:true}).click();
  store.join(worker,teamId,"Worker");store.claim(worker,teamId,taskId,"worker",{workspaceKind:"files",baseSha:baseline.digest});
  await writeFile(path.join(workspace,"a.md"),"Proposed document");
  const criterion=store.detail(worker,teamId,taskId).criteria[0].id;
  store.criterion(worker,teamId,taskId,criterion,"report","Compared sources");
  const plan=await inspectChangePlan({source,workspace,baseline});
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  // Inspect real fixture changes in the central editor before integration.
  await page.evaluate(state=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:state}},"*"),{...snapshot(),studioHome:true,studioCatalog:[{id:teamId,name:"File research",projectRef:"main",projectName:"Fixture",role:"leader"}]});
  await ui.locator(".studio-workspace").waitFor();
  await ui.getByRole("button",{name:"Changes",exact:true}).click();
  assert.equal(await ui.getByRole("button",{name:"Working tree",exact:true}).count(),0);
  await ui.getByRole("button",{name:"Load changes",exact:true}).click();
  await ui.getByRole("button",{name:"View diff for a.md",exact:true}).click();
  await ui.getByLabel("Read-only line diff").waitFor();
  assert.match(await ui.locator(".studio-diff-line.diff-del").innerText(),/Original document/);
  assert.match(await ui.locator(".studio-diff-line.diff-add").innerText(),/Proposed document/);
  await ui.getByRole("button",{name:"Comment on proposed line 1",exact:true}).click();
  await ui.getByLabel("Line comment",{exact:true}).fill("Clarify this wording");
  await ui.getByRole("button",{name:"Queue comment",exact:true}).click();
  await ui.locator(".diff-review-note").getByText("Clarify this wording",{exact:true}).waitFor();
  const instructions=store.instructions(worker,teamId,taskId);
  assert.equal(instructions.length,1);
  assert.match(instructions[0].text,/Clarify this wording/);
  assert.equal(instructions[0].status,"queued");
  store.acknowledgeInstruction(worker,teamId,taskId,instructions[0].id);
  store.submit(worker,teamId,taskId,"Ready",null,plan.digest);
  store.criterion(leader,teamId,taskId,criterion,"verify","Checked");
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  await ui.getByRole("button",{name:"Review",exact:true}).click();
  await ui.getByRole("button",{name:"Research",exact:true}).click();
  await ui.getByRole("button",{name:"Inspect file changes",exact:true}).click();
  await ui.getByRole("button",{name:"a.md",exact:true}).click();
  await ui.getByText("Original document",{exact:true}).waitFor();
  await ui.getByText("Proposed document",{exact:true}).waitFor();
  assert.equal(await ui.getByRole("button",{name:"Accept",exact:true}).isEnabled(),false);
  await ui.getByRole("button",{name:"Integrate reviewed files",exact:true}).click();
  await ui.getByRole("button",{name:"Confirm",exact:true}).click();
  await ui.getByRole("button",{name:"Accept",exact:true}).waitFor();
  // Wait for the authoritative dashboard refresh, not an optimistic UI state.
  await ui.getByRole("button",{name:"Rollback integration",exact:true}).waitFor();
  assert.equal(await readFile(path.join(source,"a.md"),"utf8"),"Proposed document");
  assert.equal(await ui.getByRole("button",{name:"Accept",exact:true}).isEnabled(),true);
  await ui.getByRole("button",{name:"Accept",exact:true}).click();
  await ui.locator("textarea").fill("Accepted");
  await ui.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await ui.getByText("Nothing to review.",{exact:true}).waitFor();
  assert.equal(store.detail(leader,teamId,taskId).state,"accepted");
  assert.deepEqual(errors,[]);
  console.log("team-managed-widget-browser: ok");
}finally{await browser?.close();store.close();await rm(temp,{recursive:true,force:true});}
