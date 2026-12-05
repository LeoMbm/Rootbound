import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {openTeamStore} from "../src/team-store.mjs";
import {dashboardDelta} from "../src/team-dashboard-delta.mjs";
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.ROOTBOUND_PLAYWRIGHT_PATH||"playwright");
const script=await readFile(new URL("../src/teams-widget.js",import.meta.url),"utf8");
const html=(await readFile(new URL("../src/teams-widget.html",import.meta.url),"utf8")).replace("/* ROOTBOUND_TEAMS_SCRIPT */",()=>script);
const leader={scope:"scope",session:"leader"};
let browser;
async function fixture({capable=true,failAt=0,holdAt=0,count=4}={}){
  const store=openTeamStore(":memory:"),messages=[],errors=[];
  const created=store.create(leader,{name:"Native lab",projectRef:"main",memberName:"Lead",tasks:Array.from({length:count},(_,i)=>({title:"Task "+(i+1),brief:"Read fixture",mode:"readonly",criteria:[]}))});
  const teamId=created.team.id;
  const snapshot=(args={})=>{
    const value=store.dashboard(leader,teamId,args);
    return dashboardDelta({...value,setup:{launchQueue:store.launchBatch(leader,teamId),lab:store.labInfo(leader,teamId)},tasks:value.tasks.map(t=>({...t,launch:store.launchStatus(leader,teamId,t.id)}))},args.known);
  };
  const page=await browser.newPage({viewport:{width:1000,height:950}});page.on("pageerror",error=>errors.push(error.message));
  await page.exposeFunction("launcherCall",async(name,args)=>{
    try{
      assert.equal(args.teamId,teamId);
      if(name==="team.dashboard")return {structuredContent:snapshot(args)};
      if(name==="team.library"){
        const methods={list:()=>store.library(leader,teamId),save_profile:()=>store.saveProfile(leader,teamId,args),apply_profile:()=>store.applyProfile(leader,teamId,args.taskId,args.profileId,args.expectedVersion),save_team:()=>store.saveTeamTemplate(leader,teamId,args.name)};
        return {structuredContent:methods[args.action]()};
      }
      assert.equal(name,"team.launch");
      const {taskId,launchId}=args;
      const methods={
        batch_start:()=>store.startLaunchBatch(leader,teamId,args.taskIds,args.mode),
        batch_next:()=>store.nextLaunchBatch(leader,teamId,args.batchId,args.index),
        batch_stop:()=>store.stopLaunchBatch(leader,teamId,args.batchId),
        prepare:()=>{assert.equal(args.confirmed,true);return store.prepareLaunch(leader,teamId,taskId,args.mode);},
        receipt:()=>store.launchReceipt(leader,teamId,taskId,launchId,args.outcome,args.diagnostic??null),
        invitation:()=>store.launchInvitation(leader,teamId,taskId,launchId),
        cancel:()=>{assert.equal(args.confirmed,true);return store.cancelLaunch(leader,teamId,taskId,launchId);},
      };
      return {structuredContent:methods[args.action]()};
    }catch(error){return {isError:true,structuredContent:{error:error.message}};}
  });
  await page.exposeFunction("launcherMessage",async params=>{
    messages.push(params);
    if(holdAt&&messages.length===holdAt)return {hold:true};
    return failAt&&messages.length===failAt?{error:{code:-32602,message:"Target unsupported"}}:{result:{}};
  });
  await page.setContent('<iframe id="app" sandbox="allow-scripts" style="width:100%;height:900px;border:0"></iframe>');
  await page.evaluate(({html,initial,capable})=>{
    let currentInitial=initial;
    const frame=document.getElementById("app"),send=(source,msg)=>source.postMessage({jsonrpc:"2.0",...msg},"*");
    window.addEventListener("message",async e=>{
      if(e.source!==frame.contentWindow||e.data?.jsonrpc!=="2.0")return;
      const m=e.data;
      if(m.method==="ui/initialize")send(e.source,{id:m.id,result:{hostCapabilities:capable?{experimental:{"openai/message":{}},message:{text:{}}}:{message:{text:{}}},hostContext:{theme:"light",displayMode:"inline",availableDisplayModes:["inline"]}}});
      else if(m.method==="ui/notifications/initialized")send(e.source,{method:"ui/notifications/tool-result",params:{structuredContent:currentInitial}});
      else if(m.method==="tools/call")send(e.source,{id:m.id,result:await window.launcherCall(m.params.name,m.params.arguments)});
      else if(m.method==="ui/message"){const result=await window.launcherMessage(m.params);window.launcherMessagesSeen=(window.launcherMessagesSeen||0)+1;if(!result.hold)send(e.source,{id:m.id,...result});}
    });window.reloadLauncher=snapshot=>{currentInitial=snapshot;frame.srcdoc=html+"\n";};frame.srcdoc=html;
  },{html,initial:snapshot(),capable});
  const ui=page.frameLocator("#app");
  await ui.getByRole("heading",{name:"Native lab",exact:true}).waitFor();
  await ui.getByRole("button",{name:"Launch agents",exact:true}).click();
  return {store,teamId,tasks:created.tasks,messages,errors,ui,page,async reload(){await page.evaluate(state=>window.reloadLauncher(state),snapshot());await ui.getByRole("heading",{name:"Native lab",exact:true}).waitFor();await ui.getByRole("button",{name:"Launch agents",exact:true}).click();},async close(){await page.close();store.close();}};
}
try{
  browser=await chromium.launch({headless:true});
  const f=await fixture();
  try{
    await f.ui.getByRole("button",{name:"Select up to 4 available",exact:true}).click();
    await f.ui.getByRole("button",{name:"Launch selected (4)",exact:true}).click();
    await f.ui.getByText("4/4 host requests acknowledged. Waiting for actual worker claims.",{exact:true}).waitFor();
    assert.equal(f.messages.length,4);
    assert.equal(f.store.launchBatch(leader,f.teamId).state,"complete");
    for(const [i,t] of f.tasks.entries()){
      const launch=f.store.launchStatus(leader,f.teamId,t.id);
      assert.equal(launch.state,"sent");
      assert.deepEqual(f.messages[i]._meta,{"openai/message":{target:"new",send:true}});
      assert.equal(f.messages[i].role,"user");
      assert.ok(f.messages[i].content[0].text.includes(t.id));
      assert.ok(f.messages[i].content[0].text.includes(launch.id));
      assert.equal(f.store.detail(leader,f.teamId,t.id).state,"pending");
      const w={scope:"scope",session:"worker"+i};
      f.store.joinLaunch(w,f.teamId,t.id,launch.id);
      f.store.claim(w,f.teamId,t.id,"main");
    }
    await f.ui.getByRole("button",{name:"Refresh",exact:true}).click();
    await f.ui.getByText(/Worker claimed task · attempt/).first().waitFor();
    assert.equal(await f.ui.getByRole("button",{name:"Launch agent",exact:true}).count(),0);
    assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
  const draft=await fixture({count:1});
  try{
    await draft.ui.getByRole("button",{name:"Choose model in draft",exact:true}).click();
    await draft.ui.getByText(/Draft requested · choose model and send · attempt/).waitFor();
    assert.equal(draft.messages.length,1);
    assert.deepEqual(draft.messages[0]._meta,{"openai/message":{target:"new",send:false}});
    assert.equal(draft.store.launchStatus(leader,draft.teamId,draft.tasks[0].id).state,"draft");
    assert.deepEqual(draft.errors,[]);
  }finally{await draft.close();}
  const failed=await fixture({failAt:2});
  try{
    await failed.ui.getByRole("button",{name:"Select up to 4 available",exact:true}).click();
    await failed.ui.getByRole("button",{name:"Launch selected (4)",exact:true}).click();
    await failed.ui.getByText("Delivery uncertain. Remaining tasks were not launched. Refresh and reconcile before retrying.",{exact:true}).waitFor();
    assert.equal(failed.messages.length,2);
    const task=failed.tasks[1],old=failed.store.launchStatus(leader,failed.teamId,task.id);
    assert.equal(old.state,"uncertain");assert.equal(failed.store.launchStatus(leader,failed.teamId,failed.tasks[2].id),null);
    const card=failed.ui.locator(".item").filter({has:failed.ui.getByRole("heading",{name:task.title,exact:true})});
    await card.getByRole("button",{name:"Recover exact invitation",exact:true}).click();
    assert.ok((await failed.ui.getByLabel("Reserved invitation for "+task.title).inputValue()).includes(old.id));
    await card.getByRole("button",{name:"Invalidate invitation",exact:true}).click();
    await card.getByRole("button",{name:"Confirm invalidation",exact:true}).click();
    await failed.ui.getByText("Invitation invalidated. An old prompt cannot claim this task.",{exact:true}).waitFor();
    assert.equal(failed.store.launchStatus(leader,failed.teamId,task.id).state,"cancelled");
    await failed.ui.getByRole("button",{name:"Resume remaining agents",exact:true}).click();
    await failed.ui.getByText("3/4 host requests acknowledged. Waiting for actual worker claims.",{exact:true}).waitFor();
    assert.equal(failed.messages.length,4);
    assert.equal(failed.store.launchBatch(leader,failed.teamId).state,"complete");
    assert.deepEqual(failed.errors,[]);
  }finally{await failed.close();}
  const legacy=await fixture({capable:false,count:1});
  try{
    await legacy.ui.getByText(/This client has not advertised native messaging/).waitFor();
    assert.equal(await legacy.ui.getByRole("button",{name:"Launch agent",exact:true}).count(),0);
    assert.ok((await legacy.ui.getByLabel("Invite prompt for "+legacy.tasks[0].title).inputValue()).includes(legacy.teamId));
    assert.equal(legacy.messages.length,0);assert.deepEqual(legacy.errors,[]);
  }finally{await legacy.close();}
  const interrupted=await fixture({holdAt:1});
  try{
    await interrupted.ui.getByRole("button",{name:"Launch available (4)",exact:true}).click();
    await interrupted.ui.getByText("Sending 1 of 4…",{exact:true}).waitFor();
    await interrupted.page.waitForFunction(()=>window.launcherMessagesSeen===1);
    // The host never acknowledges the first request. Reopening must not resend.
    await interrupted.reload();
    await interrupted.ui.getByText("Resolve the uncertain invitation below before resuming. No automatic resend.",{exact:true}).waitFor();
    const batch=interrupted.store.launchBatch(leader,interrupted.teamId);
    assert.equal(batch.nextIndex,1);assert.equal(batch.state,"reconcile");
    assert.equal(interrupted.store.launchStatus(leader,interrupted.teamId,interrupted.tasks[1].id),null);
    const card=interrupted.ui.locator(".item").filter({has:interrupted.ui.getByRole("heading",{name:interrupted.tasks[0].title,exact:true})});
    await card.getByRole("button",{name:"Invalidate invitation",exact:true}).click();
    await card.getByRole("button",{name:"Confirm invalidation",exact:true}).click();
    await interrupted.ui.getByRole("button",{name:"Resume remaining agents",exact:true}).click();
    await interrupted.ui.getByText("3/4 host requests acknowledged. Waiting for actual worker claims.",{exact:true}).waitFor();
    assert.equal(interrupted.store.launchBatch(leader,interrupted.teamId).state,"complete");
    // All invitations emitted were unique, even across widget teardown.
    const prompts=interrupted.messages.map(m=>m.content[0].text);
    assert.equal(new Set(prompts).size,prompts.length);
    assert.deepEqual(interrupted.errors,[]);
  }finally{await interrupted.close();}
  const library=await fixture({count:1});
  try{
    await library.ui.getByRole("button",{name:"Library",exact:true}).click();
    await library.ui.getByRole("heading",{name:"Architect",exact:true}).waitFor();
    await library.ui.getByRole("button",{name:"New profile",exact:true}).click();
    await library.ui.getByLabel("Name",{exact:true}).fill("Research specialist");
    await library.ui.getByLabel("Instructions",{exact:true}).fill("Inspect assigned files; report evidence.");
    await library.ui.getByLabel("Skill labels (comma-separated)",{exact:true}).fill("research, verification");
    await library.ui.getByRole("button",{name:"Save profile",exact:true}).click();
    const card=library.ui.locator(".item").filter({has:library.ui.getByRole("heading",{name:"Research specialist",exact:true})});
    await card.getByRole("button",{name:"Details",exact:true}).click();
    await card.getByRole("button",{name:"Apply profile",exact:true}).click();
    await library.ui.getByRole("heading",{name:"Native lab",exact:true}).waitFor();
    await library.ui.getByRole("button",{name:"Save current team",exact:true}).click();
    await library.ui.getByLabel("Saved team name",{exact:true}).fill("Reusable research");
    await library.ui.getByRole("button",{name:"Save team template",exact:true}).click();
    await library.ui.getByRole("heading",{name:"Reusable research",exact:true}).waitFor();
    assert.equal(library.store.detail(leader,library.teamId,library.tasks[0].id).agentProfile.name,"Research specialist");
    await library.ui.locator("#more > summary").click();
    await library.ui.getByRole("button",{name:"Launcher Lab",exact:true}).click();
    await library.ui.getByText("Advertised by host",{exact:true}).waitFor();
    await library.ui.getByRole("button",{name:"Create 1-agent lab",exact:true}).waitFor();
    assert.deepEqual(library.errors,[]);
  }finally{await library.close();}
  console.log("team-native-launch-browser: ok (four sends, draft, recovery, queue resume, unsupported host, profiles and saved teams)");
}finally{await browser?.close();}
