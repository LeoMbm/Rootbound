// Explicit templates create task briefs and dependencies, never model turns.
const templates = Object.freeze({
  research: [
    { title:"Evidence research",mode:"readonly",deps:[],criteria:["Collect primary evidence and cite sources","Separate verified facts from uncertainty"] },
    { title:"Independent critique",mode:"readonly",deps:[],criteria:["Identify competing explanations","Document gaps and risks"] },
    { title:"Synthesis",mode:"readonly",deps:[0,1],criteria:["Reconcile both accepted research reports","Produce a recommendation with limitations"] },
  ],
  delivery: [
    { title:"Architecture & acceptance plan",mode:"readonly",deps:[],criteria:["Inspect existing architecture","Define implementation scope and acceptance tests"] },
    { title:"Implementation",mode:"write",deps:[0],criteria:["Implement accepted scope","Run relevant tests and commit changes"] },
    { title:"Independent QA",mode:"readonly",deps:[1],criteria:["Inspect integrated changes","Report regressions and unmet acceptance criteria"] },
  ],
  audit: [
    { title:"Correctness audit",mode:"readonly",deps:[],criteria:["Inspect critical paths","Provide reproducible findings"] },
    { title:"Security & permission audit",mode:"readonly",deps:[],criteria:["Inspect authorization boundaries","Document risks and mitigations"] },
    { title:"Prioritized remediation plan",mode:"readonly",deps:[0,1],criteria:["Consolidate accepted findings","Prioritize fixes with verification steps"] },
  ],
});
export const TEAM_TEMPLATE_NAMES=Object.freeze(Object.keys(templates));
export function teamTemplate(name){
  if(!Object.hasOwn(templates,name))throw new Error("Unknown team template");
  return structuredClone(templates[name]);
}
