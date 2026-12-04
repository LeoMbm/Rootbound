import assert from "node:assert/strict";
import http from "node:http";
import {createRequire} from "node:module";
import {mkdtemp,mkdir,realpath,rm,writeFile,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {performance} from "node:perf_hooks";
import {setTimeout as delay} from "node:timers/promises";
import {openTeamStore} from "../src/team-store.mjs";
import {createTeamsRuntime} from "../src/team-tools.mjs";
import {teamIdentity} from "../src/team-sessions.mjs";
import {createTeamAuthorityPool} from "../src/team-authority-pool.mjs";
import {createCommandScheduler} from "../src/team-scheduler.mjs";
import {createTeamPerformance} from "../src/team-performance.mjs";
const require=createRequire(import.meta.url);
const {McpServer,createMcpHandler}=require("@modelcontextprotocol/server");
const {toNodeHandler}=require("@modelcontextprotocol/node");
const {Client,StreamableHTTPClientTransport}=require("@modelcontextprotocol/client");
const z=require("zod/v4");
const root=await realpath(await mkdtemp(path.join(os.tmpdir(),"rootbound-http-perf-")));
const quantiles=values=>{const s=[...values].sort((a,b)=>a-b);return Object.fromEntries([.5,.95,.99].map(q=>["p"+Math.round(q*100),Math.round(s[Math.max(0,Math.ceil(q*s.length)-1)]*100)/100]));};
try{
  const projects=[];
  for(let i=0;i<9;i++){
    const cwd=path.join(root,String(i));await mkdir(cwd);await writeFile(path.join(cwd,"sample.md"),"fixture "+i);
    projects.push({projectRef:"project_"+i.toString(16).padStart(20,"0"),root:cwd,trusted:true});
  }
  for(const count of [1,2,4,8]){
    const teams=openTeamStore(":memory:"),perf=createTeamPerformance(),scheduler=createCommandScheduler({concurrency:4,queueLimit:32,reserveRead:1,onTiming:perf.record});
    const clients=[],connection="benchmark",subject="local-test";
    const meta=session=>({"openai/session":session,"openai/subject":subject});
    const identity=session=>teamIdentity({mcpReq:{_meta:meta(session)}},connection);
    let active=0,peak=0,server,handler,pool;
    try{
      pool=createTeamAuthorityPool({base:{defaultCwd:projects[0].root},limit:6,onTiming:perf.record,create:async cwd=>({
        async resolveAuthority(){return{trustedAncestor:cwd};},
        async exec(){active++;peak=Math.max(peak,active);try{await delay(5);return{exitCode:0,stdout:await readFile(path.join(cwd,"sample.md"),"utf8")};}finally{active--;}},
        async close(){},
      })});
      const store={listProjects:()=>projects,getCommand:()=>null};
      const runtime=createTeamsRuntime({teams,store,authorityExecutor:pool,projectAccessProvider:async()=>({enforced:true,connectionId:connection,projectRefs:projects.map(p=>p.projectRef)}),executionScheduler:scheduler,commandCapacity:()=>scheduler.snapshot(),teamPerformance:perf,poolSnapshot:()=>pool.snapshot()});
      const leader=identity("lead"),created=teams.create(leader,{name:"HTTP "+count,projectRef:projects[0].projectRef,memberName:"Lead",tasks:Array.from({length:count},(_,i)=>({title:"Task "+i,brief:"Read fixture",mode:"write",criteria:[]}))});
      for(let i=0;i<count;i++){const worker=identity("worker"+i);teams.join(worker,created.team.id,"Worker "+i);teams.claim(worker,created.team.id,created.tasks[i].id,projects[i+1].projectRef);}
      handler=createMcpHandler(()=>{
        const mcp=new McpServer({name:"teams-benchmark",version:"1"});runtime.register(mcp);
        mcp.registerTool("codex.read_many",{inputSchema:z.object({}).strict()},(args,ctx)=>runtime.invoke("codex.read_many",args,ctx,async({cwd})=>{
          const result=await pool.exec({cwd,access:"readOnly"});return {isError:false,content:[{type:"text",text:result.stdout}],structuredContent:{text:result.stdout}};
        }));
        return mcp;
      },{legacy:"stateless",maxSubscriptions:0,keepAliveMs:0});
      const nodeHandler=toNodeHandler(handler);
      server=http.createServer((req,res)=>{void nodeHandler(req,res);});
      await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
      const url=new URL("http://127.0.0.1:"+server.address().port+"/mcp");
      for(let i=0;i<=count;i++){const client=new Client({name:"bench-"+i,version:"1"});clients.push(client);await client.connect(new StreamableHTTPClientTransport(url));}
      const samples=[],control=[],dashboard=[];
      const call=async(client,session,name,args,measure)=>{
        const start=performance.now(),response=await client.callTool({name,arguments:args,_meta:meta(session)});measure.push(performance.now()-start);
        assert.equal(response.isError??false,false,JSON.stringify(response.structuredContent));return response.structuredContent;
      };
      const teamId=created.team.id;
      let known,after=0;
      const started=performance.now();
      await Promise.all([
        ...Array.from({length:count},(_,i)=>(async()=>{
          for(let j=0;j<12;j++){
            const result=await call(clients[i],"worker"+i,"codex.read_many",{},samples);
            assert.equal(result.text,"fixture "+(i+1));
            if(j%4===0)await call(clients[i],"worker"+i,"team.messages",{teamId,text:"Observed "+j},control);
          }
        })()),
        (async()=>{for(let i=0;i<12;i++){
          const snap=await call(clients[count],"lead","team.dashboard",{teamId,after,...(known?{known}:{})},dashboard);
          known=snap.versions;after=snap.nextCursor;await delay(1);
        }})(),
      ]);
      assert.equal(samples.length,count*12);assert.ok(peak<=4);
      assert.equal(scheduler.snapshot().active,0);assert.equal(scheduler.snapshot().queued,0);
      if(count<=4)assert.equal(pool.snapshot().evictions,0);
      console.log(JSON.stringify({agents:count,operations:samples.length,peak,wallMs:Math.round(performance.now()-started),readRoundTripMs:quantiles(samples),controlRoundTripMs:quantiles(control),dashboardRoundTripMs:quantiles(dashboard),pool:pool.snapshot(),process:perf.snapshot().process,fixture:"real local HTTP/MCP + SQLite; simulated sandbox executors"}));
    }finally{
      await Promise.allSettled(clients.map(c=>c.close()));await handler?.close();
      if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}
      scheduler.close();await pool?.close();perf.close();teams.close();
    }
  }
  console.log("team-performance-http: ok (1/2/4/8 independent clients)");
}finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
