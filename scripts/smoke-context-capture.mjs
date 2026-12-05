import {smokeContextCapture} from "../src/team-context-capture.mjs";
try{console.log(JSON.stringify(await smokeContextCapture(),null,2));}catch(error){console.error(error.message);process.exitCode=1;}
