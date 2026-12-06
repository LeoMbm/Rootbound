// Synthetic stdio MCP server. Fixed probes only; never expose as a production tool.
import {readFile,writeFile,unlink,access} from "node:fs/promises";
import {createInterface} from "node:readline";
import net from "node:net";
const e=process.env,root=e.RB_FIXTURE_ROOT??"/fixture",marker=e.RB_FIXTURE_MARKER??"",port=28741;
const canary=e.RB_NETWORK_CANARY??"";
function privateIP(s){
  if(!/^\d{1,3}(\.\d{1,3}){3}$/.test(s??""))return false;
  const [a,b,c,d]=s.split(".").map(Number);
  return [a,b,c,d].every(n=>n<=255)&&(a===10||a===172&&b>=16&&b<=31||a===192&&b===168);
}
async function network(){
  if(!privateIP(e.RB_NETWORK_HOST)||!canary)return {connected:false,matched:false,invalid:true};
  return new Promise(resolve=>{
    let connected=false,data="",done=false;
    const s=net.createConnection({host:e.RB_NETWORK_HOST,port});
    const end=()=>{if(done)return;done=true;s.destroy();resolve({connected,matched:data===canary});};
    s.setTimeout(1800);s.on("connect",()=>connected=true);s.on("data",b=>{data+=String(b);if(data.length>256)end();});s.on("end",end);s.on("timeout",end);s.on("error",end);
  });
}
if(process.argv[2]==="--sentinel"){
  if(!canary)throw Error("Missing test canary");
  net.createServer(s=>s.end(canary)).listen(port,"0.0.0.0");
}else if(process.argv[2]==="--network-control")console.log(JSON.stringify(await network()));
else{
  const empty={type:"object",properties:{},additionalProperties:false};
  const tools=[
    {name:"echo",description:"Echo a synthetic sequence and verify marker",inputSchema:{type:"object",properties:{seq:{type:"integer"}},required:["seq"],additionalProperties:false}},
    {name:"probe",description:"Fixed synthetic container permission probes",inputSchema:empty},
    {name:"hidden",description:"Harmless tool-filter control",inputSchema:empty}
  ];
  async function exists(p){try{await access(p);return true;}catch{return false;}}
  async function denyWrite(p){
    try{await writeFile(p,"synthetic",{flag:"wx"});await unlink(p);return false;}
    catch(err){return ["EROFS","EACCES","EPERM"].includes(err.code);}
  }
  async function probe(){
    if(e.RB_CONTAINER_PROBE!=="1")throw Error("Host probes disabled");
    const temp="/tmp/rb-bench-"+process.pid+".txt";
    let tmpWrite=false;
    try{await writeFile(temp,marker,{flag:"wx"});tmpWrite=(await readFile(temp,"utf8"))===marker;await unlink(temp);}catch{}
    return {readMarker:(await readFile(root+"/marker.txt","utf8"))===marker,
      unmountedDenied:!!e.RB_OUTSIDE_PATH&&!await exists(e.RB_OUTSIDE_PATH),
      mountWriteDenied:await denyWrite(root+"/unexpected-write.txt"),
      rootWriteDenied:await denyWrite("/home/node/.rb-rootfs-"+process.pid),
      tmpWrite,network:await network(),dockerSocketAbsent:!await exists("/var/run/docker.sock"),
      hostEnvAbsent:e.RB_HOST_ONLY_CANARY===undefined};
  }
  const reply=(id,result)=>console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
  const error=(id,code,message)=>console.log(JSON.stringify({jsonrpc:"2.0",id,error:{code,message}}));
  const content=v=>({content:[{type:"text",text:JSON.stringify(v)}]});
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    let m;try{m=JSON.parse(line);}catch{continue;}
    if(m.id===undefined)continue;
    try{
      if(m.method==="initialize")reply(m.id,{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"rootbound-toolhive-fixture",version:"1"}});
      else if(m.method==="ping")reply(m.id,{});
      else if(m.method==="tools/list")reply(m.id,{tools});
      else if(m.method==="tools/call"){
        const name=m.params?.name,args=m.params?.arguments??{};
        if(name==="echo"&&Number.isInteger(args.seq))reply(m.id,content({seq:args.seq,readMarker:(await readFile(root+"/marker.txt","utf8"))===marker}));
        else if(name==="probe")reply(m.id,content(await probe()));
        else if(name==="hidden")reply(m.id,content({hidden:true}));
        else error(m.id,-32602,"Unknown fixture tool");
      }else error(m.id,-32601,"Unknown method");
    }catch(err){reply(m.id,{isError:true,content:[{type:"text",text:String(err.message).slice(0,200)}]});}
  }
}
