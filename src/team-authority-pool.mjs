import { realpath } from "node:fs/promises";
// Each root gets its own already-version-validated model-free executor.
// A bounded pool avoids serializing different worktree roots on one App Server.
export function createTeamAuthorityPool({base,create,limit=4}) {
  if(!base||typeof create!=="function"||!Number.isInteger(limit)||limit<1||limit>4)throw new Error("Invalid authority pool");
  const entries=new Map();
  let tail=Promise.resolve(),closed=false;
  const waiters=new Set();
  async function locked(operation){
    const previous=tail;let unlock;
    tail=new Promise(resolve=>{unlock=resolve;});
    await previous;
    try{return await operation();}finally{unlock();}
  }
  function notify(){for(const wake of waiters)wake();waiters.clear();}
  async function acquire(cwd){
    const root=await realpath(cwd??base.defaultCwd);
    for(;;){
      const result=await locked(async()=>{
        if(closed)throw new Error("Authority pool is closed");
        let entry=entries.get(root);
        if(!entry){
          if(entries.size>=limit){
            const idle=[...entries].find(([,e])=>e.active===0);
            if(!idle)return {wait:new Promise(resolve=>waiters.add(resolve))};
            entries.delete(idle[0]); await idle[1].executor.close();
          }
          const executor=await create(root);
          entry={executor,active:0};entries.set(root,entry);
        }
        entry.active++;
        // Refresh insertion order for idle eviction.
        entries.delete(root);entries.set(root,entry);
        return {entry};
      });
      if(result.wait){await result.wait;continue;}
      return result.entry;
    }
  }
  async function invoke(method,input={},callback){
    const entry=await acquire(input.cwd);
    try{return await entry.executor[method](input,...(callback?[callback]:[]));}
    finally{await locked(()=>{entry.active--;notify();});}
  }
  return {
    get codexVersion(){return base.codexVersion;},
    get defaultCwd(){return base.defaultCwd;},
    get profileOverride(){return base.profileOverride;},
    validate(...args){return base.validate(...args);},
    resolveAuthority(input){return invoke("resolveAuthority",input);},
    exec(input){return invoke("exec",input);},
    withAuthority(input,callback){return invoke("withAuthority",input,callback);},
    async close(){
      await locked(async()=>{
        if(closed)return;
        closed=true;notify();
        await Promise.allSettled([...entries.values()].map(e=>e.executor.close()));
        entries.clear();
      });
    },
  };
}
