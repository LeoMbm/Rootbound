import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import path from "node:path";
import {performance} from "node:perf_hooks";
import {calibrateLexical,rankDecision,deterministic,evaluateSync,verifyCorpus} from "./evaluate.mjs";
const [kind,corpusPath,depsDir]=process.argv.slice(2);
const c=JSON.parse(await readFile(corpusPath,"utf8"));verifyCorpus(c);
const documents=c.catalog.map(r=>({id:r.id,name:r.name,summary:[r.summary,...r.utterances].join(" "),params:r.params}));
const require=createRequire(path.join(depsDir,"package.json"));
const start=performance.now();let rank,version=null,calibration=null,decide;
if(kind==="deterministic"){decide=deterministic;version="policy-v1";}
else if(kind==="minisearch"){
  const MiniSearch=require("minisearch");
  const index=new MiniSearch({fields:["name","summary","params"],storeFields:["id"],searchOptions:{boost:{name:3,summary:2,params:1},fuzzy:0.15},processTerm:term=>term.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase()});
  index.addAll(documents);
  rank=q=>index.search(q).map(x=>({id:x.id,score:x.score}));
  version="7.2.0";
}else if(kind==="super-mcp-bm25"){
  // Same upstream retrieval engine, tokenization and field weights as
  // mindstone/Super-MCP src/handlers/searchTools.ts at 999f814b6cc7eec261836ec134c354ad85ac28ae.
  // This isolates ranking; it does NOT measure the proxy, catalog, OAuth,
  // tool schemas, progressive loading or actual MCP network latency.
  const createEngine=require("wink-bm25-text-search");
  const engine=createEngine();
  engine.defineConfig({fldWeights:{name:3,summary:2,params:1}});
  engine.definePrepTasks([text=>text.toLowerCase().replace(/_/g," ").split(/\W+/).filter(token=>token.length>1)]);
  documents.forEach(doc=>engine.addDoc({name:doc.name,summary:doc.summary,params:doc.params},doc.id));
  engine.consolidate();
  rank=q=>engine.search(q,documents.length).map(([id,score])=>({id,score}));
  version="3.1.2";
}else throw Error("Unknown engine");
const initializeMs=performance.now()-start;
const calStart=performance.now();
if(rank){calibration=calibrateLexical(c.calibration,rank);decide=q=>rankDecision(rank(q),calibration.minScore,calibration.minMargin);}
const calibrationMs=performance.now()-calStart;
decide("Find the declaration of calculateTotal.");
const cpu=process.cpuUsage(),evalStart=performance.now();
const predictions=evaluateSync(c.test,decide);
const used=process.cpuUsage(cpu);
console.log(JSON.stringify({engine:kind,version,initializeMs,calibrationMs,calibration,evaluationMs:performance.now()-evalStart,evaluationCpuMs:(used.user+used.system)/1000,peakProcessRssBytes:process.resourceUsage().maxRSS*1024,predictions}));
