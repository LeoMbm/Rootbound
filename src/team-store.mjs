import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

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
    CREATE UNIQUE INDEX IF NOT EXISTS team_one_active ON tasks(owner) WHERE state IN ('claimed','submitted');
    CREATE UNIQUE INDEX IF NOT EXISTS team_one_workspace ON tasks(workspace) WHERE mode='write' AND state IN ('claimed','submitted');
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
  });
  function team(identity, ref) {
    return query("SELECT * FROM teams WHERE id=? AND scope=?", ref, identity.scope) ?? fail("Team not found on this connection");
  }
  function member(identity, ref, leader = false) {
    const t = team(identity, ref);
    if (!query("SELECT 1 FROM members WHERE team=? AND session=? AND left_at IS NULL", ref, identity.session)) fail("Join the team first");
    if (leader && t.leader !== identity.session) fail("Only the team leader can perform this operation");
    run("UPDATE members SET seen=? WHERE team=? AND session=?", now(), ref, identity.session);
    return t;
  }
  function task(ref, taskId) {
    return query("SELECT * FROM tasks WHERE id=? AND team=?", taskId, ref) ?? fail("Task not found");
  }
  function event(identity, ref, kind, body) {
    run("INSERT INTO team_events(team,actor,kind,body,created) VALUES(?,?,?,?,?)", ref, identity.session, kind, JSON.stringify(body), now());
  }
  function publicTask(t) {
    const { owner, assignee, ...rest } = t;
    const person = owner ? query("SELECT name FROM members WHERE team=? AND session=?", t.team, owner) : null;
    const assigned = assignee ? query("SELECT name FROM members WHERE team=? AND session=?", t.team, assignee) : null;
    return { ...rest, owner: person?.name ?? null, assignee: assigned?.name ?? null, deps: JSON.parse(t.deps) };
  }
  function snapshot(identity, ref) {
    const t = member(identity, ref);
    return {
      team: { id: t.id, name: t.name, projectRef: t.project_ref, role: t.leader === identity.session ? "leader" : "worker" },
      members: all("SELECT name,seen,session=? AS self,session=? AS leader FROM members WHERE team=? AND left_at IS NULL ORDER BY seen DESC", identity.session, t.leader, ref),
      tasks: all("SELECT * FROM tasks WHERE team=? ORDER BY created,id", ref).map(publicTask),
      modelTurnStarted: false,
    };
  }
  return {
    close() { db.close(); },
    lookup(identity, ref) { const t = team(identity, ref); return { projectRef: t.project_ref }; },
    list(identity) { return all("SELECT id,name,project_ref AS projectRef FROM teams WHERE scope=? ORDER BY created DESC LIMIT 100", identity.scope); },
    create(identity, { name, projectRef, memberName }) {
      return tx(() => {
        const existing=query("SELECT * FROM teams WHERE scope=? AND name=?",identity.scope,bounded(name,120));
        if(existing){if(existing.leader!==identity.session||existing.project_ref!==projectRef)fail("Team name already exists");return snapshot(identity,existing.id);}
        const ref = id();
        run("INSERT INTO teams VALUES(?,?,?,?,?,?)", ref, identity.scope, bounded(name,120), projectRef, identity.session, now());
        run("INSERT INTO members(team,session,name,seen) VALUES(?,?,?,?)", ref, identity.session, bounded(memberName,80), now());
        event(identity, ref, "created", {});
        return snapshot(identity, ref);
      });
    },
    join(identity, ref, name) {
      return tx(() => {
        team(identity, ref);
        const existing = query("SELECT 1 FROM members WHERE team=? AND session=? AND left_at IS NULL", ref, identity.session);
        if (!existing && query("SELECT count(*) AS n FROM members WHERE team=? AND left_at IS NULL", ref).n >= 32) fail("Team member limit reached");
        if (!existing) {
          if (query("SELECT 1 FROM members WHERE team=? AND name=? AND left_at IS NULL",ref,bounded(name,80))) fail("Member name already in use");
          run("INSERT INTO members(team,session,name,seen) VALUES(?,?,?,?) ON CONFLICT(team,session) DO UPDATE SET name=excluded.name,seen=excluded.seen,left_at=NULL", ref, identity.session, bounded(name,80), now());
          event(identity,ref,"joined",{});
        }
        return snapshot(identity, ref);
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
        run("UPDATE tasks SET assignee=NULL WHERE team=? AND assignee=? AND state='pending'",ref,identity.session);
        run("UPDATE members SET left_at=? WHERE team=? AND session=?",now(),ref,identity.session);
        event(identity,ref,"left",{});
        return {left:true};
      });
    },
    addTask(identity, ref, { title, brief, mode, deps = [] }) {
      return tx(() => {
        member(identity, ref, true);
        if (!["readonly","write"].includes(mode) || !Array.isArray(deps) || deps.length > 32 || new Set(deps).size !== deps.length) fail("Invalid task mode or dependencies");
        if (query("SELECT count(*) AS n FROM tasks WHERE team=?",ref).n >= 256) fail("Team task limit reached");
        for (const dep of deps) task(ref, dep);
        const taskId = id();
        run("INSERT INTO tasks(id,team,title,brief,mode,deps,state,created) VALUES(?,?,?,?,?,?,?,?)", taskId,ref,bounded(title,200),bounded(brief),mode,JSON.stringify(deps),"pending",now());
        event(identity,ref,"task_created",{taskId});
        return publicTask(task(ref,taskId));
      });
    },
    assign(identity, ref, taskId, name) {
      return tx(() => {
        const t=member(identity,ref,true);
        const item=task(ref,taskId);
        if(item.state!=="pending")fail("Only pending tasks can be assigned");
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
        .filter(item=>JSON.parse(item.deps).every(dep=>task(ref,dep).state==="accepted")).map(publicTask);
    },
    touch(identity,ref) { member(identity,ref); },
    inspectTask(identity, ref, taskId) { member(identity,ref); return publicTask(task(ref,taskId)); },
    active(identity) {
      const row = query("SELECT tasks.* FROM tasks JOIN teams ON teams.id=tasks.team WHERE teams.scope=? AND owner=? AND state IN ('claimed','submitted')", identity.scope,identity.session);
      return row ?? null;
    },
    claim(identity, ref, taskId, workspace, { baseSha = null, branch = null } = {}) {
      return tx(() => {
        const t = member(identity,ref);
        const item = task(ref,taskId);
        if (t.leader === identity.session) fail("The leader coordinates and reviews; use a worker conversation to claim tasks");
        if (item.state === "claimed" && item.owner === identity.session && item.workspace === workspace) return publicTask(item);
        if (item.state !== "pending" || (item.assignee && item.assignee!==identity.session)) fail("Task is not available to this worker");
        if (JSON.parse(item.deps).some(dep => task(ref,dep).state !== "accepted")) fail("Task dependencies are not accepted");
        if (this.active(identity)) fail("Finish the current task before claiming another");
        if (item.mode === "readonly" ? workspace !== t.project_ref : workspace === t.project_ref) fail("Task requires its designated workspace mode");
        if (query("SELECT 1 FROM team_cleanup_locks WHERE workspace=?",workspace)) fail("Workspace already reserved for cleanup");
        if (item.mode === "write" && query("SELECT 1 FROM tasks WHERE workspace=? AND mode='write' AND state IN ('claimed','submitted')",workspace)) fail("Workspace already reserved");
        run("UPDATE tasks SET state='claimed',owner=?,workspace=?,base_sha=?,branch=? WHERE id=?",identity.session,workspace,baseSha,branch,taskId);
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
      run("INSERT INTO team_commands VALUES(?,?,?)",commandId,taskId,identity.session);
    },
    commandOwner(commandId) { return query("SELECT * FROM team_commands WHERE command_id=?", commandId) ?? null; },
    commandIds() { return all("SELECT command_id FROM team_commands").map(row=>row.command_id); },
    commands(taskId) { return all("SELECT command_id FROM team_commands WHERE task=?",taskId).map(row=>row.command_id); },
    release(identity,ref,taskId,note) {
      return tx(() => {
        const t = member(identity,ref);
        const item = task(ref,taskId);
        if (item.state !== "claimed" || (item.owner !== identity.session && t.leader !== identity.session)) fail("Release requires the task owner or leader and a claimed task");
        run("UPDATE tasks SET state='pending',owner=NULL,workspace=NULL,base_sha=NULL,branch=NULL,result=NULL,commit_sha=NULL,review=NULL WHERE id=?",taskId);
        event(identity,ref,"released",{taskId,note:bounded(note)});
        return publicTask(task(ref,taskId));
      });
    },
    submit(identity,ref,taskId,result,commitSha) {
      return tx(() => {
        member(identity,ref);
        const item = task(ref,taskId);
        if (item.owner !== identity.session || item.state !== "claimed") fail("Only the active task owner can submit");
        if (item.mode === "write" && !/^[0-9a-f]{40,64}$/.test(commitSha ?? "")) fail("Write task requires a commit");
        run("UPDATE tasks SET state='submitted',result=?,commit_sha=? WHERE id=?",bounded(result),commitSha ?? null,taskId);
        event(identity,ref,"submitted",{taskId});
        return publicTask(task(ref,taskId));
      });
    },
    review(identity,ref,taskId,accept,note) {
      return tx(() => {
        member(identity,ref,true);
        const item = task(ref,taskId);
        if (item.state !== "submitted" || item.owner === identity.session) fail("Review requires another member's submitted task");
        run("UPDATE tasks SET state=?,review=? WHERE id=?",accept?"accepted":"claimed",bounded(note),taskId);
        event(identity,ref,accept?"accepted":"changes_requested",{taskId});
        return publicTask(task(ref,taskId));
      });
    },
    publish(identity,ref,kind,body) {
      return tx(() => {
        member(identity,ref);
        if (!["memory","message","blocker"].includes(kind)) fail("Invalid team event");
        event(identity,ref,kind,{text:bounded(body)});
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
