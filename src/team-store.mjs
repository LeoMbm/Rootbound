import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { NATIVE_CHAT_PROVIDER, LAUNCH_MODES, isReservedLaunch, buildLaunchInvitation, nextLaunchReceipt } from "./team-launch-provider.mjs";
import { BUILTIN_PROFILES,validateProfile,orderTemplateTasks } from "./team-agent-library.mjs";
import { teamTemplate } from "./team-templates.mjs";

const fail = message => { throw new Error(message); };
const id = () => randomUUID();
const bounded = (value, max = 8000) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) fail("Invalid or oversized team text");
  return value.trim();
};

export function openTeamStore(filename, { now = Date.now } = {}) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS teams (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL, project_ref TEXT NOT NULL,
      leader TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(scope,name)
    );
    CREATE TABLE IF NOT EXISTS members (
      team TEXT NOT NULL REFERENCES teams(id), session TEXT NOT NULL, name TEXT NOT NULL, seen INTEGER NOT NULL, left_at INTEGER,
      PRIMARY KEY(team,session)
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES teams(id), title TEXT NOT NULL, brief TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('readonly','write')), deps TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','claimed','submitted','accepted')),
      owner TEXT, workspace TEXT, base_sha TEXT, branch TEXT, result TEXT, commit_sha TEXT, review TEXT, created INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS team_one_workspace ON tasks(workspace) WHERE mode='write' AND state IN ('claimed','submitted');
    CREATE TABLE IF NOT EXISTS team_criteria (
      id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), title TEXT NOT NULL,
      position INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','reported','verified')),
      evidence TEXT, review TEXT
    );
    CREATE TABLE IF NOT EXISTS team_blockers (
      task TEXT PRIMARY KEY REFERENCES tasks(id), reason TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_workspace_policies (
      connection TEXT NOT NULL, project_ref TEXT NOT NULL, policy TEXT NOT NULL,
      PRIMARY KEY(connection,project_ref)
    );
    CREATE TABLE IF NOT EXISTS team_managed_workspaces (
      task TEXT PRIMARY KEY REFERENCES tasks(id), connection TEXT NOT NULL,
      project_ref TEXT NOT NULL, workspace_ref TEXT NOT NULL UNIQUE,
      record TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_managed_workspace_meta (
      task TEXT PRIMARY KEY REFERENCES team_managed_workspaces(task) ON DELETE CASCADE,
      connection TEXT NOT NULL, project_ref TEXT NOT NULL, workspace_ref TEXT NOT NULL, meta TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS team_managed_meta_project ON team_managed_workspace_meta(connection,project_ref);
    CREATE TABLE IF NOT EXISTS team_provisioning (
      task TEXT PRIMARY KEY REFERENCES tasks(id), state TEXT NOT NULL, detail TEXT NOT NULL,
      updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_launches (
      task TEXT PRIMARY KEY REFERENCES tasks(id), launch_id TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL, mode TEXT NOT NULL, state TEXT NOT NULL,
      worker_name TEXT NOT NULL, worker_session TEXT, created INTEGER NOT NULL,
      updated INTEGER NOT NULL, attempt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS team_launch_worker ON team_launches(worker_session,state);
    CREATE TABLE IF NOT EXISTS team_launch_batches (
      team TEXT PRIMARY KEY REFERENCES teams(id), batch_id TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL, items TEXT NOT NULL, next_index INTEGER NOT NULL,
      stopped INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
    );
    -- User-supplied navigation links, never session credentials or authority.
    CREATE TABLE IF NOT EXISTS team_instructions (
      id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES teams(id), task TEXT NOT NULL REFERENCES tasks(id),
      sender TEXT NOT NULL, recipient TEXT NOT NULL, request_key TEXT NOT NULL, text TEXT NOT NULL,
      created INTEGER NOT NULL, acknowledged INTEGER, closed INTEGER,
      UNIQUE(team,sender,request_key),
      FOREIGN KEY(team,sender) REFERENCES members(team,session),
      FOREIGN KEY(team,recipient) REFERENCES members(team,session)
    );
    CREATE INDEX IF NOT EXISTS team_instruction_task ON team_instructions(team,task,created);
    CREATE TABLE IF NOT EXISTS team_member_chat_links (
      team TEXT NOT NULL, session TEXT NOT NULL, url TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(team,session), UNIQUE(team,url),
      FOREIGN KEY(team,session) REFERENCES members(team,session)
    );
    CREATE TABLE IF NOT EXISTS team_missions (
      team TEXT PRIMARY KEY REFERENCES teams(id),
      objective TEXT NOT NULL, plan TEXT NOT NULL, task_ids TEXT NOT NULL,
      parallelism INTEGER NOT NULL CHECK(parallelism BETWEEN 1 AND 4), created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_lab_runs (
      team TEXT PRIMARY KEY REFERENCES teams(id), expected INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_agent_profiles (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL,
      updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS team_profiles_scope ON team_agent_profiles(scope);
    CREATE TABLE IF NOT EXISTS team_saved_templates (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,
      UNIQUE(scope,name)
    );
    CREATE TABLE IF NOT EXISTS team_task_activity (
      task TEXT PRIMARY KEY REFERENCES tasks(id), kind TEXT NOT NULL, at INTEGER NOT NULL, label TEXT
    );
    CREATE TABLE IF NOT EXISTS team_cleanup_locks (
      workspace TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS team_commands (
      command_id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), session TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, team TEXT NOT NULL REFERENCES teams(id), actor TEXT NOT NULL,
      kind TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS team_events_cursor ON team_events(team,seq);
    CREATE TABLE IF NOT EXISTS team_coordinator_history (
      team TEXT NOT NULL REFERENCES teams(id), session TEXT NOT NULL, PRIMARY KEY(team,session)
    );
    CREATE TABLE IF NOT EXISTS team_resume_requests (
      id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES teams(id), session TEXT NOT NULL,
      connection TEXT NOT NULL, previous_leader TEXT NOT NULL, expires INTEGER NOT NULL,
      approved INTEGER, UNIQUE(team,session)
    );
    CREATE INDEX IF NOT EXISTS team_resume_expiry ON team_resume_requests(expires);
    CREATE TABLE IF NOT EXISTS team_memory_batches (team TEXT NOT NULL REFERENCES teams(id), actor TEXT NOT NULL, batch_id TEXT NOT NULL, notes TEXT NOT NULL, PRIMARY KEY(team,actor,batch_id));
  `);
  const query = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function tx(fn) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  tx(() => {
    if (!all("PRAGMA table_info(tasks)").some(column => column.name === "assignee")) db.exec("ALTER TABLE tasks ADD COLUMN assignee TEXT");
    if (!all("PRAGMA table_info(team_commands)").some(column => column.name === "last_status")) db.exec("ALTER TABLE team_commands ADD COLUMN last_status TEXT");
    // Separate physical table, not a trailing column in a huge SQLite row.
    // Backfill only records absent from the metadata table.
    db.exec(`INSERT OR IGNORE INTO team_managed_workspace_meta(task,connection,project_ref,workspace_ref,meta)
      SELECT task,connection,project_ref,workspace_ref,json_object(
        'source',json_extract(record,'$.source'),'root',json_extract(record,'$.root'),
        'rootIdentity',json_extract(record,'$.rootIdentity'),'status',json_extract(record,'$.status'),
        'mode',json_extract(record,'$.mode'),'baselineBytes',json_extract(record,'$.baseline.bytes'),
        'skipped',coalesce(json_array_length(record,'$.baseline.skipped'),0),
        'reservationBytes',json_extract(record,'$.snapshotLimits.maxBytes'),
        'integrationStatus',json_extract(record,'$.integration.status'))
      FROM team_managed_workspaces w WHERE NOT EXISTS(SELECT 1 FROM team_managed_workspace_meta m WHERE m.task=w.task)`);
    db.exec("CREATE INDEX IF NOT EXISTS team_commands_task ON team_commands(task)");
    const launchColumns=all("PRAGMA table_info(team_launches)");
    for(const name of ["joined_at","claimed_at","diagnostic"]){
      if(!launchColumns.some(c=>c.name===name))db.exec("ALTER TABLE team_launches ADD COLUMN "+name+(name==="diagnostic"?" TEXT":" INTEGER"));
    }
    const columns=all("PRAGMA table_info(tasks)");
    if(!columns.some(c=>c.name==="workspace_kind"))db.exec("ALTER TABLE tasks ADD COLUMN workspace_kind TEXT");
    if(!columns.some(c=>c.name==="submission_digest"))db.exec("ALTER TABLE tasks ADD COLUMN submission_digest TEXT");
    if(!columns.some(c=>c.name==="agent_profile"))db.exec("ALTER TABLE tasks ADD COLUMN agent_profile TEXT");
    if(!columns.some(c=>c.name==="invalidated_at"))db.exec("ALTER TABLE tasks ADD COLUMN invalidated_at INTEGER");
    // A submitted read-only report awaits review, not execution. Keep write
    // submissions reserved until review/integration. Migrate the old index in
    // the same transaction, without rewriting historical tasks or evidence.
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS team_one_active_v2 ON tasks(owner) WHERE state='claimed' OR (state='submitted' AND mode='write')");
    db.exec("DROP INDEX IF EXISTS team_one_active");
    db.exec("INSERT OR IGNORE INTO team_coordinator_history(team,session) SELECT id,leader FROM teams");
  });
  function team(identity, ref) {
    return query("SELECT * FROM teams WHERE id=? AND scope=?", ref, identity.scope) ?? fail("Team not found on this connection");
  }
  function member(identity, ref, leader = false, touch = true) {
    const t = team(identity, ref);
    if (!query("SELECT 1 FROM members WHERE team=? AND session=? AND left_at IS NULL", ref, identity.session)) fail("Join the team first");
    if (leader && t.leader !== identity.session) fail("Only the team leader can perform this operation");
    if (touch) run("UPDATE members SET seen=? WHERE team=? AND session=?", now(), ref, identity.session);
    return t;
  }
  function assertResumeCandidate(identity,t){
    if(t.leader===identity.session)return;
    // Membership is not authentication. Reject workers even after leaving;
    // a previous coordinator may recover only while not acting as a worker.
    if(query("SELECT 1 FROM members m JOIN teams t ON t.id=m.team WHERE t.scope=? AND m.session=? AND t.leader<>m.session AND (m.left_at IS NULL OR NOT EXISTS(SELECT 1 FROM team_coordinator_history h WHERE h.team=m.team AND h.session=m.session))",identity.scope,identity.session))
      fail("Worker conversations cannot resume coordinator access; use a separate chat");
    if(query("SELECT 1 FROM tasks a JOIN teams t ON t.id=a.team WHERE t.scope=? AND a.owner=? AND (a.state='claimed' OR (a.state='submitted' AND a.mode='write'))",identity.scope,identity.session))
      fail("Finish the current worker task first");
    if(query("SELECT 1 FROM team_launches l JOIN tasks a ON a.id=l.task JOIN teams t ON t.id=a.team WHERE t.scope=? AND l.worker_session=? AND l.state='joined'",identity.scope,identity.session))
      fail("Pending native worker invitation cannot resume coordinator access");
  }
  function task(ref, taskId) {
    return query("SELECT * FROM tasks WHERE id=? AND team=?", taskId, ref) ?? fail("Task not found");
  }
  function event(identity, ref, kind, body) {
    const at=now();
    run("INSERT INTO team_events(team,actor,kind,body,created) VALUES(?,?,?,?,?)", ref, identity.session, kind, JSON.stringify(body), at);
    if(typeof body?.taskId==="string"&&query("SELECT 1 FROM tasks WHERE id=? AND team=?",body.taskId,ref)){
      const label=kind==="operation"?String(body.label||body.tool||"Tool operation").slice(0,100):null;
      run("INSERT INTO team_task_activity VALUES(?,?,?,?) ON CONFLICT(task) DO UPDATE SET kind=excluded.kind,at=excluded.at,label=excluded.label",body.taskId,kind,at,label);
    }
  }
  function launchFor(taskId){return query("SELECT * FROM team_launches WHERE task=?",taskId)??null;}
  function publicLaunch(l){
    return l?{id:l.launch_id,provider:l.provider,mode:l.mode,state:l.state,workerName:l.worker_name,created:l.created,updated:l.updated,attempt:l.attempt,joinedAt:l.joined_at??null,claimedAt:l.claimed_at??null,diagnostic:l.diagnostic??null}:null;
  }
  function batchFor(ref){
    const row=query("SELECT * FROM team_launch_batches WHERE team=?",ref);
    if(!row)return null;
    const items=JSON.parse(row.items).map(entry=>{
      const l=entry.launchId?launchFor(entry.taskId):null;
      return {...entry,state:entry.skipped?"skipped":entry.launchId?(l?.launch_id===entry.launchId?l.state:"superseded"):"queued"};
    });
    const last=items[row.next_index-1];
    const blocked=last&&["dispatching","uncertain"].includes(last.state);
    return {id:row.batch_id,mode:row.mode,items,nextIndex:row.next_index,created:row.created,
      state:row.stopped?"stopped":blocked?"reconcile":row.next_index>=items.length?"complete":"ready"};
  }
  // The task DAG and launch ledger are authoritative; no shadow task states.
  function missionFor(ref){
    const mission=query("SELECT * FROM team_missions WHERE team=?",ref);
    if(!mission)return null;
    const ids=JSON.parse(mission.task_ids),specs=JSON.parse(mission.plan);
    const tasks=ids.map(({key,id})=>{
      const row=task(ref,id),launch=launchFor(id);
      const waitingFor=JSON.parse(row.deps).filter(dep=>!dependencyAccepted(ref,dep));
      const blocker=query("SELECT reason FROM team_blockers WHERE task=?",id)?.reason??null;
      const state=row.invalidated_at?"invalidated":row.state==="accepted"?"accepted":
        row.state==="submitted"?"review":row.state==="claimed"?(blocker?"blocked":"claimed"):
        waitingFor.length?"waiting":blocker?"blocked":isReservedLaunch(launch?.state)?"invited":
        row.assignee?"assigned":"ready";
      return {id,key,title:row.title,mode:row.mode,state,waitingFor,blocker,priority:specs.find(s=>s.key===key).priority};
    });
    const batch=batchFor(ref),queueOpen=!!batch&&["ready","reconcile"].includes(batch.state);
    const occupied=all("SELECT id,state,assignee FROM tasks WHERE team=? AND state IN ('claimed','pending')",ref)
      .filter(t=>t.state==="claimed"||t.assignee||isReservedLaunch(launchFor(t.id)?.state)).length;
    const memberCount=query("SELECT count(*) AS n FROM members WHERE team=? AND left_at IS NULL",ref).n;
    const outstanding=query("SELECT count(*) AS n FROM team_launches l JOIN tasks t ON t.id=l.task WHERE t.team=? AND l.state IN ('dispatching','sent','draft','uncertain')",ref).n;
    const slots=Math.max(0,Math.min(mission.parallelism-occupied,32-memberCount-outstanding));
    const counts=Object.fromEntries(["ready","waiting","invited","assigned","claimed","blocked","review","accepted","invalidated"].map(s=>[s,tasks.filter(t=>t.state===s).length]));
    const nextTaskIds=queueOpen||counts.invalidated?[]:tasks.filter(t=>t.state==="ready").sort((a,b)=>b.priority-a.priority||a.key.localeCompare(b.key)).slice(0,slots).map(t=>t.id);
    return {objective:mission.objective,created:mission.created,parallelism:mission.parallelism,tasks,counts,occupied,slots,nextTaskIds,
      state:counts.accepted===tasks.length?"complete":counts.invalidated?"needs_repair":queueOpen?(batch.state==="reconcile"?"reconcile":"resume_queue"):
        nextTaskIds.length?"ready":counts.review?"review":counts.blocked?"blocked":"waiting",
      launchQueueId:queueOpen?batch.id:null,modelTurnStarted:false};
  }
  function prepareLaunchInternal(identity,ref,taskId,mode){
    member(identity,ref,true,false);
    const item=task(ref,taskId),previous=launchFor(taskId);
    if(!LAUNCH_MODES.includes(mode))fail("Unsupported native launch mode");
    if(item.state!=="pending"||item.invalidated_at||item.assignee)fail("Only unassigned pending tasks can be launched");
    if(JSON.parse(item.deps).some(dep=>!dependencyAccepted(ref,dep)))fail("Task dependencies are not accepted");
    if(previous&&isReservedLaunch(previous.state))fail("An invitation is already reserved; reconcile or cancel it first");
    const count=query("SELECT count(*) AS n FROM members WHERE team=? AND left_at IS NULL",ref).n;
    const outstanding=query("SELECT count(*) AS n FROM team_launches l JOIN tasks t ON t.id=l.task WHERE t.team=? AND l.state IN ('dispatching','sent','draft','uncertain')",ref).n;
    if(count+outstanding>=32)fail("Team member limit reached");
    const launchId=id(),attempt=(previous?.attempt??0)+1;
    const workerName=item.title.slice(0,48)+" · "+launchId.slice(0,8);
    const at=now();
    run("INSERT INTO team_launches(task,launch_id,provider,mode,state,worker_name,worker_session,created,updated,attempt) VALUES(?,?,?,?,?,?,NULL,?,?,?) ON CONFLICT(task) DO UPDATE SET launch_id=excluded.launch_id,provider=excluded.provider,mode=excluded.mode,state=excluded.state,worker_name=excluded.worker_name,worker_session=NULL,created=excluded.created,updated=excluded.updated,attempt=excluded.attempt,joined_at=NULL,claimed_at=NULL,diagnostic=NULL",taskId,launchId,NATIVE_CHAT_PROVIDER,mode,"dispatching",workerName,at,at,attempt);
    event(identity,ref,"launch_requested",{taskId,attempt,mode});
    return {launch:publicLaunch(launchFor(taskId)),prompt:buildLaunchInvitation({teamId:ref,taskId,launchId,workerName})};
  }
  function joinMember(identity,ref,name){
    const t=team(identity,ref);
    const existing=query("SELECT * FROM members WHERE team=? AND session=? AND left_at IS NULL",ref,identity.session);
    if(!existing){
      if(query("SELECT count(*) AS n FROM members WHERE team=? AND left_at IS NULL",ref).n>=32)fail("Team member limit reached");
      if(query("SELECT 1 FROM members WHERE team=? AND name=? AND left_at IS NULL",ref,bounded(name,80)))fail("Member name already in use by another conversation. Reuse that conversation or choose a distinct member name; ownership is not transferred.");
      run("INSERT INTO members(team,session,name,seen) VALUES(?,?,?,?) ON CONFLICT(team,session) DO UPDATE SET name=excluded.name,seen=excluded.seen,left_at=NULL",ref,identity.session,bounded(name,80),now());
      event(identity,ref,"joined",{});
    }
    return {t,existing};
  }
  function launchAllowsClaim(identity,item){
    const l=launchFor(item.id);
    if(l&&isReservedLaunch(l.state)&&l.worker_session!==identity.session)return false;
    if(l?.state==="cancelled"&&l.worker_session===identity.session&&item.assignee!==identity.session)return false;
    const pending=query("SELECT l.task FROM team_launches l JOIN tasks t ON t.id=l.task JOIN teams tm ON tm.id=t.team WHERE tm.scope=? AND l.worker_session=? AND l.state='joined' AND t.state='pending' AND l.task<>?",identity.scope,identity.session,item.id);
    return !pending;
  }
  function assertExpectedLaunch(identity,item,expectedLaunchId){
    if(!expectedLaunchId)return;
    const l=launchFor(item.id);
    if(l?.launch_id!==expectedLaunchId||l.worker_session!==identity.session||!["joined","claimed"].includes(l.state))fail("Launch invitation expired or is no longer current");
  }
  function dependencyAccepted(ref,taskId){const item=task(ref,taskId);return item.state==="accepted"&&!item.invalidated_at;}
  function publicTask(t) {
    const { owner, assignee, agent_profile, ...rest } = t;
    const person = owner ? query("SELECT name FROM members WHERE team=? AND session=?", t.team, owner) : null;
    const assigned = assignee ? query("SELECT name FROM members WHERE team=? AND session=?", t.team, assignee) : null;
    return { ...rest, state:t.invalidated_at?"invalidated":t.state, owner: person?.name ?? null, assignee: assigned?.name ?? null, deps: JSON.parse(t.deps), agentProfile:agent_profile?JSON.parse(agent_profile):null };
  }
  function snapshot(identity, ref, touch = true) {
    const t = member(identity, ref, false, touch);
    return {
      team: { id: t.id, name: t.name, projectRef: t.project_ref, role: t.leader === identity.session ? "leader" : "worker" },
      members: all("SELECT name,seen,session=? AS self,session=? AS leader FROM members WHERE team=? AND left_at IS NULL ORDER BY seen DESC", identity.session, t.leader, ref),
      tasks: all("SELECT * FROM tasks WHERE team=? ORDER BY created,id", ref).map(publicTask),
      modelTurnStarted: false,
    };
  }
  function insertTask(identity, ref, { title, brief, mode, deps = [], criteria = [], agentProfile = null }) {
    member(identity, ref, true);
    if (!["readonly","write"].includes(mode) || !Array.isArray(deps) || deps.length > 32 || new Set(deps).size !== deps.length) fail("Invalid task mode or dependencies");
    if (query("SELECT count(*) AS n FROM tasks WHERE team=?",ref).n >= 256) fail("Team task limit reached");
    for (const dep of deps) task(ref, dep);
    if (!Array.isArray(criteria) || criteria.length > 24) fail("At most 24 criteria per task");
    const titles = criteria.map(value => bounded(value,240));
    if (new Set(titles).size !== titles.length) fail("Duplicate criteria");
    const taskId = id();
    run("INSERT INTO tasks(id,team,title,brief,mode,deps,state,created) VALUES(?,?,?,?,?,?,?,?)", taskId,ref,bounded(title,200),bounded(brief),mode,JSON.stringify(deps),"pending",now());
    if(agentProfile){if(agentProfile.mode!==mode)fail("Profile mode must match task permissions");run("UPDATE tasks SET agent_profile=? WHERE id=?",JSON.stringify(agentProfile),taskId);}
    titles.forEach((title,index) => run("INSERT INTO team_criteria(id,task,title,position,state) VALUES(?,?,?,?,?)",id(),taskId,title,index,"pending"));
    event(identity,ref,"task_created",{taskId});
    return publicTask(task(ref,taskId));
  }
  function updateCriterion(identity,ref,taskId,t,item,criterionId,action,note){
    const c=query("SELECT * FROM team_criteria WHERE id=? AND task=?",criterionId,taskId);
    if(!c)fail("Criterion not found");
    const message=bounded(note);
    if(action==="report"){
      if(item.owner!==identity.session||item.state!=="claimed"||c.state==="verified")fail("Only the active worker can report an unverified criterion");
      run("UPDATE team_criteria SET state='reported',evidence=?,review=NULL WHERE id=?",message,criterionId);
    }else if(action==="verify"||action==="reopen"){
      if(t.leader!==identity.session||!["claimed","submitted"].includes(item.state))fail("Only the leader can review an active criterion");
      if(action==="verify"&&c.state!=="reported")fail("Criterion requires reported evidence");
      if(action==="reopen"&&c.state==="pending")fail("Criterion is already pending");
      run("UPDATE team_criteria SET state=?,review=? WHERE id=?",action==="verify"?"verified":"pending",message,criterionId);
    }else fail("Unknown criterion action");
    event(identity,ref,"criterion_"+action,{taskId,criterionId});
  }
  function updateCriteria(identity,ref,taskId,t,item,action,entries){
    if(!Array.isArray(entries)||!entries.length||entries.length>24||new Set(entries.map(e=>e.criterionId)).size!==entries.length)fail("Batch requires 1–24 distinct criteria");
    for(const entry of entries)updateCriterion(identity,ref,taskId,t,item,entry.criterionId,action,entry.note);
  }
  return {
    close() { db.close(); },
    // Local operator/service methods. These are never directly registered as
    // remote tools; only the bounded provisioning service calls them.
    setWorkspacePolicy(connection,projectRef,policy) {
      return tx(()=>{
        const old=this.workspacePolicy(connection,projectRef);
        // Existing workspaces must retain the previous policy, not inherit new exclusions.
        if(old?.limits)run("UPDATE team_managed_workspaces SET record=json_set(record,'$.snapshotLimits',json(?)) WHERE connection=? AND project_ref=? AND json_type(record,'$.baseline')='object' AND json_type(record,'$.snapshotLimits') IS NULL",JSON.stringify(old.limits),connection,projectRef);
        run("INSERT INTO team_workspace_policies VALUES(?,?,?) ON CONFLICT(connection,project_ref) DO UPDATE SET policy=excluded.policy",connection,projectRef,JSON.stringify(policy));
      });
    },
    provisioning(taskId) {
      const row=query("SELECT state,detail,updated FROM team_provisioning WHERE task=?",taskId);
      return row?{...JSON.parse(row.detail),state:row.state,updated:row.updated}:null;
    },
    provisioningStatus(identity,ref,taskId,state,detail={}) {
      return tx(()=>{
      member(identity,ref,false,false);task(ref,taskId);
      if(!["queued","provisioning","retrying","failed","ready"].includes(state))fail("Invalid provisioning state");
      const actor=query("SELECT name FROM members WHERE team=? AND session=?",ref,identity.session)?.name;
      const data={...detail,worker:actor};
      run("INSERT INTO team_provisioning VALUES(?,?,?,?) ON CONFLICT(task) DO UPDATE SET state=excluded.state,detail=excluded.detail,updated=excluded.updated",taskId,state,JSON.stringify(data),now());
      if(["queued","retrying","failed","ready"].includes(state))event(identity,ref,"provisioning_"+state,{taskId,...data});
      });
    },
    workspacePolicy(connection,projectRef) {
      const row=query("SELECT policy FROM team_workspace_policies WHERE connection=? AND project_ref=?",connection,projectRef);
      return row?JSON.parse(row.policy):null;
    },
    workspacePolicies(connection) {
      return all("SELECT project_ref,policy FROM team_workspace_policies WHERE connection=?",connection).map(r=>({projectRef:r.project_ref,...JSON.parse(r.policy)}));
    },
    hasWorkspacePolicies() {return !!query("SELECT 1 FROM team_workspace_policies WHERE json_extract(policy,'$.enabled')=1 LIMIT 1");},
    managedWorkspace(taskId) {
      const row=query("SELECT * FROM team_managed_workspaces WHERE task=?",taskId);
      return row?{...JSON.parse(row.record),taskId:row.task,connection:row.connection,projectRef:row.project_ref,workspaceRef:row.workspace_ref}:null;
    },
    managedWorkspaceMeta(taskId) {
      const row=query("SELECT task,connection,project_ref,workspace_ref,meta FROM team_managed_workspace_meta WHERE task=?",taskId);
      return row?{...JSON.parse(row.meta),taskId:row.task,connection:row.connection,projectRef:row.project_ref,workspaceRef:row.workspace_ref}:null;
    },
    managedWorkspaceMetas(connection,projectRef) {
      return all("SELECT task,connection,project_ref,workspace_ref,meta FROM team_managed_workspace_meta WHERE connection=? AND project_ref=?",connection,projectRef)
        .map(row=>({...JSON.parse(row.meta),taskId:row.task,connection:row.connection,projectRef:row.project_ref,workspaceRef:row.workspace_ref}));
    },
    managedWorkspaces(connection,projectRef) {
      return all("SELECT task FROM team_managed_workspaces WHERE connection=? AND project_ref=?",connection,projectRef).map(r=>this.managedWorkspace(r.task));
    },
    managedByRef(workspaceRef) {
      const row=query("SELECT task FROM team_managed_workspaces WHERE workspace_ref=?",workspaceRef);
      return row?this.managedWorkspace(row.task):null;
    },
    saveManagedWorkspace({taskId,connection,projectRef,workspaceRef,...record}) {
      const old=this.managedWorkspaceMeta(taskId);
      if(old&&(old.connection!==connection||old.projectRef!==projectRef||old.workspaceRef!==workspaceRef))fail("Managed workspace identity cannot change");
      const meta={source:record.source,root:record.root,rootIdentity:record.rootIdentity,status:record.status,mode:record.mode,
        baselineBytes:record.baseline?.bytes??null,skipped:record.baseline?.skipped?.length??0,
        reservationBytes:record.snapshotLimits?.maxBytes??null,integrationStatus:record.integration?.status??null};
      return tx(()=>{
        run("INSERT INTO team_managed_workspaces(task,connection,project_ref,workspace_ref,record) VALUES(?,?,?,?,?) ON CONFLICT(task) DO UPDATE SET record=excluded.record",taskId,connection,projectRef,workspaceRef,JSON.stringify(record));
        run("INSERT INTO team_managed_workspace_meta(task,connection,project_ref,workspace_ref,meta) VALUES(?,?,?,?,?) ON CONFLICT(task) DO UPDATE SET meta=excluded.meta",taskId,connection,projectRef,workspaceRef,JSON.stringify(meta));
      });
    },
    forgetManagedReservation(taskId,workspaceRef) {
      const record=this.managedWorkspaceMeta(taskId);
      if(record?.workspaceRef===workspaceRef&&record.status==="provisioning")run("DELETE FROM team_managed_workspaces WHERE task=?",taskId);
    },
    localTask(taskId) {const row=query("SELECT * FROM tasks WHERE id=?",taskId);return row?publicTask(row):null;},
    invalidateAcceptedForRollback(taskId) {
      return tx(()=>{
        const item=query("SELECT * FROM tasks WHERE id=?",taskId);
        if(!item||item.state!=="accepted")fail("Only accepted tasks can be invalidated");
        if(item.invalidated_at)return;
        const downstream=all("SELECT id,state,deps FROM tasks WHERE team=? AND id<>?",item.team,taskId).filter(t=>JSON.parse(t.deps).includes(taskId)&&t.state!=="pending");
        if(downstream.length)fail("Dependent work has already started; resolve it before rolling back accepted work");
        const t=query("SELECT * FROM teams WHERE id=?",item.team);
        run("UPDATE tasks SET invalidated_at=?,review=? WHERE id=?",now(),"Invalidated by explicit local rollback; create a replacement task and resolve its dependents.",taskId);
        event({session:t.leader},item.team,"acceptance_invalidated",{taskId});
      });
    },
    assertLeader(identity,ref) {member(identity,ref,true,false);},
    taskForClaim(identity,ref,taskId,expectedLaunchId=null) {
      const t=member(identity,ref,false,false),item=task(ref,taskId);
      assertExpectedLaunch(identity,item,expectedLaunchId);
      if(t.leader===identity.session)fail("Leader cannot claim tasks");
      if(item.state!=="pending"||(item.assignee&&item.assignee!==identity.session)||!launchAllowsClaim(identity,item))fail("Task is not available to this worker");
      if(JSON.parse(item.deps).some(dep=>!dependencyAccepted(ref,dep)))fail("Task dependencies are not accepted");
      if(this.active(identity))fail("Finish the current task before claiming another");
      return publicTask(item);
    },
    assertReviewReady(identity,ref,taskId) {
      member(identity,ref,true,false);
      const item=task(ref,taskId);
      if(item.state!=="submitted")fail("Task must be submitted");
      if(query("SELECT 1 FROM team_criteria WHERE task=? AND state<>'verified'",taskId))fail("Verify every criterion before integration");
      return publicTask(item);
    },
    coordinationEvent(identity,ref,kind,body) {member(identity,ref,false,false);event(identity,ref,kind,body);},
    addTasks(identity,ref,specs) {
      return tx(()=>{
        if(!Array.isArray(specs)||!specs.length||specs.length>16)fail("Batch requires 1–16 tasks");
        return {tasks:specs.map(spec=>insertTask(identity,ref,spec))};
      });
    },
    detailAccess(identity,ref){member(identity,ref,false,false);},
    lookup(identity, ref) { const t = team(identity, ref); return { projectRef: t.project_ref }; },
    findByName(identity,name){
      return query("SELECT t.id,t.name,t.project_ref AS projectRef,CASE WHEN m.session IS NULL THEN NULL WHEN t.leader=m.session THEN 'leader' ELSE 'worker' END AS role FROM teams t LEFT JOIN members m ON m.team=t.id AND m.session=? AND m.left_at IS NULL WHERE t.scope=? AND t.name=?",identity.session,identity.scope,bounded(name,120))??null;
    },
    list(identity) { return all("SELECT t.id,t.name,t.project_ref AS projectRef,CASE WHEN m.session IS NULL THEN NULL WHEN t.leader=m.session THEN 'leader' ELSE 'worker' END AS role FROM teams t LEFT JOIN members m ON m.team=t.id AND m.session=? AND m.left_at IS NULL WHERE t.scope=? ORDER BY t.created DESC LIMIT 100", identity.session,identity.scope); },
    requestResume(identity,ref,connection){
      return tx(()=>{
        const t=team(identity,ref);
        if(t.leader===identity.session)return {alreadyCoordinator:true,teamId:ref};
        assertResumeCandidate(identity,t);
        const at=now();
        run("DELETE FROM team_resume_requests WHERE expires<=?",at);
        const previous=query("SELECT * FROM team_resume_requests WHERE team=? AND session=?",ref,identity.session);
        if(previous&&previous.previous_leader===t.leader&&previous.connection===connection)
          return {requestId:previous.id,teamId:ref,teamName:t.name,expiresAt:previous.expires,approved:previous.approved!==null};
        if(query("SELECT count(*) AS n FROM team_resume_requests WHERE team=?",ref).n>=16)fail("Too many pending resume requests; wait for expiration");
        if(previous)run("DELETE FROM team_resume_requests WHERE id=?",previous.id);
        const requestId=id(),expiresAt=at+10*60*1000;
        run("INSERT INTO team_resume_requests(id,team,session,connection,previous_leader,expires) VALUES(?,?,?,?,?,?)",requestId,ref,identity.session,connection,t.leader,expiresAt);
        return {requestId,teamId:ref,teamName:t.name,expiresAt,approved:false};
      });
    },
    // Local CLI only. Never register approval as an MCP tool.
    approveResume(requestId,{connectionId,projectRefs}){
      return tx(()=>{
        const p=query("SELECT r.*,t.name,t.scope,t.project_ref,t.leader FROM team_resume_requests r JOIN teams t ON t.id=r.team WHERE r.id=?",requestId);
        if(!p||p.connection!==connectionId||!projectRefs.includes(p.project_ref)||p.expires<=now()||p.previous_leader!==p.leader)fail("Resume request missing, expired or no longer authorized");
        assertResumeCandidate({scope:p.scope,session:p.session},{id:p.team,leader:p.leader});
        if(p.approved===null)run("UPDATE team_resume_requests SET approved=? WHERE id=?",now(),requestId);
        return {approved:true,teamName:p.name,teamId:p.team,requestId,expiresAt:p.expires};
      });
    },
    resume(identity,ref,requestId,connection){
      return tx(()=>{
        const t=team(identity,ref);
        if(t.leader===identity.session)return snapshot(identity,ref);
        assertResumeCandidate(identity,t);
        const p=query("SELECT * FROM team_resume_requests WHERE id=? AND team=? AND session=?",requestId,ref,identity.session);
        if(!p||p.connection!==connection||p.approved===null||p.expires<=now()||p.previous_leader!==t.leader)fail("Resume requires local approval of this exact request");
        const old=query("SELECT name FROM members WHERE team=? AND session=? AND left_at IS NULL",ref,t.leader);
        if(!old)fail("Coordinator membership is inconsistent");
        // Preserve historical actors and all task/launch ownership. Exactly one
        // active coordinator; no new filesystem or project grant is created.
        const at=now();
        run("UPDATE members SET left_at=? WHERE team=? AND session=?",at,ref,t.leader);
        run("INSERT INTO members(team,session,name,seen,left_at) VALUES(?,?,?,?,NULL) ON CONFLICT(team,session) DO UPDATE SET name=excluded.name,seen=excluded.seen,left_at=NULL",ref,identity.session,old.name,at);
        run("UPDATE teams SET leader=? WHERE id=?",identity.session,ref);
        run("INSERT OR IGNORE INTO team_coordinator_history VALUES(?,?)",ref,identity.session);
        run("DELETE FROM team_resume_requests WHERE team=?",ref);
        event(identity,ref,"coordinator_resumed",{});
        return snapshot(identity,ref);
      });
    },
    rename(identity,ref,name){
      return tx(()=>{
        member(identity,ref,true);
        const value=bounded(name,120);
        if(query("SELECT 1 FROM teams WHERE scope=? AND name=? AND id<>?",identity.scope,value,ref))fail("Team name already exists; choose a fresh name");
        run("UPDATE teams SET name=? WHERE id=?",value,ref);
        event(identity,ref,"team_renamed",{name:value});
        return snapshot(identity,ref);
      });
    },
    create(identity, { name, projectRef, memberName, tasks = [], labSize = null, savedTemplateId = null }) {
      return tx(() => {
        const existing=query("SELECT * FROM teams WHERE scope=? AND name=?",identity.scope,bounded(name,120));
        if(existing){if(savedTemplateId||labSize!==null||existing.leader!==identity.session||existing.project_ref!==projectRef)fail("Team name already exists; choose a fresh name");return snapshot(identity,existing.id);}
        const ref = id();
        run("INSERT INTO teams VALUES(?,?,?,?,?,?)", ref, identity.scope, bounded(name,120), projectRef, identity.session, now());
        run("INSERT INTO members(team,session,name,seen) VALUES(?,?,?,?)", ref, identity.session, bounded(memberName,80), now());
        run("INSERT INTO team_coordinator_history VALUES(?,?)",ref,identity.session);
        event(identity, ref, "created", {});
        if(!Array.isArray(tasks)||tasks.length>16)fail("At most 16 initial tasks");
        if(savedTemplateId){
          const saved=query("SELECT data FROM team_saved_templates WHERE id=? AND scope=?",savedTemplateId,identity.scope);
          if(!saved)fail("Saved team not found");
          const refs=new Map();
          for(const spec of orderTemplateTasks(JSON.parse(saved.data))){const created=insertTask(identity,ref,{...spec,deps:spec.deps.map(d=>refs.get(d))});refs.set(spec.key,created.id);}
        }else for(const spec of tasks)insertTask(identity,ref,spec);
        if(labSize!==null){if(![1,4].includes(labSize)||tasks.length!==labSize||tasks.some(t=>t.mode!=="readonly"))fail("Invalid diagnostic team");run("INSERT INTO team_lab_runs VALUES(?,?)",ref,labSize);}
        return snapshot(identity, ref);
      });
    },
    join(identity, ref, name, claimTaskId = null) {
      return tx(()=>{
        const t=team(identity,ref);
        // Reject deterministic claim conflicts before reserving a member name.
        // Provisioning/authority failures after a valid join remain retryable
        // by the original member; no session can take over another membership.
        if(claimTaskId){
          const item=task(ref,claimTaskId),current=this.active(identity);
          if(t.leader===identity.session)fail("Leader cannot claim tasks");
          const sameClaim=item.state==="claimed"&&item.owner===identity.session&&current?.id===item.id;
          if(!sameClaim){
            if(current)fail("Finish the current task before claiming another");
            if(item.state!=="pending"||(item.assignee&&item.assignee!==identity.session)||!launchAllowsClaim(identity,item))fail("Task is not available to this worker");
            if(JSON.parse(item.deps).some(dep=>!dependencyAccepted(ref,dep)))fail("Task dependencies are not accepted");
          }
        }
        joinMember(identity,ref,name);
        return snapshot(identity,ref);
      });
    },
    claimLaunchId(identity,ref,taskId){
      member(identity,ref,false,false);task(ref,taskId);
      const l=launchFor(taskId);
      return l?.state==="joined"&&l.worker_session===identity.session?l.launch_id:null;
    },
    launchStatus(identity,ref,taskId){
      member(identity,ref,true,false);task(ref,taskId);
      return publicLaunch(launchFor(taskId));
    },
    launchStatuses(identity,ref){
      member(identity,ref,true,false);
      return new Map(all("SELECT l.* FROM team_launches l JOIN tasks t ON t.id=l.task WHERE t.team=?",ref).map(l=>[l.task,publicLaunch(l)]));
    },
    prepareLaunch(identity,ref,taskId,mode){
      return tx(()=>{
        member(identity,ref,true,false);
        const batch=batchFor(ref);
        if(batch&&["ready","reconcile"].includes(batch.state))fail("Resume or stop the existing launch queue first");
        return prepareLaunchInternal(identity,ref,taskId,mode);
      });
    },
    library(identity,ref){
      member(identity,ref,true,false);
      return {profiles:[...BUILTIN_PROFILES,...all("SELECT * FROM team_agent_profiles WHERE scope=? ORDER BY updated DESC",identity.scope).map(p=>({id:p.id,version:p.version,builtin:false,...JSON.parse(p.data)}))],
        templates:all("SELECT id,name,created,json_array_length(data) AS taskCount FROM team_saved_templates WHERE scope=? ORDER BY created DESC",identity.scope)};
    },
    saveProfile(identity,ref,input){
      return tx(()=>{
        member(identity,ref,true,false);
        const value=validateProfile(input);
        if(input.profileId){
          const existing=query("SELECT * FROM team_agent_profiles WHERE id=? AND scope=?",input.profileId,identity.scope);
          if(!existing||existing.version!==input.expectedVersion)fail("Profile changed or is not editable; refresh");
          const version=existing.version+1;
          run("UPDATE team_agent_profiles SET version=?,data=?,updated=? WHERE id=?",version,JSON.stringify(value),now(),existing.id);
          return {id:existing.id,version,builtin:false,...value};
        }
        if(query("SELECT count(*) AS n FROM team_agent_profiles WHERE scope=?",identity.scope).n>=64)fail("Profile library limit reached");
        const profileId=id();
        run("INSERT INTO team_agent_profiles VALUES(?,?,?,?,?)",profileId,identity.scope,1,JSON.stringify(value),now());
        return {id:profileId,version:1,builtin:false,...value};
      });
    },
    applyProfile(identity,ref,taskId,profileId,expectedVersion=null){
      return tx(()=>{
        member(identity,ref,true,false);const item=task(ref,taskId);
        if(item.state!=="pending"||isReservedLaunch(launchFor(taskId)?.state))fail("Apply profiles before launch or claim");
        const profile=this.library(identity,ref).profiles.find(p=>p.id===profileId);
        if(!profile)fail("Profile not found");
        if(expectedVersion!==null&&profile.version!==expectedVersion)fail("Profile version changed; refresh the library");
        if(profile.mode!==item.mode)fail("Profile mode must match task permissions");
        run("UPDATE tasks SET agent_profile=? WHERE id=?",JSON.stringify(profile),taskId);
        event(identity,ref,"profile_applied",{taskId});
        return this.detail(identity,ref,taskId);
      });
    },
    saveTeamTemplate(identity,ref,name){
      return tx(()=>{
        member(identity,ref,true,false);
        const rows=all("SELECT * FROM tasks WHERE team=? ORDER BY created,id",ref);
        if(rows.length<1||rows.length>16)fail("Saved teams require 1–16 tasks");
        if(query("SELECT count(*) AS n FROM team_saved_templates WHERE scope=?",identity.scope).n>=64)fail("Saved team library limit reached");
        const keys=new Map(rows.map((t,i)=>[t.id,String(i)]));
        const specs=rows.map(t=>({key:keys.get(t.id),title:t.title,brief:t.brief,mode:t.mode,deps:JSON.parse(t.deps).map(d=>keys.get(d)),
          criteria:all("SELECT title FROM team_criteria WHERE task=? ORDER BY position",t.id).map(c=>c.title),
          agentProfile:t.agent_profile?JSON.parse(t.agent_profile):null}));
        orderTemplateTasks(specs);
        const templateId=id(),title=bounded(name,120);
        run("INSERT INTO team_saved_templates VALUES(?,?,?,?,?)",templateId,identity.scope,title,JSON.stringify(specs),now());
        return {id:templateId,name:title,taskCount:specs.length};
      });
    },
    launchBatch(identity,ref){
      member(identity,ref,true,false);return batchFor(ref);
    },
    startLaunchBatch(identity,ref,taskIds,mode){
      return tx(()=>{
        member(identity,ref,true,false);
        // Compute and persist the next wave inside the existing transaction.
        if(taskIds===null){
          const mission=missionFor(ref);
          if(!mission)fail("No mission planned");
          if(mission.state!=="ready"||!mission.nextTaskIds.length)fail("No mission tasks ready to launch; refresh or review the existing queue");
          taskIds=mission.nextTaskIds;
        }
        if(!LAUNCH_MODES.includes(mode)||!Array.isArray(taskIds)||!taskIds.length||taskIds.length>4||
           new Set(taskIds).size!==taskIds.length||(mode==="draft"&&taskIds.length!==1))fail("Invalid launch queue");
        const old=batchFor(ref);
        if(old&&["ready","reconcile"].includes(old.state))fail("Resume or stop the existing launch queue first");
        for(const taskId of taskIds){
          const item=task(ref,taskId);
          if(item.state!=="pending"||item.invalidated_at||item.assignee||isReservedLaunch(launchFor(taskId)?.state)||
            JSON.parse(item.deps).some(dep=>!dependencyAccepted(ref,dep)))fail("Selected task is no longer available");
        }
        run("INSERT INTO team_launch_batches(team,batch_id,mode,items,next_index,stopped,created) VALUES(?,?,?,?,0,0,?) ON CONFLICT(team) DO UPDATE SET batch_id=excluded.batch_id,mode=excluded.mode,items=excluded.items,next_index=0,stopped=0,created=excluded.created",
          ref,id(),mode,JSON.stringify(taskIds.map(taskId=>({taskId}))),now());
        event(identity,ref,"launch_queue_created",{count:taskIds.length,mode});
        return batchFor(ref);
      });
    },
    nextLaunchBatch(identity,ref,batchId,index,isBusy=()=>false){
      return tx(()=>{
        member(identity,ref,true,false);
        const batch=batchFor(ref);
        if(!batch||batch.id!==batchId||batch.nextIndex!==index)fail("Launch queue changed; refresh before continuing");
        if(batch.state!=="ready")fail("Launch queue requires reconciliation or is finished");
        const entry=batch.items[index],item=task(ref,entry.taskId);
        if(isBusy(entry.taskId))fail("Task operation in progress; resume after it finishes");
        const unavailable=item.state!=="pending"||item.invalidated_at||item.assignee||isReservedLaunch(launchFor(item.id)?.state)||
          JSON.parse(item.deps).some(dep=>!dependencyAccepted(ref,dep));
        const items=batch.items.map(({state,...row})=>row);
        let prepared=null;
        if(unavailable){
          items[index].skipped="Task is no longer available";
          event(identity,ref,"launch_queue_skipped",{taskId:item.id});
        }else{
          prepared=prepareLaunchInternal(identity,ref,item.id,batch.mode);
          items[index].launchId=prepared.launch.id;
        }
        run("UPDATE team_launch_batches SET items=?,next_index=? WHERE team=?",JSON.stringify(items),index+1,ref);
        return {taskId:item.id,prepared,batch:batchFor(ref)};
      });
    },
    stopLaunchBatch(identity,ref,batchId){
      return tx(()=>{
        member(identity,ref,true,false);
        const batch=batchFor(ref);
        if(!batch||batch.id!==batchId)fail("Launch queue changed");
        run("UPDATE team_launch_batches SET stopped=1 WHERE team=?",ref);
        event(identity,ref,"launch_queue_stopped",{});
        return batchFor(ref);
      });
    },
    labInfo(identity,ref){
      member(identity,ref,false,false);
      return query("SELECT expected FROM team_lab_runs WHERE team=?",ref)??null;
    },
    launchInvitation(identity,ref,taskId,launchId){
      member(identity,ref,true,false);task(ref,taskId);
      const l=launchFor(taskId);
      if(!l||l.launch_id!==launchId||!isReservedLaunch(l.state))fail("No current reserved invitation");
      return {launch:publicLaunch(l),prompt:buildLaunchInvitation({teamId:ref,taskId,launchId,workerName:l.worker_name})};
    },
    launchReceipt(identity,ref,taskId,launchId,outcome,diagnostic=null){
      return tx(()=>{
        member(identity,ref,true,false);task(ref,taskId);
        const l=launchFor(taskId);
        if(!l||l.launch_id!==launchId)fail("Launch attempt no longer current");
        if(outcome!=="uncertain"&&outcome!==(l.mode==="send"?"sent":"draft"))fail("Receipt does not match launch mode");
        if(diagnostic!==null&&!["timeout","rejected","invalid_response","interrupted"].includes(diagnostic))fail("Invalid launch diagnostic");
        const state=nextLaunchReceipt(l.state,outcome);
        if(state!==l.state){
          run("UPDATE team_launches SET state=?,updated=?,diagnostic=? WHERE task=?",state,now(),state==="uncertain"?diagnostic:null,taskId);
          event(identity,ref,"launch_"+state,{taskId,attempt:l.attempt});
        }
        return publicLaunch(launchFor(taskId));
      });
    },
    cancelLaunch(identity,ref,taskId,launchId){
      return tx(()=>{
        member(identity,ref,true,false);const item=task(ref,taskId),l=launchFor(taskId);
        if(!l||l.launch_id!==launchId)fail("Launch attempt no longer current");
        if(l.state==="cancelled")return publicLaunch(l);
        if(item.state!=="pending"||!isReservedLaunch(l.state))fail("Cannot invalidate a claimed task; use existing task recovery");
        if(l.worker_session){
          if(l.state!=="joined"||item.assignee!==l.worker_session||this.active({scope:identity.scope,session:l.worker_session}))fail("Worker has active or changed assignments");
          run("UPDATE tasks SET assignee=NULL WHERE id=?",taskId);
        }
        run("UPDATE team_launches SET state='cancelled',updated=? WHERE task=?",now(),taskId);
        event(identity,ref,"launch_cancelled",{taskId,attempt:l.attempt});
        return publicLaunch(launchFor(taskId));
      });
    },
    joinLaunch(identity,ref,taskId,launchId){
      return tx(()=>{
        const t=team(identity,ref),item=task(ref,taskId),l=launchFor(taskId);
        if(t.leader===identity.session)fail("A native worker must use a separate conversation");
        if(!l||l.launch_id!==launchId||l.state==="cancelled")fail("Launch invitation expired or is no longer current");
        if(l.worker_session&&l.worker_session!==identity.session)fail("Launch invitation already belongs to another conversation");
        if(l.state==="claimed"){
          if(item.invalidated_at||item.owner!==identity.session||!["claimed","submitted","accepted"].includes(item.state))fail("Launch already completed; request a new invitation");
          member(identity,ref,false,false);return {joined:true,launch:publicLaunch(l)};
        }
        if(item.state!=="pending"||item.invalidated_at||(item.assignee&&item.assignee!==identity.session)||JSON.parse(item.deps).some(dep=>!dependencyAccepted(ref,dep)))fail("Launched task is no longer available");
        if(this.active(identity))fail("Conversation already has a different task");
        const other=query("SELECT l.task FROM team_launches l JOIN tasks t ON t.id=l.task JOIN teams tm ON tm.id=t.team WHERE tm.scope=? AND l.worker_session=? AND l.state='joined' AND l.task<>?",identity.scope,identity.session,taskId);
        if(other)fail("Conversation already has a pending launch");
        const existing=query("SELECT name FROM members WHERE team=? AND session=? AND left_at IS NULL",ref,identity.session);
        if(existing&&existing.name!==l.worker_name)fail("Use a fresh worker conversation for this launch");
        joinMember(identity,ref,l.worker_name);
        if(l.state!=="joined"){
          run("UPDATE team_launches SET state='joined',worker_session=?,updated=?,joined_at=?,diagnostic=NULL WHERE task=?",identity.session,now(),now(),taskId);
          run("UPDATE tasks SET assignee=? WHERE id=?",identity.session,taskId);
          event(identity,ref,"launch_joined",{taskId,attempt:l.attempt});
        }
        return {joined:true,launch:publicLaunch(launchFor(taskId))};
      });
    },
    status(identity, ref) { return snapshot(identity, ref); },
    isWorker(identity) {
      return !!query("SELECT 1 FROM members JOIN teams ON teams.id=members.team WHERE teams.scope=? AND members.session=? AND members.left_at IS NULL AND teams.leader<>members.session",identity.scope,identity.session);
    },
    leave(identity,ref) {
      return tx(()=>{
        const t=member(identity,ref);
        if(t.leader===identity.session)fail("Leader cannot leave its team");
        if(this.active(identity)?.team===ref)fail("Release or finish the active task first");
        run("UPDATE team_launches SET state='cancelled',updated=? WHERE worker_session=? AND state='joined' AND task IN (SELECT id FROM tasks WHERE team=? AND state='pending')",now(),identity.session,ref);
        run("UPDATE tasks SET assignee=NULL WHERE team=? AND assignee=? AND state='pending'",ref,identity.session);
        run("UPDATE members SET left_at=? WHERE team=? AND session=?",now(),ref,identity.session);
        event(identity,ref,"left",{});
        return {left:true};
      });
    },
    createMission(identity,ref,{objective,tasks,parallelism=4}){
      return tx(()=>{
        member(identity,ref,true,false);
        const goal=bounded(objective,4000);
        if(!Number.isInteger(parallelism)||parallelism<1||parallelism>4)fail("Mission parallelism must be 1–4");
        if(!Array.isArray(tasks)||tasks.length<1||tasks.length>16)fail("Mission requires 1–16 tasks");
        const specs=tasks.map(s=>{
          if(typeof s.key!=="string"||!/^[a-zA-Z0-9_-]{1,48}$/.test(s.key))fail("Invalid mission task key");
          const deps=s.deps??[],priority=s.priority??0,criteria=s.criteria??[];
          if(!Array.isArray(deps)||deps.length>15||new Set(deps).size!==deps.length||!Number.isInteger(priority)||priority<0||priority>100)fail("Invalid mission dependency or priority");
          if(!Array.isArray(criteria)||criteria.length>24)fail("Invalid mission criteria");
          return {key:s.key,title:bounded(s.title,200),brief:bounded(s.brief),mode:s.mode,deps,priority,criteria:criteria.map(c=>bounded(c,240))};
        });
        const ordered=orderTemplateTasks(specs),encoded=JSON.stringify(specs);
        const existing=query("SELECT * FROM team_missions WHERE team=?",ref);
        if(existing){
          if(existing.objective!==goal||existing.plan!==encoded||existing.parallelism!==parallelism)fail("Mission already exists; use a new team for a different plan");
          return missionFor(ref);
        }
        if(query("SELECT 1 FROM tasks WHERE team=?",ref))fail("Create a new empty team before planning a mission");
        const mapping=new Map();
        for(const spec of ordered){
          const created=insertTask(identity,ref,{...spec,deps:spec.deps.map(key=>mapping.get(key))});
          mapping.set(spec.key,created.id);
        }
        run("INSERT INTO team_missions VALUES(?,?,?,?,?,?)",ref,goal,encoded,JSON.stringify(specs.map(s=>({key:s.key,id:mapping.get(s.key)}))),parallelism,now());
        event(identity,ref,"mission_created",{taskCount:specs.length,parallelism});
        return missionFor(ref);
      });
    },
    mission(identity,ref){member(identity,ref,false,false);return missionFor(ref);},
    linkChat(identity,ref,taskId,expectedOwner,url){
      return tx(()=>{
        member(identity,ref,true,false);
        const item=task(ref,taskId);
        const owner=item.owner?query("SELECT session,name FROM members WHERE team=? AND session=? AND left_at IS NULL",ref,item.owner):null;
        if(!owner||owner.name!==expectedOwner)fail("Task owner changed or is no longer a member; refresh before linking");
        if(url===null){
          run("DELETE FROM team_member_chat_links WHERE team=? AND session=?",ref,owner.session);
          event(identity,ref,"chat_link_removed",{taskId});
          return {linked:false};
        }
        // Only a private ChatGPT conversation permalink, not arbitrary URLs,
        // share links, credentials, query strings or user-provided redirects.
        if(typeof url!=="string"||!/^https:\/\/chatgpt\.com\/c\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i.test(url))fail("Use a ChatGPT conversation URL: https://chatgpt.com/c/...");
        const canonical=new URL(url).href.replace(/\/$/,"").toLowerCase();
        if(query("SELECT 1 FROM team_member_chat_links WHERE team=? AND url=? AND session<>?",ref,canonical,owner.session))fail("This conversation is already linked to another member");
        run("INSERT INTO team_member_chat_links VALUES(?,?,?,?) ON CONFLICT(team,session) DO UPDATE SET url=excluded.url,updated=excluded.updated",ref,owner.session,canonical,now());
        event(identity,ref,"chat_link_saved",{taskId});
        return {linked:true};
      });
    },
    addTask(identity, ref, spec) { return tx(()=>insertTask(identity,ref,spec)); },
    addTemplate(identity,ref,name,brief) {
      return tx(()=>{
        member(identity,ref,true);
        const context=bounded(brief,6000);
        const created=[];
        for(const entry of teamTemplate(name)){
          const {deps,...spec}=entry;
          created.push(insertTask(identity,ref,{...spec,brief:context+"\n\nTask: "+entry.title,
            deps:deps.map(index=>created[index].id)}));
        }
        event(identity,ref,"template_added",{name,taskIds:created.map(t=>t.id)});
        return {tasks:created,template:name};
      });
    },
    assign(identity, ref, taskId, name) {
      return tx(() => {
        const t=member(identity,ref,true);
        const item=task(ref,taskId);
        if(item.state!=="pending")fail("Only pending tasks can be assigned");
        if(isReservedLaunch(launchFor(taskId)?.state))fail("Resolve the reserved launch before assigning this task");
        const target=name===null?null:query("SELECT session FROM members WHERE team=? AND name=? AND left_at IS NULL",ref,bounded(name,80));
        if(name!==null&&(!target||target.session===t.leader))fail("Choose an existing worker");
        run("UPDATE tasks SET assignee=? WHERE id=?",target?.session??null,taskId);
        event(identity,ref,"assigned",{taskId,name});
        return publicTask(task(ref,taskId));
      });
    },
    available(identity,ref) {
      member(identity,ref);
      return all("SELECT * FROM tasks WHERE team=? AND state='pending' AND (assignee IS NULL OR assignee=?) ORDER BY created,id",ref,identity.session)
        .filter(item=>launchAllowsClaim(identity,item)&&JSON.parse(item.deps).every(dep=>dependencyAccepted(ref,dep))).map(publicTask);
    },
    touch(identity,ref) { member(identity,ref); },
    instructions(identity,ref,taskId){
      const team=member(identity,ref,false,false),item=task(ref,taskId);
      const leader=team.leader===identity.session;
      const rows=all("SELECT i.*,s.name AS senderName,r.name AS recipientName FROM team_instructions i JOIN members s ON s.team=i.team AND s.session=i.sender JOIN members r ON r.team=i.team AND r.session=i.recipient WHERE i.team=? AND i.task=? AND (?=1 OR i.recipient=?) ORDER BY i.created,i.id",ref,taskId,leader?1:0,identity.session);
      return rows.map(i=>({
        id:i.id,taskId:i.task,sender:i.senderName,recipient:i.recipientName,created:i.created,
        acknowledgedAt:i.acknowledged,closedAt:i.closed,
        status:i.acknowledged!==null?"acknowledged":i.closed!==null?"closed":"queued",
        actionable:i.closed===null&&i.acknowledged===null&&item.state==="claimed"&&item.owner===i.recipient&&identity.session===i.recipient,
        // A former owner gets a receipt, not a renewed instruction.
        text:leader||(item.owner===identity.session&&i.closed===null)?i.text:null
      }));
    },
    sendInstruction(identity,ref,taskId,expectedOwner,text,requestKey){
      return tx(()=>{
        member(identity,ref,true,false);
        const item=task(ref,taskId),value=bounded(text,2000),key=bounded(requestKey,120);
        const previous=query("SELECT i.*,m.name AS recipientName FROM team_instructions i JOIN members m ON m.team=i.team AND m.session=i.recipient WHERE i.team=? AND i.sender=? AND i.request_key=?",ref,identity.session,key);
        if(previous){
          if(previous.task!==taskId||previous.recipientName!==expectedOwner||previous.text!==value)fail("Instruction request key already used with different content");
          return {queued:true,instructionId:previous.id,replayed:true,modelTurnStarted:false};
        }
        const recipient=item.owner&&query("SELECT session,name FROM members WHERE team=? AND session=? AND left_at IS NULL",ref,item.owner);
        if(item.state!=="claimed"||!recipient||recipient.name!==expectedOwner)fail("Task owner changed or is not active; refresh before sending");
        if(query("SELECT count(*) AS n FROM team_instructions WHERE team=? AND task=?",ref,taskId).n>=32)fail("Task instruction history limit reached");
        const instructionId=id();
        run("INSERT INTO team_instructions(id,team,task,sender,recipient,request_key,text,created) VALUES(?,?,?,?,?,?,?,?)",instructionId,ref,taskId,identity.session,recipient.session,key,value,now());
        return {queued:true,instructionId,replayed:false,modelTurnStarted:false};
      });
    },
    acknowledgeInstruction(identity,ref,taskId,instructionId){
      return tx(()=>{
        member(identity,ref,false,false);const item=task(ref,taskId);
        const message=query("SELECT * FROM team_instructions WHERE team=? AND task=? AND id=? AND recipient=?",ref,taskId,instructionId,identity.session);
        if(!message)fail("Instruction not addressed to this conversation");
        if(message.acknowledged!==null)return {acknowledged:true,instructionId,replayed:true,modelTurnStarted:false};
        if(message.closed!==null||item.state!=="claimed"||item.owner!==identity.session)fail("Instruction is no longer active");
        run("UPDATE team_instructions SET acknowledged=? WHERE id=?",now(),instructionId);
        return {acknowledged:true,instructionId,replayed:false,modelTurnStarted:false};
      });
    },
    inspectTask(identity, ref, taskId) { member(identity,ref); return publicTask(task(ref,taskId)); },
    detail(identity, ref, taskId) {
      member(identity,ref,false,false);
      return { ...publicTask(task(ref,taskId)),
        instructions:this.instructions(identity,ref,taskId),
        criteria: all("SELECT * FROM team_criteria WHERE task=? ORDER BY position",taskId),
        blocker: query("SELECT reason,created FROM team_blockers WHERE task=?",taskId) ?? null };
    },
    dashboard(identity,ref,{after=null,taskId=null}={}) {
      const state=snapshot(identity,ref,false);
      const criteria=all("SELECT c.task,c.state FROM team_criteria c JOIN tasks t ON t.id=c.task WHERE t.team=? ORDER BY c.position",ref);
      const blockers=new Map(all("SELECT b.* FROM team_blockers b JOIN tasks t ON t.id=b.task WHERE t.team=?",ref).map(b=>[b.task,b]));
      const states=new Map(state.tasks.map(t=>[t.id,t.state]));
      const byTask=new Map();
      for(const c of criteria) {
        if(!byTask.has(c.task))byTask.set(c.task,[]);
        byTask.get(c.task).push(c);
      }
      const activity=new Map(all("SELECT a.* FROM team_task_activity a JOIN tasks t ON t.id=a.task WHERE t.team=?",ref).map(a=>[a.task,a]));
      const tasks=state.tasks.map(t=>{
        const list=byTask.get(t.id)??[];
        const {brief,result,review,agentProfile,...summary}=t;
        const last=activity.get(t.id);
        // Link follows the current owner, not the original task or invitation.
        // Never expose another user's link in worker dashboards.
        const chatLink=state.team.role==="leader"&&t.owner?query("SELECT l.url,l.updated FROM team_member_chat_links l JOIN members m ON m.team=l.team AND m.session=l.session JOIN tasks x ON x.team=m.team AND x.owner=m.session WHERE x.id=? AND x.team=? AND m.left_at IS NULL",t.id,ref)??null:null;
        return {...summary,chatLink,agentProfile:agentProfile?{id:agentProfile.id,name:agentProfile.name,version:agentProfile.version}:null,lastActivity:last?{kind:last.kind,at:last.at,label:last.label}:null,waitingFor:t.deps.filter(dep=>states.get(dep)!=="accepted"),
          progress:{total:list.length,reported:list.filter(c=>c.state==="reported").length,verified:list.filter(c=>c.state==="verified").length},
          blocker:blockers.get(t.id)?.reason??null};
      });
      const sql="SELECT e.seq,e.kind,e.body,e.created,m.name FROM team_events e JOIN members m ON m.team=e.team AND m.session=e.actor WHERE e.team=?";
      const raw=after===null?all(sql+" ORDER BY e.seq DESC LIMIT 50",ref).reverse():all(sql+" AND e.seq>? ORDER BY e.seq LIMIT 101",ref,after);
      const rows=raw.slice(0,100);
      return {team:state.team,members:state.members,tasks,events:rows.map(e=>({...e,body:JSON.parse(e.body)})),
        nextCursor:rows.at(-1)?.seq??after??0,hasMore:raw.length>100,at:now(),detail:taskId?this.detail(identity,ref,taskId):null,modelTurnStarted:false};
    },
    criterion(identity,ref,taskId,criterionId,action,note) {
      return tx(()=>{
        const t=member(identity,ref),item=task(ref,taskId);
        updateCriterion(identity,ref,taskId,t,item,criterionId,action,note);
        return this.detail(identity,ref,taskId);
      });
    },
    criterionBatch(identity,ref,taskId,action,entries){
      return tx(()=>{
        const t=member(identity,ref),item=task(ref,taskId);
        updateCriteria(identity,ref,taskId,t,item,action,entries);
        return this.detail(identity,ref,taskId);
      });
    },
    blocker(identity,ref,taskId,reason) {
      return tx(()=>{
        const t=member(identity,ref),item=task(ref,taskId);
        if(item.state!=="claimed"||(item.owner!==identity.session&&t.leader!==identity.session))fail("Only the active worker or leader can update a blocker");
        if(reason===null)run("DELETE FROM team_blockers WHERE task=?",taskId);
        else run("INSERT INTO team_blockers VALUES(?,?,?) ON CONFLICT(task) DO UPDATE SET reason=excluded.reason,created=excluded.created",taskId,bounded(reason,1000),now());
        event(identity,ref,reason===null?"blocker_resolved":"blocked",{taskId});
        return this.detail(identity,ref,taskId);
      });
    },
    transfer(identity,ref,taskId,memberName,note) {
      return tx(()=>{
        const t=member(identity,ref,true),item=task(ref,taskId);
        if(item.state!=="claimed")fail("Only claimed tasks can be transferred");
        const target=query("SELECT session FROM members WHERE team=? AND name=? AND left_at IS NULL",ref,bounded(memberName,80));
        if(!target||target.session===t.leader||target.session===item.owner)fail("Choose a different joined worker");
        if(this.active({scope:identity.scope,session:target.session}))fail("Target worker already has an active task");
        if(!launchAllowsClaim({scope:identity.scope,session:target.session},item))fail("Target worker has a pending native launch");
        run("UPDATE team_instructions SET closed=? WHERE task=? AND closed IS NULL",now(),taskId);
        run("UPDATE tasks SET owner=?,assignee=? WHERE id=?",target.session,target.session,taskId);
        event(identity,ref,"transferred",{taskId,to:memberName,note:bounded(note)});
        return this.detail(identity,ref,taskId);
      });
    },
    recordOperation(identity,taskId,{tool,outcome,durationMs,commandId=null,exitCode=null,label=null,file=null,requestId=null,phase=null,queueMs=null,guardMs=null,executionMs=null,requestedOperations=null}) {
      const current=this.active(identity);
      if(!current||current.id!==taskId)return;
      if(!/^(?:codex|local_mcp|studio)\.[a-z_]+$/.test(tool)||!["ok","failed","started"].includes(outcome))fail("Invalid operation event");
      event(identity,current.team,"operation",{taskId,tool,outcome,durationMs:Math.max(0,Math.round(durationMs)),commandId,exitCode,
        ...(label?{label:bounded(label,100)}:{}),...(file?{file:bounded(file,4096)}:{}),
        ...(requestId?{requestId,phase,queueMs,guardMs,executionMs}:{}),...(requestedOperations!==null?{requestedOperations}:{})});
    },
    operationSummary(identity,ref) {
      member(identity,ref,true,false);
      const rows=all("SELECT e.body,m.name FROM team_events e JOIN members m ON m.team=e.team AND m.session=e.actor WHERE e.team=? AND e.kind='operation' ORDER BY e.seq DESC LIMIT 1001",ref);
      const groups=new Map(),byTool=new Map();
      for(const row of rows.slice(0,1000)){
        const e=JSON.parse(row.body),key=JSON.stringify([e.taskId,row.name]);
        const g=groups.get(key)??{taskId:e.taskId,agent:row.name,count:0,failed:0,totalDurationMs:0,stageSamples:0,queueMs:0,guardMs:0,executionMs:0};
        g.count++;if(e.outcome==="failed")g.failed++;g.totalDurationMs+=e.durationMs;
        if(e.requestId){g.stageSamples++;g.queueMs+=e.queueMs??0;g.guardMs+=e.guardMs??0;g.executionMs+=e.executionMs??0;}
        groups.set(key,g);
        const tool=byTool.get(e.tool)??{tool:e.tool,count:0,failed:0,totalDurationMs:0};tool.count++;tool.failed+=Number(e.outcome==="failed");tool.totalDurationMs+=e.durationMs;byTool.set(e.tool,tool);
      }
      return {scope:"latest 1000 recorded project operations in this team; excludes client/model latency",truncated:rows.length>1000,agents:[...groups.values()],byTool:[...byTool.values()].sort((a,b)=>a.tool.localeCompare(b.tool))};
    },
    active(identity) {
      const row = query("SELECT tasks.* FROM tasks JOIN teams ON teams.id=tasks.team WHERE teams.scope=? AND owner=? AND (state='claimed' OR (state='submitted' AND mode='write'))", identity.scope,identity.session);
      return row ?? null;
    },
    submittedByOwner(identity,ref,taskId) {
      member(identity,ref,false,false);
      const item=task(ref,taskId);
      return item.state==="submitted"&&item.owner===identity.session?item:null;
    },
    claim(identity, ref, taskId, workspace, { baseSha = null, branch = null, workspaceKind = null, expectedLaunchId = null } = {}) {
      return tx(() => {
        const t = member(identity,ref);
        const item = task(ref,taskId);
        assertExpectedLaunch(identity,item,expectedLaunchId);
        if (t.leader === identity.session) fail("The leader coordinates and reviews; use a worker conversation to claim tasks");
        if (item.state === "claimed" && item.owner === identity.session && item.workspace === workspace) return publicTask(item);
        if (item.state !== "pending" || (item.assignee && item.assignee!==identity.session)||!launchAllowsClaim(identity,item)) fail("Task is not available to this worker");
        if (JSON.parse(item.deps).some(dep => !dependencyAccepted(ref,dep))) fail("Task dependencies are not accepted");
        if (this.active(identity)) fail("Finish the current task before claiming another");
        if (item.mode === "readonly" ? workspace !== t.project_ref : workspace === t.project_ref) fail("Task requires its designated workspace mode");
        if (query("SELECT 1 FROM team_cleanup_locks WHERE workspace=?",workspace)) fail("Workspace already reserved for cleanup");
        if (item.mode === "write" && query("SELECT 1 FROM tasks WHERE workspace=? AND mode='write' AND state IN ('claimed','submitted')",workspace)) fail("Workspace already reserved");
        run("UPDATE tasks SET state='claimed',owner=?,workspace=?,base_sha=?,branch=?,workspace_kind=? WHERE id=?",identity.session,workspace,baseSha,branch,workspaceKind,taskId);
        const launched=launchFor(taskId);
        if(launched?.state==="joined"&&launched.worker_session===identity.session){run("UPDATE team_launches SET state='claimed',updated=?,claimed_at=? WHERE task=?",now(),now(),taskId);event(identity,ref,"launch_claimed",{taskId,attempt:launched.attempt});}
        event(identity,ref,"claimed",{taskId});
        return publicTask(task(ref,taskId));
      });
    },
    reserveCleanup(workspace) {
      return tx(()=>{
        if(query("SELECT 1 FROM tasks WHERE workspace=? AND state IN ('claimed','submitted')",workspace))fail("Workspace has an active Teams task");
        if(query("SELECT 1 FROM team_cleanup_locks WHERE workspace=?",workspace))fail("Workspace cleanup already reserved");
        run("INSERT INTO team_cleanup_locks VALUES(?)",workspace);
      });
    },
    releaseCleanup(workspace) { run("DELETE FROM team_cleanup_locks WHERE workspace=?",workspace); },
    recordCommand(identity, taskId, commandId) {
      const current = this.active(identity);
      if (!current || current.id !== taskId || current.state !== "claimed") fail("No matching active task");
      run("INSERT INTO team_commands(command_id,task,session) VALUES(?,?,?)",commandId,taskId,identity.session);
    },
    observeCommand(identity,commandId,status,exitCode=null) {
      return tx(()=>{
        const row=this.commandOwner(commandId),current=this.active(identity);
        if(!row||row.session!==identity.session||current?.id!==row.task)return;
        if(typeof status!=="string"||!status||status.length>32||row.last_status===status)return;
        run("UPDATE team_commands SET last_status=? WHERE command_id=?",status,commandId);
        event(identity,current.team,"command_state",{taskId:row.task,commandId,status,exitCode});
      });
    },
    commandOwner(commandId) { return query("SELECT * FROM team_commands WHERE command_id=?", commandId) ?? null; },
    commandIds() { return all("SELECT command_id FROM team_commands").map(row=>row.command_id); },
    commands(taskId) { return all("SELECT command_id FROM team_commands WHERE task=? ORDER BY rowid",taskId).map(row=>row.command_id); },
    recentCommands(taskId,limit=12) {return all("SELECT command_id FROM team_commands WHERE task=? ORDER BY rowid DESC LIMIT ?",taskId,limit).reverse().map(row=>row.command_id);},
    unsettledCommandIds(taskId=null){return (taskId?all("SELECT command_id FROM team_commands WHERE task=? AND (last_status IS NULL OR last_status IN ('starting','running','stopping'))",taskId):all("SELECT command_id FROM team_commands WHERE last_status IS NULL OR last_status IN ('starting','running','stopping')")).map(r=>r.command_id);},
    release(identity,ref,taskId,note) {
      return tx(() => {
        const t = member(identity,ref);
        const item = task(ref,taskId);
        if (item.state !== "claimed" || (item.owner !== identity.session && t.leader !== identity.session)) fail("Release requires the task owner or leader and a claimed task");
        if(launchFor(taskId)?.state==="claimed"){
          run("UPDATE team_launches SET state='cancelled',updated=? WHERE task=?",now(),taskId);
          run("UPDATE tasks SET assignee=NULL WHERE id=?",taskId);
        }
        run("UPDATE team_instructions SET closed=? WHERE task=? AND closed IS NULL",now(),taskId);
        run("UPDATE tasks SET state='pending',owner=NULL,workspace=NULL,base_sha=NULL,branch=NULL,result=NULL,commit_sha=NULL,review=NULL,workspace_kind=NULL,submission_digest=NULL WHERE id=?",taskId);
        run("UPDATE team_criteria SET state='pending',evidence=NULL,review=NULL WHERE task=?",taskId);
        run("DELETE FROM team_blockers WHERE task=?",taskId);
        event(identity,ref,"released",{taskId,note:bounded(note)});
        return publicTask(task(ref,taskId));
      });
    },
    submit(identity,ref,taskId,result,commitSha,submissionDigest=null,evidence=[]) {
      return tx(() => {
        const t=member(identity,ref);
        const item = task(ref,taskId);
        if (item.owner !== identity.session || item.state !== "claimed") fail("Only the active task owner can submit");
        if(evidence.length)updateCriteria(identity,ref,taskId,t,item,"report",evidence);
        if(item.mode==="write"&&item.workspace_kind==="files"){
          if(!/^[a-f0-9]{64}$/.test(submissionDigest??""))fail("File task requires a verified manifest digest");
        }else if (item.mode === "write" && !/^[0-9a-f]{40,64}$/.test(commitSha ?? "")) fail("Write task requires a commit");
        if(query("SELECT 1 FROM team_blockers WHERE task=?",taskId))fail("Resolve the blocker before submission");
        if(query("SELECT 1 FROM team_criteria WHERE task=? AND state='pending'",taskId))fail("Report evidence for every criterion before submission");
        run("UPDATE team_instructions SET closed=? WHERE task=? AND closed IS NULL",now(),taskId);
        run("UPDATE tasks SET state='submitted',result=?,commit_sha=?,submission_digest=? WHERE id=?",bounded(result),commitSha ?? null,submissionDigest,taskId);
        // A write task is reviewed against its final submitted commit, not a
        // previous working-tree observation. Preserve evidence for rechecking.
        if(item.mode==="write")run("UPDATE team_criteria SET state='reported',review=NULL WHERE task=? AND state='verified'",taskId);
        event(identity,ref,"submitted",{taskId,commitSha:commitSha??null,submissionDigest});
        return publicTask(task(ref,taskId));
      });
    },
    review(identity,ref,taskId,accept,note) {
      return tx(() => {
        member(identity,ref,true);
        const item = task(ref,taskId);
        if (item.state !== "submitted" || item.owner === identity.session) fail("Review requires another member's submitted task");
        if(accept&&query("SELECT 1 FROM team_criteria WHERE task=? AND state<>'verified'",taskId))fail("Verify every criterion before acceptance");
        if(!accept&&item.mode==="readonly"){
          if(!query("SELECT 1 FROM members WHERE team=? AND session=? AND left_at IS NULL",ref,item.owner))fail("The previous worker left this team. Ask that worker to rejoin before requesting changes.");
          const current=this.active({scope:identity.scope,session:item.owner});
          if(current&&current.id!==item.id)fail("The worker has another active task. Keep this submission pending review until the worker is available.");
        }
        run("UPDATE tasks SET state=?,review=? WHERE id=?",accept?"accepted":"claimed",bounded(note),taskId);
        if(!accept)run("UPDATE team_criteria SET state='reported',review=NULL WHERE task=? AND state='verified'",taskId);
        event(identity,ref,accept?"accepted":"changes_requested",{taskId});
        return publicTask(task(ref,taskId));
      });
    },
    publishBatch(identity,ref,notes,batchId) {
      return tx(()=>{
        member(identity,ref);
        const key=bounded(batchId,120);
        if(!Array.isArray(notes)||notes.length<1||notes.length>8)fail("Invalid memory batch");
        const texts=notes.map(note=>bounded(note,4000));
        if(texts.reduce((n,note)=>n+note.length,0)>16000)fail("Oversized memory batch");
        const payload=JSON.stringify(texts);
        const previous=query("SELECT notes FROM team_memory_batches WHERE team=? AND actor=? AND batch_id=?",ref,identity.session,key);
        if(previous){if(previous.notes!==payload)fail("Batch key already used with different notes");return {published:true,count:texts.length,replayed:true};}
        run("INSERT INTO team_memory_batches VALUES(?,?,?,?)",ref,identity.session,key,payload);
        for(const text of texts)event(identity,ref,"memory",{text,batchId:key});
        return {published:true,count:texts.length,replayed:false};
      });
    },
    publish(identity,ref,kind,body,to=null) {
      return tx(() => {
        member(identity,ref);
        if (!["memory","message","blocker"].includes(kind)) fail("Invalid team event");
        if(to!==null&&!query("SELECT 1 FROM members WHERE team=? AND name=? AND left_at IS NULL",ref,bounded(to,80)))fail("Recipient is not a joined member");
        event(identity,ref,kind,{text:bounded(body),...(to?{to}:{})});
        return { published:true };
      });
    },
    events(identity,ref,after=0) {
      member(identity,ref);
      const events = all("SELECT e.seq,e.kind,e.body,e.created,m.name FROM team_events e JOIN members m ON m.team=e.team AND m.session=e.actor WHERE e.team=? AND e.seq>? ORDER BY e.seq LIMIT 101",ref,after);
      return { events: events.slice(0,100).map(e=>({...e,body:JSON.parse(e.body)})), nextCursor: events.length ? events[Math.min(events.length,100)-1].seq : after, hasMore:events.length>100 };
    },
  };
}
