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
  let renderDeferred=false;
  let ready=false,legacy=false,closed=false,paused=false,busy=false,writing=false,refreshQueued=false,intersecting=true,timer=null,failures=0,errorText="",mode="inline",modes=[],sequence=0;
  const pending=new Map(),active=new Set(["starting","running","stopping"]);
  const views=[["overview","Overview"],["tasks","Tasks"],["activity","Activity"],["review","Review"],["dependencies","Dependencies"],["resources","Resources"]];
  function request(method,params,timeout=30000){
    return new Promise((resolve,reject)=>{
      if(closed)return reject(new Error("Widget closed"));
      const id="teams-"+ ++sequence;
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
    const working=data.tasks.some(t=>t.state==="claimed"||["queued","provisioning","retrying"].includes(t.provisioning?.state)||t.operation||t.commands?.some(c=>active.has(c.status)));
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
      if(!changes&&!payload.events?.length){data=payload;connection();if(renderDeferred)render(false);return;}
    }
    if(!payload?.team){data=payload;events=[];cursor=0;selected=null;detail=null;render(true);return;}
    const changed=data?.team?.id!==payload.team.id;
    if(changed||reset){events=[];cursor=0;selected=null;detail=null;gitInfo=null;filePreview=null;scanInfo=null;performanceInfo=null;form=null;newEvents=0;}
    data={...payload,tasks:payload.tasks||[],members:payload.members||[]};
    const known=new Set(events.map(e=>e.seq));
    for(const e of payload.events||[])if(!known.has(e.seq)){events.push(e);known.add(e.seq);if(!changed&&!reset&&tab!=="activity"&&["joined","blocked","submitted","transferred","changes_requested","provisioning_failed","provisioning_ready"].includes(e.kind))newEvents++;}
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
  const attentionNeeded=t=>!!(t.blocker||t.state==="submitted"||t.state==="invalidated"||t.workspaceAuthorized===false||provisioning(t)?.state==="failed");
  const taskStatus=t=>provisioning(t)?.state==="failed"?["Provisioning failed","amber"]:provisioning(t)?.state==="retrying"?["Retrying snapshot","amber"]:provisioning(t)?.state==="provisioning"?["Preparing workspace","blue"]:provisioning(t)?.state==="queued"?["Workspace queued","muted"]:t.state==="invalidated"?["Rolled back","amber"]:t.workspaceAuthorized===false?["Access revoked","amber"]:t.blocker?["Blocked","amber"]:t.state==="submitted"?["Needs review","amber"]:t.state==="accepted"?["Accepted","green"]:t.waitingFor?.length?["Waiting on dependency","muted"]:t.state==="claimed"?["Claimed","blue"]:["Available","muted"];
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
    const p=provisioning(t);
    if(p){if(p.message)n.append(el("p",p.message,"amber"));else if(p.phase)n.append(muted(p.phase+(p.attempt?" · attempt "+p.attempt+"/"+(p.maxAttempts||3):"")));if(p.paths?.length)n.append(muted(p.paths.join(" · ")));}
    if(t.waitingFor?.length)n.append(muted("Waiting for "+t.waitingFor.map(id=>data.tasks.find(x=>x.id===id)?.title||id).join(", ")));
    if(t.operation)n.append(muted((t.operation.phase==="queued"?"Queued: ":"Tool request: ")+(t.operation.label||t.operation.tool)));return n;
  }
  function overview(){
    const attention=data.tasks.filter(attentionNeeded);
    const visibleAttention=mode==="pip"?attention.slice(0,3):attention;
    const alerts=panel("Needs attention",...(visibleAttention.length?visibleAttention.map(taskRow):[empty("No blockers or submitted tasks.")]));
    if(data.team.role==="leader"&&data.tasks.some(t=>t.mode==="write"&&t.state==="pending")&&data.setup?.automatic===false)alerts.append(item(el("p","Automatic workspaces are not enabled for this project.","amber"),muted("Run rootbound teams enable PROJECT once locally, then restart Rootbound.")));
    if(data.team.role==="leader"&&data.tasks.some(t=>t.state==="pending"))alerts.append(btn("Invite workers",()=>{tab="invites";render(true);},"primary"));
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
    return box(mode==="pip"?"stack":"columns",alerts,members);
  }
  function timeline(){
    const n=panel("Activity",muted("Latest 250 observed events · not model-thinking telemetry"));
    const filters=box("actions");for(const [key,label] of [["all","All"],["messages","Messages & memory"],["work","Work events"]]){const b=btn(label,()=>{activityFilter=key;render(true);});b.setAttribute("aria-pressed",String(key===activityFilter));filters.append(b);}n.append(filters);
    if(!events.length)n.append(empty("No events observed."));
    const names={joined:"Member joined",left:"Member left",created:"Team created",task_created:"Task created",assigned:"Task assigned",claimed:"Task claimed",submitted:"Submitted",accepted:"Accepted",changes_requested:"Changes requested",blocked:"Blocker raised",blocker_resolved:"Blocker resolved",transferred:"Task transferred",criterion_report:"Evidence reported",criterion_verify:"Criterion verified",criterion_reopen:"Criterion reopened",released:"Task released",provisioning_queued:"Workspace queued",provisioning_retrying:"Snapshot retry",provisioning_failed:"Provisioning failed",provisioning_ready:"Workspace ready",future_exclusion_added:"Future exclusion approved"};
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
  function invites(){
    const n=panel("Invite workers",muted("Open a new ChatGPT conversation for each task. The prompt contains the exact team and task IDs, so no task can be chosen by mistake."));
    for(const task of data.tasks.filter(t=>t.state==="pending")){
      const prompt="Use Rootbound Teams. Join team "+data.team.id+" as "+(task.assignee||task.title.slice(0,60)+" "+task.id.slice(0,6))+". Use team.join with claimTaskId "+task.id+" to join and claim that exact task together. If your connector lacks claimTaskId, use team.control action join_claim with teamId, taskId and memberName. Read the returned brief and criteria. Group independent searches with team.control search_batch and known file reads with codex.read_many. Publish separate notes with team.control publish_batch (notes, batchId). Submit evidence in team.submit or team.control submit_bundle if evidence is not exposed. For managed file work, do not initialize Git or commit. Never modify the original project.";
      const area=el("textarea");area.value=prompt;area.readOnly=true;area.setAttribute("aria-label","Invite prompt for "+task.title);
      const copy=btn("Copy prompt",async()=>{try{await navigator.clipboard.writeText(prompt);copy.textContent="Copied";}catch{area.focus();area.select();copy.textContent="Selected · copy manually";}});
      n.append(item(el("h3",task.title),muted(task.mode==="write"?"Automatic isolated workspace when locally enabled":"Read-only · no extra workspace"),area,copy));
    }
    n.append(btn("Back to tasks",()=>{tab="tasks";render(true);}));
    return n;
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
    const providers=data.setup?.contextProviders;
    if(providers){
      const pane=panel("Context engines",muted("Selected by operation · configuration is not proof of readiness. No extra model."));
      const configured=p=>p?.status==="configured_not_verified"?"Configured · checked on use":p?.status==="disabled"?"Disabled":String(p?.status||"Unavailable").replaceAll("_"," ");
      for(const [name,state,description] of [["Native","Available","Exact source and small reads"],["Context Mode",configured(providers.contextMode),"Selective long-file context"],["CodeGraph",configured(providers.codegraph),"Symbols, relationships and impact · strict freshness"],["RTK",configured(providers.rtk),"Optional lossy Git summaries"],["Serena","Local only","Remote LSP confinement pending"]])pane.append(row(group(el("b",name),muted(description)),muted(state)));
      n.append(pane);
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
        const teamOps=performanceInfo.teamOperations;
        if(teamOps){
          pane.append(el("h3","Current team · recorded operations"),muted(teamOps.scope+(teamOps.truncated?" · truncated":"")));
          if(teamOps.byTool?.length){pane.append(el("h3","By operation"),...teamOps.byTool.map(x=>row(group(el("b",x.tool),muted(x.count+" calls · "+x.failed+" failed")),muted(Math.round(x.totalDurationMs/Math.max(1,x.count))+" ms avg"))));}
          for(const a of teamOps.agents)pane.append(row(group(el("b",a.agent),muted((data.tasks.find(t=>t.id===a.taskId)?.title??a.taskId)+" · "+a.count+" calls · "+a.failed+" failed")),muted((a.totalDurationMs/1000).toFixed(2)+" s server time")));
        }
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
  function renderMetrics(){
    if(!data?.team)return;
    const metrics=$("metrics");metrics.replaceChildren();
    for(const [v,l] of [[data.members.length,"Members"],[data.tasks.filter(t=>t.state==="claimed").length,"Claimed"],[data.tasks.filter(attentionNeeded).length,"Need attention"],[data.tasks.filter(t=>t.state==="accepted").length+"/"+data.tasks.length,"Accepted"]])metrics.append(box("metric",el("b",v),muted(l)));
  }
  function render(force=false){
    connection();if(!data)return;
    // Keep an open form or keyboard focus intact during automatic updates.
    if(!force&&(form||$("body").contains(document.activeElement))){renderDeferred=true;renderMetrics();return;}
    renderDeferred=false;
    $("heading").textContent=data.team?.name||"Rootbound Teams";
    $("metrics").hidden=!data.team;$("tabs").hidden=!data.team;
    const body=$("body");body.replaceChildren();
    if(!data.team){
      for(const t of data.teams||[])body.append(item(row(group(el("h3",t.name),muted(t.projectRef)),btn("Open",async()=>{try{ingest(await call("team.dashboard",{teamId:t.id}),true);schedule();}catch(e){notice(e.message);}}))));
      if(!(data.teams||[]).length)body.append(empty("No teams. Ask ChatGPT to create one."));return;
    }
    renderMetrics();
    const nav=$("tabs");nav.replaceChildren();for(const [key,label] of views){const b=btn(key==="activity"&&newEvents?label+" · "+newEvents:label,()=>{tab=key;form=null;if(key==="activity")newEvents=0;if(key==="review"&&data.tasks.find(t=>t.id===selected)?.state!=="submitted"){selected=null;detail=null;gitInfo=null;}render(true);});b.setAttribute("aria-selected",String(tab===key));nav.append(b);}
    body.append(mode==="pip"||tab==="overview"?overview():tab==="activity"?timeline():tab==="invites"?invites():tab==="dependencies"?dependencies():tab==="resources"?resources():tasksView(tab==="review"));
  }
  $("refresh").addEventListener("click",()=>refresh(true));$("pause").addEventListener("click",()=>{paused=!paused;connection();if(paused)clearTimeout(timer);else refresh(true);});
  $("expand").addEventListener("click",()=>display(mode==="fullscreen"?"inline":"fullscreen"));$("pip").addEventListener("click",()=>display(mode==="pip"?"inline":"pip"));
  document.addEventListener("focusout",()=>queueMicrotask(()=>{if(renderDeferred&&!closed)render(false);}));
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
    ready=true;legacy=false;window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"},"*");hostContext(result?.hostContext);schedule();
  }).catch(()=>{legacyInit();if(!legacy)notice("Direct calls unavailable. Ask ChatGPT to show team status.");});
  legacyInit();
})();