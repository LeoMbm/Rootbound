import {AsyncLocalStorage} from "node:async_hooks";
import {realpath} from "node:fs/promises";
import { resolveProjectScope } from "./project-scope.mjs";

export function createConnectionScopedAuthorityExecutor({ base, store, projectAccessProvider }) {
  if (!base || !store || typeof projectAccessProvider !== "function") throw new Error("connection-scoped authority requires base, store, and projectAccessProvider");
  const requestLease=new AsyncLocalStorage();
  const same=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
  async function scopeFor(input){
    const current=requestLease.getStore(),access=await projectAccessProvider();
    if(current&&(!current.active||!access?.enforced||access.connectionId!==current.connectionId))throw new Error("Authority operation is no longer authorized");
    const cwd=await resolveScopedCwd({cwd:input.cwd??null,store,projectAccessProvider:async()=>access});
    if(current&&!store.listProjects().some(p=>p.projectRef===current.projectRef&&p.trusted&&same(p.root,current.root)))throw new Error("Workspace trust revoked");
    return cwd;
  }
  function leaseFor(cwd,access){
    const current=requestLease.getStore();
    if(!current)return null;
    if(!current.active)throw new Error("Authority operation has ended");
    if(!same(current.root,cwd))throw new Error("Authority operation cannot change workspace");
    if(current.lease.access==="readOnly"&&access!=="readOnly")throw new Error("Authority operation cannot escalate read-only access");
    return current;
  }
  function narrow(current,access){
    const lease=current.lease;
    return Object.freeze({...lease,access,permissionProfile:access==="readOnly"?":read-only":lease.permissionProfile,
      async exec(input={}){
        if(!current.active)throw new Error("Authority operation has ended");
        const requested=input.access??access;
        if(access==="readOnly"&&requested!=="readOnly")throw new Error("Read-only lease cannot escalate");
        if(input.cwd&&!same(current.root,input.cwd))throw new Error("Authority operation cannot change workspace");
        await scopeFor({cwd:current.root});
        return lease.exec({...input,access:requested});
      }});
  }
  return {
    // Internal request-scoped lease. Never shared across MCP calls or exposed
    // as a model-selected permission. The underlying sandbox still executes.
    async runWithExactAuthority(input,operation){
      if(requestLease.getStore())throw new Error("Nested exact authority operation");
      const grant=await projectAccessProvider();
      if(!grant?.enforced||!grant.connectionId)throw new Error("Exact authority requires a saved scoped connection");
      const cwd=await resolveScopedCwd({cwd:input.cwd,store,projectAccessProvider:async()=>grant});
      const root=await realpath(cwd);
      const project=store.listProjects().find(p=>p.trusted&&same(p.root,root)&&grant.projectRefs.includes(p.projectRef));
      if(!project)throw new Error("Workspace is not locally trusted");
      return base.withAuthority({...input,cwd:root},async lease=>{
        if(!lease.trustedAncestor||!same(root,await realpath(lease.trustedAncestor)))throw new Error("Workspace requires exact-root trust");
        const context={root,lease,active:true,connectionId:grant.connectionId,projectRef:project.projectRef};
        try{return await requestLease.run(context,operation);}
        finally{context.active=false;}
      });
    },
    get codexVersion() { return base.codexVersion; },
    get defaultCwd() {
      const projects = store.listProjects();
      if (projects.length <= 1) return base.defaultCwd ?? null;
      return resolveProjectScope({ projects, allowedProjectRefs: projects.map((project) => project.projectRef) }).cwd;
    },
    get profileOverride() { return base.profileOverride ?? null; },
    validate(...args) { return base.validate(...args); },
    async resolveAuthority(input = {}) {
      const cwd = await scopeFor(input);
      return base.resolveAuthority({ ...input, cwd });
    },
    async exec(input = {}) {
      const cwd = await scopeFor(input);
      const current=leaseFor(cwd,input.access??"inherit");
      return current?narrow(current,input.access??"inherit").exec(input):base.exec({ ...input, cwd });
    },
    async withAuthority(input = {}, operation) {
      const cwd = await scopeFor(input);
      const access=input.access??"inherit",current=leaseFor(cwd,access);
      return current?operation(narrow(current,access)):base.withAuthority({ ...input, cwd }, operation);
    },
  };
}

export function createConnectionScopedPublicContext({ base, store, projectAccessProvider }) {
  if (!base || !store || typeof projectAccessProvider !== "function") throw new Error("connection-scoped public context requires base, store, and projectAccessProvider");
  const scope = async (input = {}) => ({ ...input, cwd: await resolveScopedCwd({ cwd: input.cwd ?? null, store, projectAccessProvider }) });
  return {
    get generation() { return base.generation; },
    get running() { return base.running; },
    start(...args) { return base.start(...args); },
    close(...args) { return base.close(...args); },
    async projectContext(input = {}) { return base.projectContext(await scope(input)); },
    async skillList(input = {}) { return base.skillList(await scope(input)); },
    async skillRead(input = {}) { return base.skillRead(await scope(input)); },
    async threadList(input = {}) {
      if (input.omitCwd === true) return base.threadList(input);
      return base.threadList(await scope(input));
    },
    threadMetadata(input) { return base.threadMetadata(input); },
    threadRead(input) { return base.threadRead(input); },
    threadItems(input) { return base.threadItems(input); },
    threadSearchOccurrences(input) { return base.threadSearchOccurrences(input); },
    quotaSnapshot(...args) { return base.quotaSnapshot(...args); },
    injectContinuity(input) { return base.injectContinuity(input); },
    async browserPrerequisites(input = {}) { return base.browserPrerequisites(await scope(input)); },
    async nodeReplCall(input = {}) { return base.nodeReplCall(await scope(input)); },
    async localMcpServers(input = {}) { return base.localMcpServers(await scope(input)); },
    async localMcpCall(input = {}) { return base.localMcpCall(await scope(input)); },
  };
}

export function createConnectionScopedBrowserReader({ base, store, projectAccessProvider }) {
  if (!base || !store || typeof projectAccessProvider !== "function") throw new Error("connection-scoped browser reader requires base, store, and projectAccessProvider");
  const scopedInput = async (input = {}) => ({ ...input, cwd: await resolveScopedCwd({ cwd: input.cwd ?? null, store, projectAccessProvider }) });
  return {
    async status(input = {}) { return base.status(await scopedInput(input)); },
    async listTabs(input = {}) { return base.listTabs(await scopedInput(input)); },
    async readTab(input = {}) { return base.readTab(await scopedInput(input)); },
  };
}

export async function resolveScopedCwd({ cwd = null, store, projectAccessProvider }) {
  if (!store || typeof projectAccessProvider !== "function") throw new Error("scoped cwd resolution requires store and projectAccessProvider");
  const access = await projectAccessProvider();
  if (access?.enforced !== true) return cwd;
  return resolveProjectScope({ projects: store.listProjects(), allowedProjectRefs: access.projectRefs ?? [], cwd }).cwd;
}
