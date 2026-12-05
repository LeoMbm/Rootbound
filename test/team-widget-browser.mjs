import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import {dashboardDelta} from "../src/team-dashboard-delta.mjs";
import { openTeamStore } from "../src/team-store.mjs";

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.ROOTBOUND_PLAYWRIGHT_PATH||"playwright");
const script=await readFile(new URL("../src/teams-widget.js",import.meta.url),"utf8");
const html=(await readFile(new URL("../src/teams-widget.html",import.meta.url),"utf8"))
  .replace("/* ROOTBOUND_TEAMS_SCRIPT */",()=>script);
const store=openTeamStore(":memory:");
const identity=session=>({scope:"scope",session});
const leader=identity("leader"),worker=identity("worker");
const teamId=store.create(leader,{name:"CaseClosed test",projectRef:"main",memberName:"Lead"}).team.id;
store.join(worker,teamId,"Researcher");
const task=store.addTask(leader,teamId,{title:"Evidence review",brief:"Inspect references",mode:"readonly",criteria:["Find primary source"]});
store.claim(worker,teamId,task.id,"main");
const criterion=store.detail(worker,teamId,task.id).criteria[0];
store.criterion(worker,teamId,task.id,criterion.id,"report","Source A");
store.submit(worker,teamId,task.id,"Research submitted");
const snapshot=(args={})=>{const state=store.dashboard(leader,teamId,args);return dashboardDelta({...state,tasks:state.tasks.map(t=>({...t,provisioning:store.provisioning(t.id)})),capacity:{configured:4,activeTeamCommands:0}},args.known);};
let deltaRequests=0;
let rejectRefresh=false;
let browser,page;const diagnostics=[];
try{
  browser=await chromium.launch({headless:true});
  page=await browser.newPage({viewport:{width:1024,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("console",message=>diagnostics.push(message.type()+": "+message.text()));
  await page.exposeFunction("callTeams",async (name,args)=>{
    try{
      diagnostics.push("Tool: "+name+" "+(args.action??""));
      assert.equal(args.teamId,teamId);
      if(name==="team.dashboard"){if(rejectRefresh)throw new Error("Temporary unavailable");if(args.known)deltaRequests++;return {structuredContent:snapshot(args)};}
      if(name==="team.control")return {structuredContent:store.criterion(leader,teamId,args.taskId,args.criterionId,args.action,args.note)};
      if(name==="team.review")return {structuredContent:store.review(leader,teamId,args.taskId,args.accept,args.note)};
      if(name==="team.messages")return {structuredContent:store.publish(leader,teamId,"message",args.text,args.to??null)};
      throw new Error("Unexpected tool "+name);
    }catch(error){return {isError:true,structuredContent:{error:error.message}};}
  });
  await page.setContent('<iframe id="app" sandbox="allow-scripts" style="width:100%;height:800px;border:0"></iframe>');
  await page.evaluate(({html,initial})=>{
    const iframe=document.getElementById("app");window.requests=[];
    const send=(source,msg)=>source.postMessage({jsonrpc:"2.0",...msg},"*");
    window.addEventListener("message",async e=>{
      if(e.source!==iframe.contentWindow||e.data?.jsonrpc!=="2.0")return;
      const m=e.data;window.requests.push(m.method);
      if(m.method==="ui/initialize")send(e.source,{id:m.id,result:{hostContext:{theme:"light",displayMode:"inline",availableDisplayModes:["inline","fullscreen","pip"]}}});
      else if(m.method==="ui/notifications/initialized")send(e.source,{method:"ui/notifications/tool-result",params:{structuredContent:initial}});
      else if(m.method==="tools/call")send(e.source,{id:m.id,result:await window.callTeams(m.params.name,m.params.arguments)});
      else if(m.method==="ui/request-display-mode")send(e.source,{id:m.id,result:{mode:m.params.mode}});
    });
    iframe.srcdoc=html;
  },{html,initial:snapshot()});
  const ui=page.frameLocator("#app");
  await ui.getByRole("heading",{name:"CaseClosed test",exact:true}).waitFor();
  await ui.getByText("Need attention",{exact:true}).waitFor();
  await ui.getByRole("button",{name:"Review",exact:true}).click();
  await ui.getByRole("button",{name:"Evidence review",exact:true}).click();
  await ui.getByText("Source A",{exact:true}).waitFor();
  assert.equal(await ui.getByRole("button",{name:"Accept",exact:true}).isEnabled(),false);
  await ui.getByRole("button",{name:"Verify",exact:true}).click();
  await ui.locator("textarea").fill("Checked source");
  await ui.getByRole("button",{name:"Confirm",exact:true}).click();
  await ui.getByText("Review: Checked source",{exact:true}).waitFor();
  assert.equal(await ui.getByRole("button",{name:"Accept",exact:true}).isEnabled(),true);
  await ui.getByRole("button",{name:"Accept",exact:true}).click();
  await ui.locator("textarea").fill("Accepted");
  await ui.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await ui.getByText("Nothing to review.",{exact:true}).waitFor();
  assert.equal(store.detail(leader,teamId,task.id).state,"accepted");

  await ui.locator("#more > summary").click();
  await ui.getByRole("button",{name:"Activity",exact:true}).click();
  await ui.getByText("Lead · Accepted",{exact:true}).waitFor();
  await ui.getByRole("button",{name:"Write team message",exact:true}).click();
  await ui.locator("select").selectOption("Researcher");
  await ui.locator("textarea").fill("<img src=x onerror=alert(1)>");
  await ui.getByRole("button",{name:"Confirm",exact:true}).click();
  await ui.getByText("Lead · message",{exact:true}).waitFor();
  assert.equal(await ui.locator("img").count(),0,"messages must render as text, never HTML");
  assert.ok(store.events(leader,teamId).events.some(e=>e.body.to==="Researcher"));

  for(let i=2;i<=15;i++)store.join(identity("w"+i),teamId,"Worker "+i);
  await ui.getByRole("button",{name:"Members",exact:true}).click();
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  await ui.getByRole("heading",{name:"Worker 15",exact:true}).waitFor();
  await ui.getByRole("button",{name:"Agents",exact:true}).click();
  const blocked=store.addTask(leader,teamId,{title:"Live QA research",brief:"Research",mode:"write"});
  store.provisioningStatus(worker,teamId,blocked.id,"failed",{code:"SNAPSHOT_SOURCE_CHANGED",message:"Source changed",paths:[".caseclosed-qa/browser/run.json"]});
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  await ui.getByText("Workspace setup failed",{exact:true}).first().waitFor();
  await ui.getByRole("button",{name:"Live QA research",exact:true}).first().click();
  await ui.getByRole("button",{name:"Copy retry prompt",exact:true}).waitFor();
  assert.ok((await ui.getByLabel("Retry invitation").inputValue()).includes(blocked.id));
  await ui.getByRole("button",{name:"Agents",exact:true}).click();
  await ui.getByRole("button",{name:"Expand",exact:true}).click();
  await ui.locator("body[data-mode=fullscreen]").waitFor();
  await ui.getByRole("button",{name:"Inline",exact:true}).click();
  await ui.locator("body[data-mode=inline]").waitFor();
  await ui.getByRole("button",{name:"Mini view",exact:true}).click();
  await ui.locator("body[data-mode=pip]").waitFor();
  await ui.getByRole("button",{name:"Inline",exact:true}).click();
  await ui.locator("body[data-mode=inline]").waitFor();
  await page.evaluate(()=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/host-context-changed",params:{theme:"dark"}},"*"));
  await ui.locator("html[data-theme=dark]").waitFor();
  await page.setViewportSize({width:360,height:700});
  assert.equal(await ui.locator("body").evaluate(n=>n.scrollWidth<=n.clientWidth+1),true,"narrow widget must not overflow horizontally");

  await ui.getByRole("button",{name:"Pause",exact:true}).click();
  const calls=await page.evaluate(()=>window.requests.filter(x=>x==="tools/call").length);
  await page.waitForTimeout(16500);
  assert.equal(await page.evaluate(()=>window.requests.filter(x=>x==="tools/call").length),calls);
  rejectRefresh=true;
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  await ui.getByText(/Refresh failed: Temporary unavailable/).waitFor();
  await ui.getByRole("button",{name:"Live QA research",exact:true}).waitFor();
  rejectRefresh=false;
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  await ui.getByRole("alert").waitFor({state:"hidden"});
  await page.evaluate(()=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",id:"close-test",method:"ui/resource-teardown",params:{}},"*"));
  assert.ok(deltaRequests>0,"widget must consume differential updates");
  assert.deepEqual(errors,[]);
  console.log("team-widget-browser: ok (real Chromium, simulated MCP host and real SQLite state)");
}catch(error){
  console.error("Browser diagnostics",diagnostics.slice(-30));
  if(page)console.error("Rendered widget",await page.frameLocator("#app").locator("body").innerText().catch(()=>"(unavailable)"));
  console.error("Criterion state",store.detail(leader,teamId,task.id).criteria);
  throw error;
}finally{await browser?.close();store.close();}
