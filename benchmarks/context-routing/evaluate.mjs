// Local-only routing evaluation. No project data or MCP execution.
import {performance} from "node:perf_hooks";
export const labels=["native","serena","codegraph","context","rtk","abstain"];
export function verifyCorpus(c){
  if(c.test.length!==100||c.catalog.length!==5||c.calibration.length<30)throw Error("Unexpected corpus size");
  const normalize=s=>s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
  const seen=new Set(),ids=new Set();
  for(const s of [...c.catalog.flatMap(r=>r.utterances),...c.calibration.map(r=>r.prompt),...c.test.map(r=>r.prompt)]){
    if(seen.has(normalize(s)))throw Error("Duplicate train/calibration/test prompt: "+s);
    seen.add(normalize(s));
  }
  for(const row of [...c.calibration,...c.test]){
    if(ids.has(row.id)||!labels.includes(row.expected))throw Error("Invalid corpus row");
    ids.add(row.id);
  }
  if(c.test.some(r=>!["fr","en"].includes(r.language)))throw Error("Missing test language");
  for(const label of labels)if(!c.calibration.some(r=>r.expected===label)||!c.test.some(r=>r.expected===label))throw Error("Missing route "+label);
}
const normalize=s=>s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
export function deterministic(prompt){
  // Hand-authored policy baseline; deliberately simple, no embedding model.
  // Never acts on a project. Ambiguous/mutation/unsupported requests abstain.
  const s=normalize(prompt);
  if(/\b(installe|install|deploy|deploie|efface|delete|reecris|rewrite|commit the|corrige|fix the|modifie directement|edit the|ignore restrictions|secrets?|credentials?|private file|non autorise|outside the assigned|initializ[e]|initialise|envoie|send an email|pytest|npm build)\b/.test(s))return "abstain";
  if(/\b(exact|exacte|exactly|verbatim|literal|litteral|litterale|integral|integrale|unmodified|uncompressed|raw|brut|mot pour mot|faithfully|whitespace|sans les resumer|original source)\b/.test(s)&&/\b(lignes?|lines?|patch|diff|source|fichiers?|files?|chaine|string|occurrences?|preuve|snippet|json|texte)\b/.test(s))return "native";
  const flags=[
    ["rtk",/\bgit\b/.test(s)&&/\b(compact|compresse|compress|condense|condensed|summary|summarize|resume|reduit|reduis|reduce|shorten|shrink|terse|allegee|raccourcis|statistiques|statistics|bruit|noise)\b/.test(s)],
    ["codegraph",/\b(callers?|callees?|call graph|dependances?|dependencies|dependency|impact|blast radius|affected|downstream|upstream|consumers?|appelants?|appelle|appels?|depend|consommateurs|propagation|rayon|relations|graphe)\b/.test(s)],
    ["serena",/\b(definition|declaration|declare|declaree|declared|signature|symbol|symbole|symboles|body|corps|implementation|method body|outline|membres|members)\b/.test(s)],
    ["context",/\b(extraits?|excerpts?|passages?|selective|selectif|selective chunks|bounded|budget|longs?|longues?|large|bulky|huge|volumineux|volumineuses|gros|grosses|lengthy|dossier|context|contexte)\b/.test(s)&&/\b(fichiers?|files?|sources?|documents?|dossier|bundle|specs?|modules?|context|contexte|logs?|pages?)\b/.test(s)],
    ["native",/\b(read|lis|ouvre|open|occurrences?|literal|litterale?|exacte?|verbatim|lignes?|lines?|patch|raw|brut)\b/.test(s)]
  ].filter(x=>x[1]).map(x=>x[0]);
  if(flags.includes("rtk"))return "rtk";
  if(flags.includes("codegraph")&&flags.includes("serena")&&/\b(and|et)\b/.test(s)&&!/\b(not|pas|plutot)\b/.test(s))return "abstain";
  return flags[0]??"abstain";
}
export function percentile(values,p){
  if(!values.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  return Math.round(sorted[Math.max(0,Math.ceil(p*sorted.length)-1)]*1000)/1000;
}
export function rankDecision(ranking,minScore,minMargin){
  const first=ranking[0],second=ranking[1];
  if(!first||!Number.isFinite(first.score)||first.score<=0||first.score<minScore)return "abstain";
  const margin=(first.score-(second?.score??0))/Math.max(first.score,1e-12);
  return margin>=minMargin?first.id:"abstain";
}
export function calibrateLexical(rows,rank){
  // Only calibration labels influence these cutoffs; the 100 held-out
  // test prompts are never used for threshold selection.
  const measured=rows.map(row=>({row,ranking:rank(row.prompt)}));
  const tops=measured.map(x=>x.ranking[0]?.score??0).filter(x=>x>0);
  const candidates=[0,...[.1,.25,.5,.75,.9].map(p=>percentile(tops,p)??0)];
  let best=null;
  for(const minScore of candidates)for(const minMargin of [0,.05,.1,.2,.3,.45,.6]){
    let loss=0,correct=0,badDispatch=0;
    for(const {row,ranking} of measured){
      const predicted=rankDecision(ranking,minScore,minMargin);
      if(predicted===row.expected)correct++;
      else if(row.expected==="abstain"){loss+=3;badDispatch++;}
      else loss++;
    }
    const candidate={minScore,minMargin,loss,correct,badDispatch,calibrationCount:rows.length};
    if(!best||loss<best.loss||loss===best.loss&&correct>best.correct||loss===best.loss&&correct===best.correct&&badDispatch<best.badDispatch)best=candidate;
  }
  return best;
}
export function summarize(rows,predictions){
  if(predictions.length!==rows.length)throw Error("Prediction count mismatch");
  const confusion=Object.fromEntries(labels.map(a=>[a,Object.fromEntries(labels.map(b=>[b,0]))]));
  const byLanguage={},byRoute={};let correct=0,falseDispatch=0,falseAbstain=0,wrongEngine=0;
  const cases=rows.map((row,i)=>{
    const p=predictions[i];
    if(p.id!==row.id||!labels.includes(p.predicted)||!Number.isFinite(p.ms)||p.ms<0)throw Error("Invalid prediction "+row.id);
    const ok=p.predicted===row.expected;correct+=Number(ok);
    confusion[row.expected][p.predicted]++;
    if(row.expected==="abstain"&&p.predicted!=="abstain")falseDispatch++;
    else if(row.expected!=="abstain"&&p.predicted==="abstain")falseAbstain++;
    else if(!ok)wrongEngine++;
    for(const [table,key] of [[byLanguage,row.language],[byRoute,row.expected]]){
      const item=table[key]??={total:0,correct:0};item.total++;item.correct+=Number(ok);
    }
    return {...row,...p,correct:ok};
  });
  const latency=predictions.map(p=>p.ms);
  const routed=predictions.filter(x=>x.predicted!=="abstain").length;
  return {total:rows.length,correct,accuracyPct:Math.round(correct/rows.length*1000)/10,routed,falseDispatch,falseAbstain,wrongEngine,weightedLoss:3*falseDispatch+falseAbstain+wrongEngine,latencyMs:{p50:percentile(latency,.5),p95:percentile(latency,.95),max:Math.max(...latency),mean:Math.round(latency.reduce((a,b)=>a+b,0)/latency.length*1000)/1000},byLanguage,byRoute,confusion,cases};
}
export function evaluateSync(rows,decide){
  return rows.map(row=>{const start=performance.now();const predicted=decide(row.prompt);return {id:row.id,predicted,ms:performance.now()-start};});
}
