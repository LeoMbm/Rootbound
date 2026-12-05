(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const el = (tag,text,cls) => {const n=document.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;};
  const btn = (label,fn,cls) => {const n=el("button",label,cls);n.type="button";n.addEventListener("click",fn);return n;};
  const box=(cls,...children)=>{const n=el("div",null,cls);n.append(...children);return n;};
  const row=(...n)=>box("row",...n),group=(...n)=>box("grow",...n),item=(...n)=>box("item",...n);
  const panel=(title,...n)=>box("panel",el("h2",title),...n);
  const muted=text=>el("p",text,"muted"),empty=text=>el("p",text,"empty");
  const time=t=>t?new Date(t).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"—";
  let data=null,events=[],cursor=0,selected=null,detail=null,gitInfo=null,filePreview=null,scanInfo=null,performanceInfo=null,tab="overview",form=null,activityFilter="all",newEvents=0;
  let ready=false,legacy=false,closed=false,paused=false,busy=false,writing=false,refreshQueued=false,intersecting=true,timer=null,failures=0,errorText="",mode="inline",modes=[],sequence=0;
  const pending=new Map(),active=new Set(["starting","running","stopping"]);
  // Correlate requests to this widget instance, not just its local sequence.
  const requestPrefix="teams-"+Array.from(crypto.getRandomValues(new Uint32Array(2)),n=>n.toString(16)).join("-")+"-";
  let nativeMessage=false,launching=false,launchSelection=new Set(),cancelSelection=null,launchNote="",launchRecovery=null,pauseLaunch=false,stopQueueConfirm=false,labBusy=false;
  let libraryData=null,libraryForm=null,libraryBusy=false,libraryError="",libraryProfile=null;
  const reservationStates=new Set(["dispatching","sent","draft","uncertain","joined"]);
  const views=[["overview","Overview"],["inbox","Inbox"],["tasks","Tasks"],["invites","Launch agents"],["lab","Launcher Lab"],["library","Agent Library"],["activity","Activity"],["review","Review"],["dependencies","Dependencies"],["resources","Resources"]];
  function request(method,params,timeout=30000){
    return new Promise((resolve,reject)=>{
      if(closed)return reject(new Error("Widget closed"));
      const id=requestPrefix+ ++sequence;
      const deadline=setTimeout(()=>{pending.delete(id);reject(new Error("Host request timed out"));},timeout);
      pending.set(id,{resolve,reject,deadline});
      window.parent.postMessage({jsonrpc:"2.0",id,method,params},"*");
    });
  }
  function unpack(result){const value=result?.structuredContent??result;if(result?.isError||value?.error)throw new Error(value?.error||"Tool call failed");if(!value||typeof value!=="object")throw new Error("Missing structured response");return value;}
  async function call(name,args){
    if(ready)return unpack(await request("tools/call",{name,arguments:args},name==="team.scan"?120000:30000));
    if(legacy&&window.openai?.callTool)return unpack(await window.openai.callTool(name,args));
    throw new Error("Direct calls unavailable. Ask ChatGPT to show team status.");
  }
  function notice(text=""){errorText=text;$("notice").hidden=!text;$("notice").className="notice";$("notice").textContent=text;}
  function connection(){
    $("connection").textContent=data?.team?(errorText?"Refresh needs attention":paused?"Updates paused":busy?"Refreshing…":"Snapshot · "+time(data.at))+" · "+data.team.role:"Choose a team";
    $("refresh").disabled=busy||!data?.team||!(ready||legacy);
    $("teams").disabled=writing||launching||busy||!(ready||legacy);
    $("pause").disabled=!data?.team||!(ready||legacy);$("pause").textContent=paused?"Resume":"Pause";
  }
  function hostContext(ctx={}){
    if(["light","dark"].includes(ctx.theme))document.documentElement.dataset.theme=ctx.theme;
    if(Array.isArray(ctx.availableDisplayModes))modes=ctx.availableDisplayModes;
    if(ctx.displayMode)mode=ctx.displayMode;
    document.body.dataset.mode=mode;
    $("expand").hidden=!modes.includes(mode==="fullscreen"?"inline":"fullscreen");
    $("expand").textContent=mode==="fullscreen"?"Inline":"Expand";
    $("pip").hidden=!modes.includes(mode==="pip"?"inline":"pip");$("pip").textContent=mode==="pip"?"Inline":"Mini view";
    render(true);
  }
  async function display(next){try{const result=ready?await request("ui/request-display-mode",{mode:next}):await window.openai?.requestDisplayMode?.({mode:next});if(result?.mode)hostContext({displayMode:result.mode});}catch(e){notice(e.message);}}
  function schedule(){
    clearTimeout(timer);
    if(closed||paused||document.hidden||!intersecting||!data?.team||!(ready||legacy))return;
    const working=data.tasks.some(t=>t.state==="claimed"||reservationStates.has(t.launch?.state)||["queued","provisioning","retrying"].includes(t.provisioning?.state)||t.operation||t.commands?.some(c=>active.has(c.status)));
    timer=setTimeout(()=>refresh(),failures?Math.min(60000,5000*2**failures):working?5000:15000);
  }
  function ingest(payload,reset=false){
    if(payload?.delta){
      if(!data?.team||data.team.id!==payload.teamId){if(data)data.versions=null;throw new Error("Dashboard delta has no matching initial state");}
      const p=payload.patch||{};
      const changes=Object.keys(p).length>0;
      const tasks=new Map(data.tasks.map(t=>[t.id,t]));
      for(const id of p.taskRemovals||[])tasks.delete(id);
      for(const task of p.taskUpserts||[])tasks.set(task.id,task);
      const {taskUpserts,taskRemovals,taskOrder,...sections}=p;
      payload={...data,...sections,tasks:taskOrder?taskOrder.map(id=>tasks.get(id)).filter(Boolean):[...tasks.values()],versions:payload.versions,events:payload.events,nextCursor:payload.nextCursor,hasMore:payload.hasMore,at:payload.at};
      if(!changes&&!payload.events?.length){data=payload;connection();return;}
    }
    if(!payload?.team){data=payload;events=[];cursor=0;selected=null;detail=null;libraryData=null;libraryForm=null;libraryProfile=null;libraryError="";launchSelection.clear();launchRecovery=null;launchNote="";cancelSelection=null;stopQueueConfirm=false;render(true);return;}
    const changed=data?.team?.id!==payload.team.id;
    if(changed||reset){launchSelection.clear();cancelSelection=null;launchNote="";launchRecovery=null;pauseLaunch=false;stopQueueConfirm=false;libraryData=null;libraryForm=null;libraryProfile=null;libraryError="";events=[];cursor=0;selected=null;detail=null;gitInfo=null;filePreview=null;scanInfo=null;performanceInfo=null;form=null;newEvents=0;}
    data={...payload,tasks:payload.tasks||[],members:payload.members||[]};
    const known=new Set(events.map(e=>e.seq));
    for(const e of payload.events||[])if(!known.has(e.seq)){events.push(e);known.add(e.seq);if(!changed&&!reset&&tab!=="activity"&&["joined","blocked","submitted","transferred","changes_requested","provisioning_failed","provisioning_ready","launch_joined","launch_claimed","launch_uncertain"].includes(e.kind))newEvents++;}
    events.sort((a,b)=>a.seq-b.seq);events=events.slice(-250);cursor=Math.max(cursor,payload.nextCursor||0);
    if(payload.detail?.id===selected)detail=payload.detail;
    else if(payload.detail===null)detail=null;
    if(selected&&!data.tasks.some(t=>t.id===selected)){selected=null;detail=null;}
    if(selected&&data.tasks.find(t=>t.id===selected)?.workspaceAuthorized===false){detail=null;gitInfo=null;}
    render(changed||reset);
  }
  async function refresh(force=false){
    if(closed||!data?.team||(!force&&(paused||document.hidden||!intersecting)))return;
    if(busy||writing){if(force)refreshQueued=true;return;}
    const teamId=data.team.id;busy=true;connection();
    try{
      let more=true;
      for(let i=0;more&&i<4;i++){
        const result=await call("team.dashboard",{teamId,after:cursor,...(selected?{taskId:selected}:{}),...(data.versions?{known:data.versions}:{})});
        if(closed||data?.team?.id!==teamId)return;
        ingest(result);more=result.hasMore;
      }
      failures=0;notice();
    }catch(e){failures++;notice("Refresh failed: "+e.message+". Last successful snapshot retained.");if(/session|metadata|authoriz|join the team/i.test(e.message)){paused=true;detail=null;gitInfo=null;scanInfo=null;performanceInfo=null;if(/authoriz|join the team/i.test(e.message)){data=null;events=[];cursor=0;$("body").replaceChildren(empty("Team access unavailable. Reopen from ChatGPT."));$("metrics").hidden=true;$("tabs").hidden=true;}}}
    finally{busy=false;connection();if(refreshQueued){refreshQueued=false;queueMicrotask(()=>refresh(true));}else schedule();}
  }
  const provisioning=t=>t.state==="pending"?t.provisioning:null;
  const attentionNeeded=t=>!!(t.state==="pending"&&["uncertain","dispatching"].includes(t.launch?.state)||t.blocker||t.state==="submitted"||t.state==="invalidated"||t.workspaceAuthorized===false||provisioning(t)?.state==="failed");
  const taskStatus=t=>provisioning(t)?.state==="failed"?["Provisioning failed","amber"]:provisioning(t)?.state==="retrying"?["Retrying snapshot","amber"]:provisioning(t)?.state==="provisioning"?["Preparing workspace","blue"]:provisioning(t)?.state==="queued"?["Workspace queued","muted"]:t.state==="invalidated"?["Rolled back","amber"]:t.workspaceAuthorized===false?["Access revoked","amber"]:t.blocker?["Blocked","amber"]:t.state==="submitted"?["Needs review","amber"]:t.state==="accepted"?["Accepted","green"]:t.waitingFor?.length?["Waiting on dependency","muted"]:t.state==="claimed"?["Claimed","blue"]:t.launch?.state==="uncertain"?["Delivery uncertain","amber"]:t.launch?.state==="dispatching"?["Delivery unconfirmed","amber"]:t.launch?.state==="draft"?["Draft prepared","muted"]:t.launch?.state==="sent"?["Waiting for worker","blue"]:t.launch?.state==="joined"?["Worker joined","blue"]:data?.setup?.launchQueue?.state!=="stopped"&&data?.setup?.launchQueue?.items.some(i=>i.taskId===t.id&&i.state==="queued")?["Queued to launch","muted"]:["Available","muted"];
  const status=t=>{const [label,color]=taskStatus(t);return el("span",label,"status "+color);};
  function progress(t){
    const p=t.progress;if(!p?.total)return muted("No explicit criteria");
    const bar=el("div",null,"bar");bar.setAttribute("role","img");bar.setAttribute("aria-label",p.verified+" verified, "+p.reported+" reported, "+p.total+" total");
    for(const [count,cls] of [[p.verified,"verified"],[p.reported,"reported"]]){const n=el("span",null,cls);n.style.width=count/p.total*100+"%";bar.append(n);}
    return box("",bar,muted(p.verified+"/"+p.total+" verified · "+p.reported+" awaiting verification"));
  }
  function choose(id){selected=id;detail=null;gitInfo=null;filePreview=null;form=null;if(tab!=="review")tab="tasks";render(true);refresh(true);}
  function taskRow(t){
    const n=item(row(group(btn(t.title,()=>choose(t.id),"link"),muted((t.owner||t.assignee||provisioning(t)?.worker||"Unassigned")+" · "+(t.mode==="readonly"?"Read-only":"Write workspace"))),status(t)),progress(t));
    if(t.blocker)n.append(el("p",t.blocker,"amber"));
    if(t.launch)n.append(muted("Native launch · "+launchLabel(t.launch.state)+" · attempt "+t.launch.attempt));
    const p=provisioning(t);
    if(p){if(p.message)n.append(el("p",p.message,"amber"));else if(p.phase)n.append(muted(p.phase+(p.attempt?" · attempt "+p.attempt+"/"+(p.maxAttempts||3):"")));if(p.paths?.length)n.append(muted(p.paths.join(" · ")));}
    if(t.waitingFor?.length)n.append(muted("Waiting for "+t.waitingFor.map(id=>data.tasks.find(x=>x.id===id)?.title||id).join(", ")));
    if(t.agentProfile)n.append(muted(t.agentProfile.name+" · v"+t.agentProfile.version));
    if(t.operation)n.append(muted((t.operation.phase==="queued"?"Queued: ":"Tool request: ")+(t.operation.label||t.operation.tool)));
    if(t.lastActivity)n.append(muted("Last observed: "+activityLabel(t.lastActivity)+" · "+time(t.lastActivity.at)));return n;
  }
  function activityLabel(a){
    return a.label||({task_created:"Task created",profile_applied:"Profile assigned",launch_requested:"Invitation prepared",launch_sent:"Host acknowledged",launch_draft:"Draft requested",launch_joined:"Worker joined",launch_claimed:"Task claimed",claimed:"Task claimed",operation:"Tool operation",criterion_report:"Evidence reported",criterion_verify:"Evidence verified",submitted:"Submitted",accepted:"Accepted",blocked:"Blocker raised",provisioning_failed:"Workspace preparation failed",released:"Released",transferred:"Transferred"})[a.kind]||a.kind.replaceAll("_"," ");
  }
  function inboxEntries(){
    const entries=[];
    for(const t of data.tasks){
      if(t.workspaceAuthorized===false)entries.push({t,kind:"access",title:"Workspace access revoked",description:"Verify local project permissions before continuing.",priority:0});
      if(t.blocker)entries.push({t,kind:"blocker",title:"Worker needs help",description:t.blocker,priority:0});
      if(provisioning(t)?.state==="failed")entries.push({t,kind:"provisioning",title:"Workspace preparation failed",description:provisioning(t).message||"Inspect the provisioning error.",priority:0});
      if(t.state==="pending"&&["uncertain","dispatching"].includes(t.launch?.state))entries.push({t,kind:"launch",title:"Launch needs reconciliation",description:"Verify the original conversation before invalidating or resuming.",priority:1});
      if(t.state==="submitted")entries.push({t,kind:"review",title:"Ready for review",description:"Inspect the submitted result and verify its criteria.",priority:1});
      if(t.state==="invalidated")entries.push({t,kind:"rollback",title:"Integrated result rolled back",description:"Inspect the task and downstream dependencies.",priority:0});
    }
    return entries.sort((a,b)=>a.priority-b.priority||(b.t.lastActivity?.at??0)-(a.t.lastActivity?.at??0));
  }
  function inboxView(compact=false){
    const entries=inboxEntries(),n=panel(compact?"Needs attention":"Agent Inbox",muted(entries.length+" unresolved items · derived from current task state"));
    for(const e of (compact?entries.slice(0,4):entries)){
      const action=btn(e.kind==="review"?"Review submission":e.kind==="launch"?"Resolve launch":"Inspect task",()=>{
        if(e.kind==="launch"){tab="invites";render(true);}else{tab=e.kind==="review"?"review":"tasks";choose(e.t.id);}
      });
      n.append(item(row(group(el("h3",e.title),muted(e.t.title+" · "+(e.t.owner||e.t.launch?.workerName||"Unassigned"))),el("span",e.priority===0?"Action needed":"To review","status amber")),el("p",e.description),action));
    }
    if(!entries.length)n.append(empty("You're caught up. No blockers, failed workspaces or submissions to review."));
    if(compact&&entries.length>4)n.append(btn("Open inbox",()=>{tab="inbox";render(true);}));
    return n;
  }
  function agentMonitor(){
    const assigned=data.tasks.filter(t=>t.owner||t.launch||t.operation||t.provisioning);
    const n=panel("Agent monitor",muted("Observed tool and task activity, not live model-thinking status."));
    for(const t of assigned){
      const worker=t.owner||t.launch?.workerName||t.provisioning?.worker||"Unassigned";
      const line=item(row(group(btn(t.title,()=>choose(t.id),"link"),muted(worker+(t.agentProfile?" · "+t.agentProfile.name:""))),status(t)),progress(t));
      const last=t.lastActivity;
      if(last){const seconds=Math.max(0,Math.floor(((data.at??Date.now())-last.at)/1000));const ago=seconds<60?seconds+" s ago":Math.floor(seconds/60)+" min ago";line.append(muted(activityLabel(last)+" · "+ago+" · "+time(last.at)));}
      if(t.operation)line.append(muted((t.operation.phase==="queued"?"Queued: ":"Tool request: ")+(t.operation.label||t.operation.tool)));
      if(t.launch?.claimedAt!=null)line.append(muted("Claim confirmed "+time(t.launch.claimedAt)+" · "+((t.launch.claimedAt-t.launch.created)/1000).toFixed(1)+" s from launch preparation"));
      else if(t.launch)line.append(muted(launchLabel(t.launch.state)));
      n.append(line);
    }
    if(!assigned.length)n.append(empty("No workers observed yet."));
    return n;
  }
  function overview(){
    const attention=data.tasks.filter(attentionNeeded);
    const visibleAttention=mode==="pip"?attention.slice(0,3):attention;
    const alerts=inboxView(true);
    if(data.team.role==="leader"&&data.tasks.some(t=>t.mode==="write"&&t.state==="pending")&&data.setup?.automatic===false)alerts.append(item(el("p","Automatic workspaces are not enabled for this project.","amber"),muted("Run rootbound teams enable PROJECT once locally, then restart Rootbound.")));
    if(data.team.role==="leader"&&data.tasks.some(t=>t.state==="pending"))alerts.append(btn("Invite workers",()=>{tab="invites";render(true);},"primary"));
    if(data.team.role==="leader")alerts.append(btn("Check launcher compatibility",()=>{tab="lab";render(true);}));
    if(attention.length>visibleAttention.length)alerts.append(muted((attention.length-visibleAttention.length)+" more · expand to see all"));
    const members=panel("Members");
    const pendingSetup=data.tasks.filter(t=>provisioning(t)&&["queued","provisioning","retrying"].includes(t.provisioning.state));
    if(pendingSetup.length)alerts.append(panel("Preparing workspaces",...pendingSetup.map(taskRow)));
    const displayed=mode==="pip"?data.members.filter(m=>data.tasks.some(t=>(t.owner===m.name&&["claimed","submitted"].includes(t.state)||provisioning(t)?.worker===m.name&&["queued","provisioning","retrying","failed"].includes(t.provisioning.state)))).slice(0,4):data.members;
    for(const m of displayed){
      const tasks=data.tasks.filter(t=>t.owner===m.name&&["claimed","submitted"].includes(t.state));
      members.append(item(row(group(el("h3",m.name+(m.self?" (you)":"")),muted((m.leader?"Leader":"Worker")+" · last observed "+time(m.seen))),el("span",tasks.length?"Assigned":m.leader?"Coordinator":"No active task","status muted")),...tasks.map(taskRow)));
    }
    if(mode==="pip")members.append(muted(data.members.length+" total members · expand for full roster"));
    return box("stack",box(mode==="pip"?"stack":"columns",alerts,agentMonitor()),members);
  }
  function timeline(){
    const n=panel("Activity",muted("Latest 250 observed events · not model-thinking telemetry"));
    const filters=box("actions");for(const [key,label] of [["all","All"],["messages","Messages & memory"],["work","Work events"]]){const b=btn(label,()=>{activityFilter=key;render(true);});b.setAttribute("aria-pressed",String(key===activityFilter));filters.append(b);}n.append(filters);
    if(!events.length)n.append(empty("No events observed."));
    const names={joined:"Member joined",left:"Member left",created:"Team created",task_created:"Task created",assigned:"Task assigned",claimed:"Task claimed",submitted:"Submitted",accepted:"Accepted",changes_requested:"Changes requested",blocked:"Blocker raised",blocker_resolved:"Blocker resolved",transferred:"Task transferred",criterion_report:"Evidence reported",criterion_verify:"Criterion verified",criterion_reopen:"Criterion reopened",released:"Task released",provisioning_queued:"Workspace queued",provisioning_retrying:"Snapshot retry",provisioning_failed:"Provisioning failed",provisioning_ready:"Workspace ready",future_exclusion_added:"Future exclusion approved",launch_requested:"Launch requested",launch_sent:"Host acknowledged send",launch_draft:"Host acknowledged draft",launch_uncertain:"Launch outcome uncertain",launch_joined:"Worker joined",launch_claimed:"Worker claimed exact task",launch_cancelled:"Invitation invalidated"};
    for(const e of [...events].reverse().filter(e=>activityFilter==="all"||(activityFilter==="messages")===["message","memory"].includes(e.kind))){
      const b=e.body||{},t=data.tasks.find(x=>x.id===b.taskId),title=e.kind==="operation"?(b.label||b.tool)+" · "+b.outcome:e.kind==="command_state"?"Command "+b.status:names[e.kind]||e.kind;
      n.append(box("event",el("span",time(e.created),"muted mono"),group(el("h3",e.name+" · "+title),muted([t?.title,b.to,b.text,b.note,b.message,b.relative,b.file,b.paths?.join(", "),b.commitSha?.slice(0,12),b.durationMs!=null?b.durationMs+" ms":null,b.exitCode!=null?"exit "+b.exitCode:null].filter(Boolean).join(" · ")))));
    }
    n.append(btn("Write team message",()=>openForm({kind:"message",options:["",...data.members.filter(m=>!m.self).map(m=>m.name)]})));if(form?.kind==="message")n.append(formView());return n;
  }
  function openForm(config){form=config;render(true);}
  async function mutate(name,args){
    if(writing)throw new Error("Another action is running");
    writing=true;clearTimeout(timer);let success=false;
    try{
      const response=await call(name,{teamId:data.team.id,...args});
      if(response.id===selected&&Array.isArray(response.criteria))detail=response;
      form=null;notice();success=true;render(true);
    }catch(e){notice("Action failed: "+e.message);throw e;}
    finally{
      writing=false;
      if(success){await refresh(true);if(!form)render(true);}
      else schedule();
    }
  }
  function formView(){
    const config=form,f=el("form",null,"form");let select=null;
    if(config.summary)f.append(el("p",config.summary));
    if(config.options){const l=el("label",config.kind==="message"?"Address to (visible to team)":config.kind==="template"?"Workflow template":"Choose a worker");select=el("select");for(const value of config.options){const o=el("option",value||(config.kind==="message"?"Everyone":"Unassigned"));o.value=value;select.append(o);}l.append(select);f.append(l);}
    const label=el("label",config.kind==="blocker"?"Blocker reason":config.kind==="message"?"Team message":config.kind==="template"?"Scope and context for the workflow":config.kind==="exclude_future"?"Relative file or folder to exclude":"Evidence or decision note"),note=el("textarea");
    note.required=!["assign","integrate","rollback"].includes(config.kind);note.maxLength=config.kind==="blocker"?1000:config.kind==="template"?6000:8000;if(config.kind==="exclude_future")note.value=config.relative||"";label.append(note);if(!["assign","integrate","rollback"].includes(config.kind))f.append(label);
    const submit=el("button",config.kind==="review"&&config.accept?"Confirm acceptance":"Confirm","primary");submit.type="button";
    f.append(row(submit,btn("Cancel",()=>{form=null;render(true);})));
    const submitAction=async e=>{
      e.preventDefault();
      if(submit.disabled||writing||!f.reportValidity())return;
      submit.disabled=true;
      const args=config.taskId?{taskId:config.taskId}:{},value=note.value.trim();let name;
      switch(config.kind){
        case "message":name="team.messages";args.text=value;if(select.value)args.to=select.value;break;
        case "template":name="team.tasks";Object.assign(args,{action:"template",template:select.value,brief:value});break;
        case "review":name="team.review";Object.assign(args,{accept:config.accept,note:value});break;
        case "assign":name="team.tasks";Object.assign(args,{action:"assign",memberName:select.value||null});break;
        case "integrate":name="team.integrate";Object.assign(args,{action:"apply",digest:config.digest,confirmed:true});break;
        case "rollback":name="team.integrate";Object.assign(args,{action:"rollback",confirmed:true});break;
        case "exclude_future":name="team.control";Object.assign(args,{action:"exclude_future",relative:value,confirmed:true});break;
        case "release":name="team.tasks";Object.assign(args,{action:"release",note:value});break;
        case "transfer":name="team.control";Object.assign(args,{action:"transfer",memberName:select.value,note:value});break;
        case "blocker":name="team.control";Object.assign(args,{action:"blocker",reason:value});break;
        default:name="team.control";Object.assign(args,{action:config.kind,criterionId:config.criterionId,note:value});
      }
      try{await mutate(name,args);}catch{submit.disabled=false;}
    };
    // MCP hosts can sandbox native form submission. Explicit button handling
    // also works in an allow-scripts-only iframe and never navigates the frame.
    submit.addEventListener("click",submitAction);
    f.addEventListener("submit",submitAction);
    return f;
  }
  function inspector(){
    const t=data.tasks.find(x=>x.id===selected);if(!t)return panel("Task inspector",empty("Select a task to inspect its brief and evidence."));
    const n=panel(t.title,row(status(t),muted(t.mode)));
    if(t.workspaceAuthorized===false){n.append(empty("Workspace access revoked."));return n;}
    if(!detail||detail.id!==t.id){n.append(empty("Loading task details…"));return n;}
    const d=detail,leader=data.team.role==="leader",owner=data.members.find(m=>m.self)?.name===t.owner;
    const p=provisioning(t);
    if(p){
      const diagnostic=item(el("h3","Workspace provisioning"),muted([p.worker,p.phase,p.attempt?"Attempt "+p.attempt+"/"+(p.maxAttempts||3):null,time(p.updated)].filter(Boolean).join(" · ")));
      if(p.message)diagnostic.append(el("p",p.message,"amber"));
      for(const file of p.paths||[])diagnostic.append(el("p",file,"mono"));
      if(p.state==="failed"){
        diagnostic.append(muted("No task ownership was granted by this failure. Ask the same worker conversation to claim the exact task again."));
        const retry="Retry claiming ONLY task "+t.id+" in team "+data.team.id+" using Rootbound Teams. Do not select another task or edit the original project.";
        const area=el("textarea");area.value=retry;area.readOnly=true;area.setAttribute("aria-label","Retry invitation");
        const copy=btn("Copy retry prompt",async()=>{try{await navigator.clipboard.writeText(retry);copy.textContent="Copied";}catch{area.focus();area.select();copy.textContent="Selected · copy manually";}});
        diagnostic.append(area,copy);
        if(leader){
          if(data.setup?.allowUiExclusions)diagnostic.append(btn("Exclude from future snapshots",()=>openForm({kind:"exclude_future",taskId:t.id,relative:p.paths?.[0]||"",summary:"Only future snapshots will use this exclusion. Existing workspaces and their reviews keep their original rules. Confirm that the path is an artifact, not project content."})));
          else diagnostic.append(muted("To change exclusions, use the local Teams settings. UI changes require explicit local --allow-ui-exclusions consent."));
        }
      }
      n.append(diagnostic);
    }
    n.append(item(el("h3","Brief"),el("p",d.brief,"scrolltext")));
    const criteria=item(el("h3","Acceptance criteria"));
    if(!d.criteria?.length)criteria.append(empty("No explicit criteria."));
    for(const c of d.criteria||[]){
      const line=item(row(group(el("h3",c.title),muted(c.state)),el("span",c.state==="verified"?"✓":c.state==="reported"?"●":"○","status")));
      if(c.evidence)line.append(el("p",c.evidence,"scrolltext muted"));if(c.review)line.append(muted("Review: "+c.review));
      const actions=box("actions"),add=(label,kind)=>actions.append(btn(label,()=>openForm({kind,taskId:t.id,criterionId:c.id})));
      if(owner&&t.state==="claimed"&&c.state!=="verified")add("Report evidence","report");
      if(leader&&["claimed","submitted"].includes(t.state)){if(c.state==="reported")add("Verify","verify");if(c.state!=="pending")add("Reopen","reopen");}
      if(actions.childNodes.length)line.append(actions);criteria.append(line);
    }
    n.append(criteria);
    if(d.result)n.append(item(el("h3","Submission"),el("p",d.result,"scrolltext")));
    if(d.review)n.append(item(el("h3","Review note"),el("p",d.review,"scrolltext")));
    if(t.workspace_kind==="files"&&t.managed?.status!=="cleaned")n.append(item(el("h3","File evidence"),muted("Managed "+(t.managed?.mode||"snapshot")+" · no Git commit required"),btn("Inspect file changes",async()=>{
      try{const id=t.id,result=await call("team.inspect",{teamId:data.team.id,taskId:id,gitEvidence:true});if(selected===id){gitInfo=result;render(true);}}catch(e){notice(e.message);}
    })));
    if(gitInfo?.id===t.id&&gitInfo.files){const plan=gitInfo.files;const review=item(el("h3","File integration preview"),muted(plan.totalChanges+" changed files · "+plan.conflicts.length+" conflicts"));
      for(const change of plan.changes)review.append(row(group(btn(change.file,async()=>{
        try{const id=t.id,result=await call("team.inspect",{teamId:data.team.id,taskId:id,file:change.file});if(selected===id){filePreview=result.preview;render(true);}}catch(e){notice(e.message);}
      },"link mono")),el("span",change.kind,"status "+(change.kind==="deleted"?"amber":"blue"))));
      if(filePreview&&plan.changes.some(c=>c.file===filePreview.file)){
        const view=panel(filePreview.file);
        for(const [label,part] of [["Original",filePreview.original],["Proposed",filePreview.proposed]]){
          view.append(el("h3",label),el("pre",part.text??part.unavailable??(part.binary?"Binary file · "+part.size+" bytes":"Not present"),"scrolltext"));
          if(part.truncated)view.append(muted("Text preview truncated at 16 KB"));
        }
        view.append(btn("Close file preview",()=>{filePreview=null;render(true);}));
        review.append(view);
      }
      if(plan.conflicts.length)review.append(el("p","Original changed: "+plan.conflicts.join(", "),"amber"));
      if(plan.truncated)review.append(muted("Preview truncated; inspect remaining files in ChatGPT before integrating."));
      if(plan.baselineSkipped?.length)review.append(muted("Excluded paths at provisioning: "+plan.baselineSkipped.slice(0,12).join(", ")));
      if(plan.skipped?.length)review.append(muted("Excluded workspace paths are not integrated: "+plan.skipped.slice(0,12).join(", ")));
      if(leader&&t.state==="submitted"&&!t.managed?.integrated&&!plan.conflicts.length&&!plan.truncated&&plan.digest===d.submission_digest&&!d.criteria?.some(c=>c.state!=="verified"))review.append(btn("Integrate reviewed files",()=>openForm({kind:"integrate",taskId:t.id,digest:plan.digest,summary:plan.totalChanges+" files will be applied to the original project. Backups are retained."}),"primary"));
      n.append(review);
    }
    if(t.branch)n.append(item(el("h3","Git evidence"),el("p",t.branch,"mono"),muted(d.commit_sha||"No submitted commit"),btn("Inspect committed changes",async()=>{
      try{const id=t.id,result=await call("team.inspect",{teamId:data.team.id,taskId:id,gitEvidence:true});if(selected===id){gitInfo=result;render(true);}}catch(e){notice(e.message);}
    })));
    if(gitInfo?.id===t.id&&gitInfo.git)n.append(item(muted("Observed HEAD · "+gitInfo.git.head),muted(gitInfo.git.dirty?"Uncommitted changes present":"Clean at inspection"),el("pre",gitInfo.git.stats||"No committed changes","scrolltext"),el("pre",gitInfo.git.diff||"No committed diff","scrolltext"),...(gitInfo.git.diffTruncated?[muted("Diff preview truncated; inspect full diff in ChatGPT.")]:[])));
    const controls=box("actions"),workers=data.members.filter(m=>!m.leader).map(m=>m.name);
    if(leader&&t.state==="pending")controls.append(btn("Assign",()=>openForm({kind:"assign",taskId:t.id,options:["",...workers]})));
    if(t.state==="claimed"&&(leader||owner)){
      controls.append(btn(t.blocker?"Update blocker":"Report blocker",()=>openForm({kind:"blocker",taskId:t.id})));
      if(t.blocker)controls.append(btn("Resolve blocker",()=>mutate("team.control",{action:"blocker",taskId:t.id,reason:null}).catch(()=>{})));
      controls.append(btn("Release task",()=>openForm({kind:"release",taskId:t.id})));
      const eligible=workers.filter(name=>name!==t.owner&&!data.tasks.some(x=>x.owner===name&&["claimed","submitted"].includes(x.state)));
      if(leader&&eligible.length)controls.append(btn("Transfer task",()=>openForm({kind:"transfer",taskId:t.id,options:eligible})));
    }
    if(leader&&t.state==="submitted"){
      const accept=btn("Accept",()=>openForm({kind:"review",taskId:t.id,accept:true}),"primary");accept.disabled=!!d.criteria?.some(c=>c.state!=="verified")||(t.workspace_kind==="files"&&!t.managed?.integrated);
      controls.append(accept,btn("Request changes",()=>openForm({kind:"review",taskId:t.id,accept:false})));
      if(t.workspace_kind==="files"){
        n.append(muted("Inspect and integrate the reviewed files before accepting. Backups are retained."));
        if(t.managed?.integrated)controls.append(btn("Rollback integration",()=>openForm({kind:"rollback",taskId:t.id,summary:"Restore original file versions if they still match the integrated submission."})));
      }else if(t.mode==="write")n.append(muted("Acceptance requires the submitted commit already merged. No automatic merge."));
    }
    if(controls.childNodes.length)n.append(controls);if(form?.taskId===t.id)n.append(formView());return n;
  }
  function tasksView(review=false){
    const tasks=review?data.tasks.filter(t=>t.state==="submitted"):data.tasks;
    const list=panel(review?"Review queue":"Task board",...(tasks.length?tasks.map(taskRow):[empty(review?"Nothing to review.":"No tasks yet.")]));
    if(!review&&data.team.role==="leader"){list.append(btn("Invite workers",()=>{tab="invites";render(true);}));list.append(btn("Add workflow template",()=>openForm({kind:"template",options:["research","delivery","audit"]})));if(form?.kind==="template")list.append(formView());}
    return box("columns",list,inspector());
  }
  function launchLabel(state){
    return ({dispatching:"Request prepared · delivery unconfirmed",sent:"Host acknowledged · waiting for worker",draft:"Draft requested · choose model and send",uncertain:"Delivery uncertain · reconcile before retry",joined:"Worker joined · claim not yet confirmed",claimed:"Worker claimed task",cancelled:"Invitation invalidated"})[state]||state;
  }
  function launchEligible(t){return t.state==="pending"&&!t.assignee&&!t.waitingFor?.length&&!reservationStates.has(t.launch?.state);}
  function copyPrompt(prompt,title){
    const area=el("textarea");area.value=prompt;area.readOnly=true;area.setAttribute("aria-label",title);
    const copy=btn("Copy prompt",async()=>{try{await navigator.clipboard.writeText(prompt);copy.textContent="Copied";}catch{area.focus();area.select();copy.textContent="Selected · copy manually";}});
    return box("stack",area,copy);
  }
  function manualInvite(task){
    return "Use Rootbound Teams. Join team "+data.team.id+" as "+(task.assignee||task.title.slice(0,60)+" "+task.id.slice(0,6))+". Use team.join with claimTaskId "+task.id+" to claim that exact task together. Read the brief, criteria and any agentProfile returned by the claim. If a profile names skills, check the available skills with the authorized skill tools and use only relevant installed skills. Execute only the assigned task, report evidence and submit. Never modify the original project or integrate changes.";
  }
  function setQueue(queue){if(data?.setup)data.setup={...data.setup,launchQueue:queue};}
  function updateLaunch(taskId,launch){
    const task=data?.tasks.find(t=>t.id===taskId);if(task)task.launch=launch;
  }
  async function launchBatch(taskIds,launchMode,resume=null){
    if(launching||writing||closed||!ready||!nativeMessage||data?.team?.role!=="leader")return;
    if(!resume&&(!taskIds.length||taskIds.length>4||(launchMode==="draft"&&taskIds.length!==1)))return;
    const teamId=data.team.id;launching=true;writing=true;pauseLaunch=false;clearTimeout(timer);
    let queue=resume;
    launchNote="Preparing launch queue…";render(true);
    try{
      if(!queue)queue=await call("team.launch",{teamId,action:"batch_start",taskIds,mode:launchMode,confirmed:true});
      if(closed||data?.team?.id!==teamId)return;
      setQueue(queue);render(true);
      while(queue.state==="ready"&&!pauseLaunch&&!closed&&data?.team?.id===teamId){
        const position=queue.nextIndex;
        const next=await call("team.launch",{teamId,action:"batch_next",batchId:queue.id,index:position,confirmed:true});
        if(closed||data?.team?.id!==teamId)break;
        queue=next.batch;setQueue(queue);
        const taskId=next.taskId,prepared=next.prepared;
        if(!prepared){launchNote="A task became unavailable and was skipped.";render(true);continue;}
        const launchId=prepared.launch.id;
        updateLaunch(taskId,prepared.launch);
        launchNote="Sending "+(position+1)+" of "+queue.items.length+"…";render(true);
        let outcome="uncertain",diagnostic=null;
        try{
          if(closed||data?.team?.id!==teamId){diagnostic="interrupted";throw new Error("Launcher context changed");}
          const result=await request("ui/message",{role:"user",content:[{type:"text",text:prepared.prompt}],_meta:{"openai/message":{target:"new",send:queue.mode==="send"}}},30000);
          if(!result||typeof result!=="object"||result.isError||result.error){diagnostic="invalid_response";throw new Error("Host did not acknowledge the request");}
          outcome=queue.mode==="send"?"sent":"draft";
        }catch(error){
          diagnostic=diagnostic||(/timed out/i.test(error.message)?"timeout":/closed/i.test(error.message)?"interrupted":"rejected");
        }
        let receipt;
        try{receipt=await call("team.launch",{teamId,action:"receipt",taskId,launchId,outcome,...(diagnostic?{diagnostic}:{})});}
        catch{launchNote="Receipt not recorded. The reservation remains; refresh and reconcile before retrying.";break;}
        if(closed||data?.team?.id!==teamId)break;
        updateLaunch(taskId,receipt);queue={...queue,items:queue.items.map((entry,i)=>i===position?{...entry,state:receipt.state}:entry),
          state:["dispatching","uncertain"].includes(receipt.state)?"reconcile":queue.nextIndex>=queue.items.length?"complete":"ready"};
        setQueue(queue);
        if(outcome==="uncertain"&&queue.state==="reconcile"){
          launchNote="Delivery uncertain. Remaining tasks were not launched. Refresh and reconcile before retrying.";render(true);break;
        }
        const acknowledged=queue.items.filter(item=>["sent","draft","joined","claimed"].includes(item.state)).length;
        launchSelection.delete(taskId);
        launchNote=acknowledged+"/"+queue.items.length+" host requests acknowledged. Waiting for actual worker claims.";render(true);
        if(queue.mode==="draft")break;
      }
      if(pauseLaunch&&queue?.state==="ready")launchNote="Queue paused. Remaining tasks are saved; resume when ready.";
    }catch(error){launchNote="Launch stopped: "+error.message+". Refresh before retrying.";}
    finally{
      launching=false;writing=false;
      if(!closed&&data?.team?.id===teamId){await refresh(true);render(true);schedule();}
    }
  }
  async function stopQueue(queue){
    if(launching||writing)return;
    const teamId=data.team.id;writing=true;
    try{const result=await call("team.launch",{teamId,action:"batch_stop",batchId:queue.id,confirmed:true});
      if(data?.team?.id===teamId){setQueue(result);stopQueueConfirm=false;launchNote="Remaining launches discarded. Existing invitations and workers were not stopped.";}
    }catch(error){notice(error.message);}
    finally{writing=false;if(data?.team?.id===teamId){await refresh(true);render(true);}}
  }
  function queueView(queue){
    const n=panel("Launch queue",muted(queue.nextIndex+" of "+queue.items.length+" dispatch attempts prepared · "+queue.state));
    for(const entry of queue.items){
      const title=data.tasks.find(t=>t.id===entry.taskId)?.title||"Task";
      n.append(row(group(el("strong",title),muted(entry.skipped||"")),el("span",entry.state==="queued"?(queue.state==="stopped"?"Discarded":"Not sent"):entry.state==="skipped"?"Skipped":entry.state==="superseded"?"Invitation replaced":launchLabel(entry.state),"status "+(entry.state==="claimed"?"green":entry.state==="uncertain"?"amber":"muted"))));
    }
    if(launching){
      const pause=btn(pauseLaunch?"Pausing after this request…":"Pause after current request",()=>{pauseLaunch=true;render(true);});pause.disabled=pauseLaunch;n.append(pause);
    }else if(["ready","reconcile"].includes(queue.state)){
      if(queue.state==="ready"){
        const resume=btn("Resume remaining agents",()=>launchBatch([],queue.mode,queue),"primary");resume.disabled=writing||!ready||!nativeMessage;n.append(resume);
      }else n.append(el("p","Resolve the uncertain invitation below before resuming. No automatic resend.","amber"));
      if(stopQueueConfirm)n.append(muted("Discard only the unsent portion of this queue?"),row(btn("Confirm discard",()=>stopQueue(queue)),btn("Keep queue",()=>{stopQueueConfirm=false;render(true);})));
      else n.append(btn("Discard remaining queue",()=>{stopQueueConfirm=true;render(true);}));
    }
    return n;
  }
  async function createLab(size){
    if(labBusy||writing||launching||data?.team?.role!=="leader")return;
    const teamId=data.team.id;labBusy=true;writing=true;render(true);
    try{
      const result=await call("team.launch",{teamId,action:"lab_create",size,confirmed:true});
      if(!closed&&data?.team?.id===teamId){tab="lab";ingest(result,true);}
    }catch(error){notice(error.message);}
    finally{labBusy=false;writing=false;render(true);schedule();}
  }
  function labView(){
    const n=panel("Native Launcher Lab",muted("Verify the real host, not only the local transport. No code changes, commands or workspace copies in a diagnostic team."));
    const leader=data.team.role==="leader",lab=data.setup?.lab,tasks=lab?data.tasks:[];
    const joined=tasks.filter(t=>t.launch?.joinedAt!=null||["joined","claimed"].includes(t.launch?.state));
    const claimed=tasks.filter(t=>t.launch?.claimedAt!=null||t.launch?.state==="claimed");
    const submitted=tasks.filter(t=>["submitted","accepted"].includes(t.state));
    for(const [name,value] of [
      ["MCP widget transport",ready?"Connected":legacy?"Legacy bridge":"Not established"],
      ["Session identity and project access",data.team?"Verified by team snapshot":"Unverified"],
      ["Native message capability",ready&&nativeMessage?"Advertised by host":"Not advertised"],
      ["Separate worker handshakes",lab?joined.length+"/"+lab.expected:"Not tested"],
      ["Exact native task claims",lab?claimed.length+"/"+lab.expected:"Not tested"],
      ["Diagnostic submissions",lab?submitted.length+"/"+lab.expected:"Not tested"],
    ])n.append(row(group(el("strong",name)),muted(value)));
    if(lab){
      const elapsed=claimed.map(t=>t.launch?.claimedAt!=null?t.launch.claimedAt-t.launch.created:null).filter(v=>v!=null);
      if(elapsed.length)n.append(muted("Observed launch-to-claim: "+elapsed.map(ms=>(ms/1000).toFixed(1)+" s").join(" · ")));
      n.append(muted("Distinct claims establish separate workers; they do not prove simultaneous model generation. Inspect ChatGPT activity separately."));
      n.append(btn("Open diagnostic launcher",()=>{tab="invites";render(true);},"primary"));
    }
    if(leader){
      const one=btn("Create 1-agent lab",()=>createLab(1)),four=btn("Create 4-agent lab",()=>createLab(4));
      one.disabled=four.disabled=writing||launching||labBusy;n.append(row(one,four),muted("Creates a separate read-only team on this authorized project. Launch requires a second explicit click."));
    }
    return n;
  }
  async function recoverInvite(task){
    if(writing||launching)return;
    const teamId=data.team.id;
    try{
      const response=await call("team.launch",{teamId,action:"invitation",taskId:task.id,launchId:task.launch.id});
      if(data?.team?.id!==teamId)return;
      launchRecovery={taskId:task.id,id:task.launch.id,prompt:response.prompt};render(true);
    }catch(error){notice(error.message);}
  }
  async function cancelInvitation(task){
    if(writing||launching)return;
    const teamId=data.team.id;writing=true;
    try{
      await call("team.launch",{teamId,action:"cancel",taskId:task.id,launchId:task.launch.id,confirmed:true});
      cancelSelection=null;launchRecovery=null;launchNote="Invitation invalidated. An old prompt cannot claim this task.";
    }catch(error){notice(error.message);}
    finally{writing=false;await refresh(true);render(true);}
  }
  function invites(){
    const n=panel("Native Agent Launcher",muted("Launch independent ChatGPT conversations from this team. A host acknowledgement is not proof of a running agent."));
    if(data.team.role!=="leader"){n.append(empty("Only the coordinator can launch agents. Return to the original leader conversation."));return n;}
    n.append(muted("Model selection belongs to ChatGPT. Direct launch uses the host's available default; an editable draft lets you choose any model and reasoning level available to your account before sending."));
    const capable=ready&&nativeMessage;
    if(!capable)n.append(el("p","This client has not advertised native messaging. Manual invitations remain available; no automatic sending will be attempted.","amber"));
    if(launchNote){const note=el("p",launchNote,"notice");note.setAttribute("role","status");n.append(note);}
    const queue=data.setup?.launchQueue;
    if(queue)n.append(queueView(queue));
    const queueOpen=queue&&["ready","reconcile"].includes(queue.state);
    const eligible=data.tasks.filter(launchEligible);
    for(const id of [...launchSelection])if(!eligible.some(t=>t.id===id))launchSelection.delete(id);
    if(capable&&eligible.length&&!queueOpen){
      const chosen=[...launchSelection],count=chosen.length;
      const all=btn("Select up to 4 available",()=>{launchSelection=new Set(eligible.slice(0,4).map(t=>t.id));render(true);});
      const launch=btn("Launch selected ("+count+")",()=>launchBatch([...launchSelection],"send"),"primary");
      launch.disabled=launching||writing||!count||count>4;all.disabled=launching||writing;
      const quick=btn("Launch available ("+Math.min(4,eligible.length)+")",()=>launchBatch(eligible.slice(0,4).map(t=>t.id),"send"),"primary");quick.disabled=launching||writing;
      if(!count)n.append(quick);
      n.append(row(all,launch),muted("Up to four new conversations per click. First validate a single agent on this client; if the host rejects or times out, the batch stops."));
    }
    const show=data.tasks.filter(t=>t.state==="pending"||t.launch);
    for(const task of show){
      const l=task.launch,available=launchEligible(task);
      const card=item(row(group(el("h3",task.title),muted(task.mode==="write"?"Isolated workspace when locally enabled":"Read-only · no extra workspace")),status(task)));
      if(l){card.append(muted(launchLabel(l.state)+" · attempt "+l.attempt+" · "+time(l.updated)));if(l.diagnostic)card.append(el("p",({timeout:"Host request timed out; delivery is unknown.",rejected:"Host rejected the request. This client may not support new-chat sending.",invalid_response:"Host returned an unexpected response.",interrupted:"Widget was interrupted before acknowledgement."})[l.diagnostic]||"Delivery unknown","amber"));}
      if(task.state==="pending"&&reservationStates.has(l?.state)){
        if(l.state==="joined"){
          card.append(muted("Worker "+l.workerName+" has joined. Retry the claim in that same conversation if provisioning failed. If the conversation is lost, explicitly invalidate its unclaimed reservation."));
        }else{
          card.append(muted("An invitation is reserved. Check whether ChatGPT opened or sent it; do not launch a duplicate."));
        }
          const recover=btn("Recover exact invitation",()=>recoverInvite(task));recover.disabled=launching||writing;card.append(recover);
          if(launchRecovery?.id===l.id)card.append(copyPrompt(launchRecovery.prompt,"Reserved invitation for "+task.title));
          if(cancelSelection===l.id){
            card.append(el("p",l.state==="joined"?"Confirm only if this worker cannot resume. Its unclaimed assignment is released; any workspace is retained. The original conversation is not stopped or deleted.":"Confirm only after checking the original chat or draft. This invalidates the invitation, not the ChatGPT conversation.","amber"));
            const confirm=btn("Confirm invalidation",()=>cancelInvitation(task));confirm.disabled=launching||writing;
            card.append(row(confirm,btn("Keep reservation",()=>{cancelSelection=null;render(true);})));
          }else{
            const cancel=btn("Invalidate invitation",()=>{cancelSelection=l.id;render(true);});cancel.disabled=launching||writing;card.append(cancel);
          }
      }else if(task.state==="pending"){
        if(capable&&available&&!queueOpen){
          const label=el("label","Select for batch"),check=el("input");check.type="checkbox";check.checked=launchSelection.has(task.id);check.disabled=launching||writing||(!check.checked&&launchSelection.size>=4);
          check.addEventListener("change",()=>{if(check.checked&&launchSelection.size<4)launchSelection.add(task.id);else launchSelection.delete(task.id);render(true);});label.prepend(check);
          const send=btn("Launch agent",()=>launchBatch([task.id],"send"),"primary");
          const draft=btn("Choose model in draft",()=>launchBatch([task.id],"draft"));
          send.disabled=draft.disabled=launching||writing;
          card.append(label,row(send,draft));
        }else if(task.waitingFor?.length)card.append(muted("Dependencies must be accepted before launch."));
        else if(task.assignee)card.append(muted("Already assigned to "+task.assignee+". Use that worker conversation."));
        if(!task.waitingFor?.length&&!task.assignee){const fallback=el("details");fallback.append(el("summary","Manual invitation"),copyPrompt(manualInvite(task),"Invite prompt for "+task.title));if(!capable)fallback.open=true;card.append(fallback);}
      }
      n.append(card);
    }
    if(!show.length)n.append(empty("No tasks to launch."));
    n.append(btn("Back to tasks",()=>{tab="tasks";render(true);}));return n;
  }
  async function loadLibrary(){
    if(libraryBusy||!data?.team||data.team.role!=="leader")return;
    const teamId=data.team.id;libraryBusy=true;libraryError="";render(true);
    try{const result=await call("team.library",{teamId,action:"list"});if(!closed&&data?.team?.id===teamId)libraryData=result;}
    catch(error){libraryError=error.message;}
    finally{libraryBusy=false;render(true);}
  }
  async function libraryAction(args){
    if(writing||libraryBusy||launching||data?.team?.role!=="leader")return;
    const teamId=data.team.id;writing=true;libraryError="";clearTimeout(timer);
    try{
      const response=await call("team.library",{teamId,...args,confirmed:true});
      if(closed||data?.team?.id!==teamId)return;
      libraryForm=null;libraryData=null;
      if(response.team){tab="overview";ingest(response,true);}
      else{writing=false;await refresh(true);await loadLibrary();}
    }catch(error){libraryError=error.message;}
    finally{writing=false;render(true);schedule();if(!libraryData&&tab==="library"&&!libraryError)void loadLibrary();}
  }
  function field(label,control){const n=el("label",label);n.append(control);return n;}
  function textInput(value="",max=120){const n=el("input");n.type="text";n.value=value;n.maxLength=max;return n;}
  function libraryEditor(){
    const f=libraryForm,n=box("form");
    if(f.kind==="profile"){
      const name=textInput(f.name,80),modeSelect=el("select"),instructions=el("textarea"),skills=textInput(f.skills?.join(", ")||"",1200);
      for(const value of ["readonly","write"]){const opt=el("option",value==="readonly"?"Read-only":"Isolated write");opt.value=value;modeSelect.append(opt);}
      modeSelect.value=f.mode||"readonly";instructions.value=f.instructions||"";instructions.maxLength=4000;
      name.addEventListener("input",()=>{f.name=name.value;});modeSelect.addEventListener("change",()=>{f.mode=modeSelect.value;});instructions.addEventListener("input",()=>{f.instructions=instructions.value;});skills.addEventListener("input",()=>{f.skillText=skills.value;f.skills=skills.value.split(",").map(s=>s.trim()).filter(Boolean);});if(f.skillText!==undefined)skills.value=f.skillText;
      n.append(el("h3",f.id?"Edit profile":"New custom profile"),field("Name",name),field("Task permission mode",modeSelect),field("Instructions",instructions),field("Skill labels (comma-separated)",skills),
        muted("Skill names guide the worker toward available Rootbound skills; they do not install tools or grant permissions. Existing tasks keep their snapshot."),
        btn("Save profile",()=>libraryAction({action:"save_profile",...(f.id?{profileId:f.id,expectedVersion:f.version}:{}),name:name.value,mode:modeSelect.value,instructions:instructions.value,skills:skills.value.split(",").map(s=>s.trim()).filter(Boolean)}),"primary"));
    }else if(f.kind==="save"){
      const name=textInput(f.name??data.team.name,120);name.addEventListener("input",()=>{f.name=name.value;});n.append(el("h3","Save this team"),muted("Stores all current task titles, briefs, criteria, profile snapshots and dependencies for reuse within this connection. No results or workspace files are copied."),field("Saved team name",name),btn("Save team template",()=>libraryAction({action:"save_team",name:name.value}),"primary"));
    }else if(f.kind==="instantiate"){
      const name=textInput(f.name??f.template.name+" — new run",120);name.addEventListener("input",()=>{f.name=name.value;});
      n.append(el("h3","Create from "+f.template.name),muted("Creates a new team on the current authorized project, with fresh task IDs and no old results. Recheck project-specific instructions before launch."),field("New team name",name),btn("Create team",()=>libraryAction({action:"instantiate",templateId:f.template.id,name:name.value}),"primary"));
    }
    n.append(btn("Cancel",()=>{libraryForm=null;render(true);}));return n;
  }
  function libraryView(){
    const n=panel("Agent Library",muted("Reusable instructions and team structures. Model and reasoning level remain selected in ChatGPT."));
    if(data.team.role!=="leader"){n.append(empty("Only the coordinator manages the library."));return n;}
    if(libraryError)n.append(el("p",libraryError,"amber"));
    if(!libraryData){n.append(btn(libraryBusy?"Loading…":"Load agent library",loadLibrary));return n;}
    const top=row(btn("New profile",()=>{libraryForm={kind:"profile",mode:"readonly",skills:[]};render(true);},"primary"),btn("Save current team",()=>{libraryForm={kind:"save"};render(true);}));
    n.append(top);
    if(libraryForm)n.append(libraryEditor());
    const profiles=panel("Profiles");
    for(const p of libraryData.profiles){
      const card=item(row(group(el("h3",p.name),muted((p.mode==="readonly"?"Read-only":"Isolated write")+" · "+(p.builtin?"Built-in":"Custom")+" · v"+p.version)),btn(libraryProfile===p.id?"Hide details":"Details",()=>{libraryProfile=libraryProfile===p.id?null:p.id;render(true);})));
      if(libraryProfile===p.id){
        card.append(el("p",p.instructions),muted("Skill labels: "+(p.skills.join(" · ")||"None")));
        const eligible=data.tasks.filter(t=>t.state==="pending"&&!reservationStates.has(t.launch?.state)&&t.mode===p.mode);
        if(eligible.length){
          const pick=el("select");for(const t of eligible){const o=el("option",t.title);o.value=t.id;pick.append(o);}
          card.append(field("Apply to pending task",pick),btn("Apply profile",()=>libraryAction({action:"apply_profile",profileId:p.id,expectedVersion:p.version,taskId:pick.value}),"primary"));
        }else card.append(muted("No pending tasks with matching permissions."));
        card.append(btn(p.builtin?"Customize a copy":"Edit profile",()=>{libraryForm={kind:"profile",...p,...(p.builtin?{id:undefined,name:p.name+" copy"}:{})};render(true);}));
      }
      profiles.append(card);
    }
    const saved=panel("Saved teams",muted("Reusable task graphs, scoped to this Rootbound connection."));
    for(const t of libraryData.templates)saved.append(item(row(group(el("h3",t.name),muted(t.taskCount+" tasks")),btn("Use template",()=>{libraryForm={kind:"instantiate",template:t};render(true);}))));
    if(!libraryData.templates.length)saved.append(empty("Save an existing team to reuse its workflow."));
    n.append(box("columns",profiles,saved));return n;
  }
  function dependencies(){
    const n=panel("Dependency lanes",muted("Tasks are grouped by prerequisite depth. Select a task or its prerequisite to inspect it."));
    const byId=new Map(data.tasks.map(t=>[t.id,t])),depths=new Map();
    function depth(t){if(depths.has(t.id))return depths.get(t.id);const d=t.deps?.length?1+Math.max(...t.deps.filter(id=>byId.has(id)).map(id=>depth(byId.get(id))),0):0;depths.set(t.id,d);return d;}
    const lanes=new Map();for(const t of data.tasks){const d=depth(t);if(!lanes.has(d))lanes.set(d,[]);lanes.get(d).push(t);}
    const graph=box("lanes");
    for(const [d,tasks] of [...lanes].sort((a,b)=>a[0]-b[0])){const lane=panel(d===0?"Independent":"Stage "+(d+1));for(const t of tasks){const node=item(row(group(btn(t.title,()=>choose(t.id),"link")),status(t)));for(const dep of t.deps||[]){const parent=byId.get(dep);if(parent)node.append(row(muted("←"),btn(parent.title,()=>choose(parent.id),"link")));}lane.append(node);}graph.append(lane);}
    if(!lanes.size)n.append(empty("No tasks yet."));else n.append(graph);return n;
  }
  function resources(){
    const n=panel("Workspace & execution",muted("Configured capacity: "+(data.capacity?.configured??"—")+" · tracked active long commands: "+(data.capacity?.activeTeamCommands??"—")));
    if(data.setup?.exclude?.length)n.append(item(el("h3","Future snapshot exclusions"),...data.setup.exclude.map(p=>el("p",p,"mono")),muted("Existing workspaces retain their original rules.")));
    if(data.team.role==="leader"&&data.tasks.length&&data.setup?.allowUiExclusions){
      n.append(btn("Add future exclusion",()=>openForm({kind:"exclude_future",taskId:data.tasks[0].id,summary:"This only changes future snapshots. Confirm the relative artifact path."})));
      if(form?.kind==="exclude_future")n.append(formView());
    }
    if(data.capacity?.buffered){const b=data.capacity.buffered;n.append(muted("Execution: "+b.active+"/"+b.concurrency+" active · "+b.queued+"/"+b.queueLimit+" queued"+(b.longActive!=null?" · "+b.longActive+" long · "+b.reservedReads+" reserved reads":"")));}
    if(data.capacity?.provisioning){const p=data.capacity.provisioning;n.append(muted("Snapshot captures: "+p.active+"/"+p.concurrency+" · "+p.queued+" queued"));}
    for(const t of data.tasks.filter(t=>t.workspace)){
      const line=item(row(group(el("h3",t.title),muted(t.mode==="readonly"?"Original checkout · read-only":t.managed?"Managed "+(t.managed.mode||"snapshot")+" · "+t.managed.status:t.branch||t.workspace)),status(t)));
      for(const c of t.commands||[])line.append(muted(c.id+" · "+c.status+(c.exitCode!=null?" · exit "+c.exitCode:"")));n.append(line);
    }
    if(data.team.role==="leader"){
      n.append(btn("Performance inspector",async()=>{try{const id=data.team.id;const result=await call("team.performance",{teamId:id});if(data?.team?.id===id){performanceInfo=result;render(true);}}catch(e){notice(e.message);}}));
      if(performanceInfo){
        const p=performanceInfo.performance,pool=performanceInfo.pool;
        const pane=panel("Performance · local runtime",muted(p?.scope||"No profiling data available"));
        if(pool)pane.append(muted("Executor roots "+pool.roots+"/"+pool.limit+" · created "+pool.created+" · evictions "+pool.evictions+" · waiting "+pool.waiting));
        if(p?.process)pane.append(muted("Node RSS "+(p.process.rssBytes/1048576).toFixed(1)+" MiB · mean CPU "+p.process.cpuMeanPercent+"% · event loop p95 "+(p.process.eventLoopP95Ms??"—")+" ms"));
        for(const [stage,m] of Object.entries(p?.stages||{}))pane.append(row(group(el("b",stage),muted(m.count+" observations · "+m.sampleCount+" recent samples")),muted("p50 "+m.p50+" · p95 "+m.p95+" · p99 "+m.p99+" ms")));
        pane.append(muted("Stages can overlap. Values do not sum to end-to-end ChatGPT latency."));
        n.append(pane);
      }
      const scan=async kind=>{
        try{const teamId=data.team.id;const result=await call("team.scan",{teamId,kind});if(data?.team?.id===teamId){scanInfo=result;render(true);}}
        catch(e){notice(e.message);}
      };
      n.append(box("actions",btn("Check overlapping changes",()=>scan("conflicts")),btn("Inspect storage",()=>scan("storage"))));
      if(scanInfo){
        const result=panel(scanInfo.kind==="conflicts"?"Conflict radar":"Storage inspection",muted("Observed "+time(scanInfo.at)+(scanInfo.incomplete?" · Partial scan":"")));
        if(scanInfo.kind==="conflicts"){
          result.append(muted("Overlapping changed paths are a risk signal, not proof of a Git merge conflict."));
          if(!scanInfo.overlaps.length)result.append(empty("No overlapping paths found in scanned workspaces."));
          for(const overlap of scanInfo.overlaps)result.append(item(el("p",overlap.file,"mono"),muted(overlap.taskIds.map(id=>data.tasks.find(t=>t.id===id)?.title||id).join(" · "))));
        }
        const bytes=value=>Number.isFinite(value)?(value/1048576).toFixed(1)+" MiB":"Unknown";
        for(const x of scanInfo.items){
          const line=item(el("h3",x.title));
          if(x.error)line.append(muted(x.error));
          else if(x.storage)line.append(muted("Logical "+bytes(x.storage.logicalBytes)+" · allocated "+bytes(x.storage.allocatedBytes)+(x.storage.truncated?" · truncated":"")));
          else line.append(muted(x.changedCount+" observed changed paths"));
          result.append(line);
        }
        n.append(result);
      }
    }
    n.append(muted("Read-only tasks create no extra checkout. Allocated blocks may be shared on APFS; unique physical usage is unknown."));return n;
  }
  function render(force=false){
    connection();if(!data)return;
    // Keep an open form or keyboard focus intact during automatic updates.
    if(!force&&(form||libraryForm||$("body").contains(document.activeElement)&&(tab!=="invites"||["TEXTAREA","INPUT"].includes(document.activeElement?.tagName))))return;
    $("heading").textContent=data.team?.name||"Rootbound Teams";
    $("metrics").hidden=!data.team;$("tabs").hidden=!data.team;
    const body=$("body");body.replaceChildren();
    if(!data.team){
      for(const t of data.teams||[]){const open=btn("Open",async()=>{try{ingest(await call("team.dashboard",{teamId:t.id}),true);schedule();}catch(e){notice(e.message);}});if(t.role===null)open.disabled=true;body.append(item(row(group(el("h3",t.name),muted(t.role===null?"Open the original team conversation to manage this team":t.projectRef)),open)));}
      if(!(data.teams||[]).length)body.append(empty("No teams. Ask ChatGPT to create one."));return;
    }
    const metrics=$("metrics");metrics.replaceChildren();
    for(const [v,l] of [[data.members.length,"Members"],[data.tasks.filter(t=>t.state==="claimed").length,"Claimed"],[data.tasks.filter(attentionNeeded).length,"Need attention"],[data.tasks.filter(t=>t.state==="accepted").length+"/"+data.tasks.length,"Accepted"]])metrics.append(box("metric",el("b",v),muted(l)));
    const nav=$("tabs");nav.replaceChildren();for(const [key,label] of views.filter(([key])=>!["invites","lab","library"].includes(key)||data.team.role==="leader")){const b=btn(key==="inbox"&&inboxEntries().length?label+" · "+inboxEntries().length:key==="activity"&&newEvents?label+" · "+newEvents:label,()=>{tab=key;form=null;libraryForm=null;if(key==="activity")newEvents=0;if(key==="review"&&data.tasks.find(t=>t.id===selected)?.state!=="submitted"){selected=null;detail=null;gitInfo=null;}render(true);if(key==="library"&&!libraryData&&!libraryBusy)void loadLibrary();});b.setAttribute("aria-selected",String(tab===key));nav.append(b);}
    body.append(mode==="pip"||tab==="overview"?overview():tab==="activity"?timeline():tab==="inbox"?inboxView():tab==="library"?libraryView():tab==="invites"?invites():tab==="lab"?labView():tab==="dependencies"?dependencies():tab==="resources"?resources():tasksView(tab==="review"));
  }
  $("teams").addEventListener("click",async()=>{
    if(writing||launching||busy)return;
    const previous=data;writing=true;clearTimeout(timer);connection();
    try{const result=await call("team.status",{});if(!closed&&data===previous){tab="overview";ingest(result,true);}}
    catch(error){notice(error.message);}
    finally{writing=false;connection();schedule();}
  });
  $("refresh").addEventListener("click",()=>refresh(true));$("pause").addEventListener("click",()=>{paused=!paused;connection();if(paused)clearTimeout(timer);else refresh(true);});
  $("expand").addEventListener("click",()=>display(mode==="fullscreen"?"inline":"fullscreen"));$("pip").addEventListener("click",()=>display(mode==="pip"?"inline":"pip"));
  document.addEventListener("visibilitychange",()=>{if(document.hidden)clearTimeout(timer);else refresh();});
  if(typeof IntersectionObserver==="function"){const observer=new IntersectionObserver(entries=>{intersecting=entries.some(e=>e.isIntersecting);if(!intersecting)clearTimeout(timer);else schedule();});observer.observe(document.querySelector("main"));window.addEventListener("pagehide",()=>observer.disconnect(),{once:true});}
  function teardown(){closed=true;clearTimeout(timer);for(const p of pending.values()){clearTimeout(p.deadline);p.reject(new Error("Widget closed"));}pending.clear();}
  window.addEventListener("pagehide",teardown);
  window.addEventListener("message",e=>{
    if(e.source!==window.parent||e.data?.jsonrpc!=="2.0")return;const m=e.data;
    if(pending.has(m.id)&&!m.method){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.deadline);if(m.error)p.reject(new Error(m.error.message||"Host request failed"));else p.resolve(m.result);return;}
    if(m.method==="ui/notifications/tool-result"){try{const payload=unpack(m.params);if(payload.team||payload.teams){ingest(payload,true);schedule();}}catch(e){notice(e.message);}}
    else if(m.method==="ui/notifications/host-context-changed")hostContext(m.params);
    else if(m.method==="ui/resource-teardown"){teardown();window.parent.postMessage({jsonrpc:"2.0",id:m.id,result:{}},"*");}
  });
  function legacyInit(){
    if(ready||!window.openai?.callTool)return;legacy=true;
    hostContext({theme:window.openai.theme,displayMode:window.openai.displayMode,availableDisplayModes:window.openai.requestDisplayMode?["inline","fullscreen","pip"]:[]});
    if(!data&&window.openai.toolOutput)ingest(window.openai.toolOutput,true);schedule();
  }
  window.addEventListener("openai:set_globals",legacyInit);
  if(window.parent!==window)request("ui/initialize",{appInfo:{name:"Rootbound Teams",version:"2.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"},5000).then(result=>{
    ready=true;legacy=false;nativeMessage=Object.hasOwn(result?.hostCapabilities?.experimental??{},"openai/message")&&!!result?.hostCapabilities?.message?.text;window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"},"*");hostContext(result?.hostContext);schedule();
  }).catch(()=>{legacyInit();if(!legacy)notice("Direct calls unavailable. Ask ChatGPT to show team status.");});
  legacyInit();
})();