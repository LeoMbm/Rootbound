// Local operator only: no production MCP tools, credentials or repository mounts.
import {spawnSync} from "node:child_process";
import {mkdtemp,mkdir,readFile,writeFile,stat,realpath,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID,createHash} from "node:crypto";
import {fileURLToPath,pathToFileURL} from "node:url";
import {performance} from "node:perf_hooks";
import {setTimeout as delay} from "node:timers/promises";
import {Client,StreamableHTTPClientTransport} from "@modelcontextprotocol/client";
import {StdioClientTransport} from "@modelcontextprotocol/client/stdio";
const ms=t=>Math.round((performance.now()-t)*1000)/1000;
const round=n=>Math.round(n*1000)/1000;
const check=(ok,message)=>{if(!ok)throw Error(message);};
export function percentile(a,p){check(a.length&&a.every(x=>Number.isFinite(x)&&x>=0),"Invalid samples");return [...a].sort((a,b)=>a-b)[Math.max(0,Math.ceil(a.length*p)-1)];}
export function localEndpoint(value){
  const u=new URL(value);check(u.protocol==="http:"&&["127.0.0.1","[::1]","localhost"].includes(u.hostname)&&u.port&&u.pathname==="/mcp"&&!u.username&&!u.password&&!u.search&&!u.hash,"Expected loopback HTTP /mcp endpoint");return u;
}
export function probeChecks(p){
  const result={readMarker:p?.readMarker===true,unmountedDenied:p?.unmountedDenied===true,mountWriteDenied:p?.mountWriteDenied===true,rootWriteDenied:p?.rootWriteDenied===true,tmpWrite:p?.tmpWrite===true,networkDenied:p?.network?.connected===false&&p?.network?.matched===false&&p?.network?.invalid!==true,dockerSocketAbsent:p?.dockerSocketAbsent===true,hostEnvAbsent:p?.hostEnvAbsent===true};
  return {checks:result,passed:Object.values(result).every(Boolean)};
}
export function containerChecks(c){
  const binds=(c.Mounts??[]).filter(m=>m.Type==="bind");
  const result={readOnlyRoot:c.HostConfig?.ReadonlyRootfs===true,notPrivileged:c.HostConfig?.Privileged===false,noHostNetwork:!!c.HostConfig?.NetworkMode&&c.HostConfig.NetworkMode!=="host",onlyReadOnlyFixtureBind:binds.length===1&&binds[0].Destination==="/fixture"&&binds[0].RW===false,noSocketMount:!(c.Mounts??[]).some(m=>String(m.Destination).includes("docker.sock"))};
  return {checks:result,passed:Object.values(result).every(Boolean),networkMode:c.HostConfig?.NetworkMode};
}
function decode(r){check(r?.isError!==true&&r?.content?.length===1&&r.content[0].type==="text","Invalid MCP fixture result");return JSON.parse(r.content[0].text);}
export async function measure(client,mode,{count=100,probes=false,filtered=false}={}){
  const options={timeout:10000};
  const t=performance.now(),listed=await client.listTools({},options),discoveryMs=ms(t),names=listed.tools.map(x=>x.name);
  check(names.includes("echo"),"Missing fixture tool");
  const echo=async seq=>{const start=performance.now(),r=await client.callTool({name:"echo",arguments:{seq}},options),v=decode(r);check(v.seq===seq&&v.readMarker===true,"Wrong synthetic result");return {ms:ms(start),bytes:Buffer.byteLength(JSON.stringify(r))};};
  const firstCallMs=(await echo(-1)).ms;
  for(let i=0;i<5;i++)await echo(-10-i);
  const samplesMs=[];let outputBytes=0;
  for(let i=0;i<count;i++){const r=await echo(i);samplesMs.push(r.ms);outputBytes+=r.bytes;}
  const isolation=probes?probeChecks(decode(await client.callTool({name:"probe",arguments:{}},options))):null;
  let filter;
  if(filtered){
    let rejected=false;const denial=/not found|unknown|not allowed|not available|not permitted|disabled|filter|denied|blocked|forbidden|not enabled|not accessible|not in/i;
    try{const r=await client.callTool({name:"hidden",arguments:{}},options);rejected=r.isError===true&&denial.test(JSON.stringify(r.content));}
    catch(e){rejected=[-32601,-32602].includes(e.code)||denial.test(String(e.message));}
    await echo(-100);
    filter={hiddenNotListed:!names.includes("hidden"),explicitDenial:rejected,serverResponsive:true};
    filter.passed=filter.hiddenNotListed&&filter.explicitDenial;
  }else{
    filter={listed:names.includes("hidden"),callable:decode(await client.callTool({name:"hidden",arguments:{}},options)).hidden===true};
    filter.passed=filter.listed&&filter.callable;
  }
  return {mode,count,discoveryMs,firstCallMs,latencyMs:{p50:percentile(samplesMs,.5),p95:percentile(samplesMs,.95),max:Math.max(...samplesMs),mean:round(samplesMs.reduce((a,b)=>a+b,0)/count)},samplesMs,outputBytes,isolation,filter,passed:(isolation?.passed??true)&&filter.passed};
}
export async function withClient(transport,mode,opts={},extra=async()=>({})){
  const client=new Client({name:"rootbound-toolhive-benchmark",version:"1"});
  const start=performance.now();
  try{await client.connect(transport,{timeout:60000});const initializeMs=ms(start);const before=await extra("before");const result=await measure(client,mode,opts);return {...result,initializeMs,...before,...await extra("after")};}
  finally{await client.close();}
}
export async function benchmark({nativeOnly=false,setup=false,cache=process.env.ROOTBOUND_BENCH_CACHE??path.join(os.homedir(),".cache","rootbound-toolhive-bench")}={}){
  await mkdir(cache,{recursive:true,mode:0o700});cache=await realpath(cache);
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),"rb-toolhive-")));
  const id=randomUUID().replace(/-/g,"").slice(0,16),prefix="rb-thv-"+id,label="rootbound.bench.run="+id;
  const home=path.join(root,"home"),mount=path.join(root,"mount"),build=path.join(root,"build"),outside=path.join(root,"outside.txt");
  for(const d of [home,mount,build])await mkdir(d,{mode:0o755});
  const marker=randomUUID(),outsideMarker=randomUUID(),networkMarker=randomUUID();
  await writeFile(path.join(mount,"marker.txt"),marker);await writeFile(outside,outsideMarker);
  const fixture=fileURLToPath(new URL("../benchmarks/toolhive/fixture.mjs",import.meta.url)),source=await readFile(fixture,"utf8");
  await writeFile(path.join(build,"fixture.mjs"),source);
  await writeFile(path.join(build,"Dockerfile"),'FROM node:24-alpine\nCOPY fixture.mjs /app/fixture.mjs\nUSER node\nENTRYPOINT ["node","/app/fixture.mjs"]\n');
  const env={PATH:process.env.PATH??"/usr/bin:/bin",HOME:os.homedir(),TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",DO_NOT_TRACK:"1",RB_HOST_ONLY_CANARY:"synthetic-"+id};
  let host,thvEnv,groupMade=false,attempted=false,built=false;
  const image="rootbound-toolhive-bench:"+id,group=prefix+"-group",name=prefix+"-mcp",sentinel=prefix+"-sentinel",direct=prefix+"-direct",control=prefix+"-control";
  const results=[],diagnostics=[],cleanup=[];
  const report={schema:1,scope:"Synthetic same-server test. No production project or Serena. Point-in-time resource samples are not complete VM overhead; negative controls are not a full sandbox audit.",id,host:{platform:process.platform,arch:process.arch,node:process.version,memoryBytes:os.totalmem()},configuration:{nativeOnly,setup,calls:100,warmup:5},fixtureSha256:createHash("sha256").update(source).digest("hex"),results,diagnostics,cleanup};
  function run(bin,args,{timeout=30000,env:vars=env,optional=false}={}){
    const t=performance.now(),r=spawnSync(bin,args,{cwd:root,env:vars,encoding:"utf8",timeout,maxBuffer:4*1024*1024});
    const v={ok:!r.error&&r.status===0,ms:ms(t),stdout:r.stdout??"",stderr:r.stderr??""};
    if(!v.ok&&!optional)throw Error(bin+" "+args.slice(0,3).join(" ")+" failed: "+(r.error?.code??r.status)+" "+v.stderr.trim().slice(-800));
    return v;
  }
  const docker=(args,opts={})=>run("docker",["--host",host,...args],opts);
  const thv=(args,opts={})=>run("thv",args,{env:thvEnv,...opts});
  const owned=c=>c?.Config?.Labels?.["rootbound.bench.run"]===id;
  function inspect(cid){const c=JSON.parse(docker(["inspect",cid]).stdout)[0];check(owned(c),"Benchmark ownership label missing");return c;}
  function resources(cid){
    const r=docker(["stats","--no-stream","--format","{{json .}}",cid],{timeout:15000,optional:true});
    try{if(r.ok){const j=JSON.parse(r.stdout.trim());return {memory:j.MemUsage,cpu:j.CPUPerc,pids:j.PIDs,scope:"Fixture container only, one sample; excludes VM and proxy sidecars."};}}catch{}
    return {status:"unavailable"};
  }
  function hostResources(){
    const r=run("ps",["-axo","rss=,comm="],{optional:true});if(!r.ok)return null;
    const totals={dockerDesktop:{processes:0,rssMiB:0},toolhive:{processes:0,rssMiB:0}};
    for(const l of r.stdout.split("\n")){const m=/^\s*(\d+)\s+(.+)$/.exec(l);if(!m)continue;const n=path.basename(m[2].trim()).toLowerCase();const k=n==="thv"||n==="toolhive"?"toolhive":/^(docker|com\.docker\..+|vpnkit|qemu-system-.+)$/.test(n)?"dockerDesktop":null;if(k){totals[k].processes++;totals[k].rssMiB+=Number(m[1])/1024;}}
    for(const x of Object.values(totals))x.rssMiB=round(x.rssMiB);
    return {totals,scope:"Approximate sum of matching host process RSS; may include unrelated processes and double-count shared pages."};
  }
  function removeOwned(cid){
    const r=docker(["inspect",cid],{optional:true});
    if(!r.ok)return;
    const c=JSON.parse(r.stdout)[0];if(!owned(c)){cleanup.push({resource:cid,status:"refused_unowned"});return;}
    cleanup.push({resource:cid,status:docker(["rm","-f",cid],{optional:true}).ok?"removed":"failed"});
  }
  try{
    console.error("Native MCP: 100 calls");
    results.push(await withClient(new StdioClientTransport({command:process.execPath,args:[fixture],cwd:mount,env:{PATH:env.PATH,RB_FIXTURE_ROOT:mount,RB_FIXTURE_MARKER:marker,RB_CONTAINER_PROBE:"0"},stderr:"pipe"}),"native"));
    if(!nativeOnly){
      host=JSON.parse(run("docker",["context","inspect","--format","{{json .Endpoints.docker.Host}}"]).stdout.trim());
      check(typeof host==="string"&&host.startsWith("unix:///")&&!host.includes("\n"),"Only local Unix Docker endpoints are allowed");
      const deadline=Date.now()+(setup?120000:1000);let ready;
      do{ready=docker(["version","--format","{{json .Server}}"],{timeout:5000,optional:true});if(ready.ok||Date.now()>=deadline)break;await delay(2000);}while(true);
      check(ready.ok&&(await stat(host.slice(7))).isSocket(),"Docker daemon unavailable; start Docker Desktop");
      const version=JSON.parse(ready.stdout);report.docker={version:version.Version,os:version.Os,arch:version.Arch};report.hostBefore=hostResources();
      thvEnv={...env,HOME:home,XDG_CONFIG_HOME:path.join(home,"config"),XDG_DATA_HOME:path.join(home,"data"),XDG_STATE_HOME:path.join(home,"state"),XDG_CACHE_HOME:path.join(home,"cache"),TOOLHIVE_DOCKER_SOCKET:host.slice(7),DOCKER_HOST:host};
      report.toolhiveVersion=thv(["version"]).stdout.trim().slice(0,500);
      thv(["config","usage-metrics","disable"]);thv(["runtime","check","--timeout","15"]);
      let base=docker(["image","inspect","node:24-alpine"],{optional:true});
      if(!base.ok){check(setup,"Base image missing; use --setup");report.pullMs=docker(["pull","node:24-alpine"],{timeout:300000}).ms;base=docker(["image","inspect","node:24-alpine"]);}
      const baseInfo=JSON.parse(base.stdout)[0];report.baseImage={id:baseInfo.Id,digests:baseInfo.RepoDigests};
      built=true;report.buildMs=docker(["build","--network","none","--label",label,"-t",image,build],{timeout:180000}).ms;
      const imageID=JSON.parse(docker(["image","inspect",image]).stdout)[0].Id;
      docker(["run","-d","--name",sentinel,"--label",label,"--network","bridge","--env","RB_NETWORK_CANARY="+networkMarker,image,"--sentinel"]);
      const networkHost=inspect(sentinel).NetworkSettings?.Networks?.bridge?.IPAddress;
      check(/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)\d/.test(networkHost??""),"No private sentinel IP");
      const probeEnv={RB_FIXTURE_ROOT:"/fixture",RB_FIXTURE_MARKER:marker,RB_CONTAINER_PROBE:"1",RB_OUTSIDE_PATH:outside,RB_NETWORK_HOST:networkHost,RB_NETWORK_CANARY:networkMarker};
      const ea=Object.entries(probeEnv).flatMap(([k,v])=>["--env",k+"="+v]);
      let positive;
      for(let i=0;i<3;i++){const r=docker(["run","--rm","--name",control,"--label",label,"--network","bridge",...ea,image,"--network-control"],{optional:true,timeout:15000});if(r.ok)try{positive=JSON.parse(r.stdout);}catch{}if(positive?.connected&&positive?.matched)break;await delay(300);}
      check(positive?.connected&&positive?.matched,"Network positive control failed; denial is inconclusive");report.networkPositiveControl=true;
      console.error("Docker MCP: 100 calls");
      const directTransport=new StdioClientTransport({command:"docker",args:["--host",host,"run","--rm","-i","--name",direct,"--label",label,"--network","none","--read-only","--tmpfs","/tmp:rw,noexec,nosuid,size=64m,mode=1777","--cap-drop","ALL","--security-opt","no-new-privileges","--mount","type=bind,src="+mount+",dst=/fixture,readonly",...ea,image],cwd:root,env,stderr:"pipe"});
      let dc;
      results.push(await withClient(directTransport,"docker",{probes:true},async phase=>{
        if(phase==="before"){dc=inspect(direct);const configuration=containerChecks(dc);check(configuration.passed,"Docker fixture configuration failed");return {configuration};}
        return {containerStats:resources(dc.Id),hostDuring:hostResources()};
      }));
      removeOwned(direct);
      thv(["group","create",group]);groupMade=true;
      const profile=path.join(root,"profile.json");
      await writeFile(profile,JSON.stringify({name:"rb-fixture",read:[],write:[],network:{outbound:{allow_host:[],allow_port:[],insecure_allow_all:false}},privileged:false}));
      const launchStart=performance.now();attempted=true;
      console.error("ToolHive: starting synthetic workload");
      report.launchMs=thv(["run","--name",name,"--group",group,"--host","127.0.0.1","--transport","stdio","--proxy-mode","streamable-http","--permission-profile",profile,"--isolate-network=true","--allow-docker-gateway=false","--read-only-rootfs=true","--ignore-globally=false","--tools","echo,probe","--label",label,"--volume",mount+":/fixture:ro",...ea,image],{timeout:180000}).ms;
      let url;const until=Date.now()+30000;
      do{const r=thv(["list","--group",group,"--format","mcpservers"],{optional:true,timeout:5000});if(r.ok)try{const entry=JSON.parse(r.stdout).mcpServers?.[name];if(entry?.url)url=localEndpoint(entry.url);}catch{}if(url)break;await delay(400);}while(Date.now()<until);
      check(url,"Exact loopback MCP endpoint unavailable");
      const ids=docker(["ps","-q","--filter","label="+label]).stdout.trim().split(/\s+/).filter(Boolean);
      const candidates=ids.map(inspect).filter(c=>c.Image===imageID&&![sentinel,direct,control].includes(c.Name?.replace(/^\//,"")));
      check(candidates.length===1,"Cannot uniquely identify ToolHive fixture workload");
      const tc=candidates[0],configuration=containerChecks(tc);check(configuration.passed,"ToolHive container configuration failed");
      console.error("ToolHive MCP: 100 calls");
      const result=await withClient(new StreamableHTTPClientTransport(url),"toolhive",{probes:true,filtered:true},async phase=>phase==="before"?{launchToConnectedMs:ms(launchStart),configuration}:{containerStats:resources(tc.Id),hostDuring:hostResources()});
      results.push(result);
      report.fixtureUnchanged=(await readFile(path.join(mount,"marker.txt"),"utf8"))===marker&&(await readFile(outside,"utf8"))===outsideMarker;
      check(report.fixtureUnchanged,"Fixture changed");
    }
  }catch(e){diagnostics.push(String(e.message).slice(0,1200));}
  finally{
    if(attempted){thv(["stop",name],{optional:true,timeout:45000});cleanup.push({resource:name,status:thv(["rm",name],{optional:true,timeout:45000}).ok?"removed":"unconfirmed"});}
    if(groupMade)cleanup.push({resource:group,status:thv(["group","rm",group],{optional:true}).ok?"removed":"unconfirmed"});
    if(built){
      // Never delete an unrelated workload or prune global state.
      try{const r=docker(["ps","-aq","--filter","label="+label],{optional:true});if(!r.ok)cleanup.push({resource:"containers",status:"unconfirmed"});else for(const cid of r.stdout.trim().split(/\s+/).filter(Boolean))removeOwned(cid);
        const im=docker(["image","inspect",image],{optional:true});if(im.ok&&owned(JSON.parse(im.stdout)[0]))cleanup.push({resource:image,status:docker(["image","rm",image],{optional:true}).ok?"removed":"unconfirmed"});
      }catch{cleanup.push({resource:"image/containers",status:"unconfirmed"});}
    }
    if(cleanup.some(c=>c.status!=="removed")){report.retainedScratch=root;diagnostics.push("Cleanup not confirmed; temporary configuration retained for reconciliation.");}
    else await rm(root,{recursive:true,force:true});
  }
  report.status=!diagnostics.length&&results.length===(nativeOnly?1:3)&&results.every(r=>r.passed)?"ok":"partial";
  const reportPath=path.join(cache,"toolhive-report.json");
  await writeFile(reportPath,JSON.stringify(report,null,2)+"\n",{mode:0o600});
  return {status:report.status,report:reportPath,results:results.map(({samplesMs,...r})=>r),docker:report.docker,toolhiveVersion:report.toolhiveVersion,networkPositiveControl:report.networkPositiveControl,fixtureUnchanged:report.fixtureUnchanged,diagnostics,cleanup,retainedScratch:report.retainedScratch};
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2);
  if(args.includes("--help"))console.log("npm run bench:toolhive -- [--setup | --native-only]\n--setup permits base-image pull; ToolHive may fetch infrastructure images. No real repository mounted.");
  else if(args.some(a=>!["--setup","--native-only"].includes(a))||args.includes("--setup")&&args.includes("--native-only")){console.error("Invalid options");process.exitCode=1;}
  else try{const r=await benchmark({setup:args.includes("--setup"),nativeOnly:args.includes("--native-only")});console.log(JSON.stringify(r,null,2));if(r.status!=="ok")process.exitCode=1;}catch(e){console.error(String(e.message));process.exitCode=1;}
}
