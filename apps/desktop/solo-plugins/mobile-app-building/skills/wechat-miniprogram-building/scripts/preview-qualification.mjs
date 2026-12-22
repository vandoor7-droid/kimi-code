import {mkdtempSync,readFileSync,writeFileSync,openSync,closeSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkProfile,ensureAdapterDependencies} from './browser-preview.mjs';

const pendingReasons=new Set(['project-not-open','simulator-not-ready','simulator-page-not-ready']);
const layoutReasons=new Set(['simulator-offscreen','simulator-obscured','simulator-geometry-unavailable']);
const safeReasons=new Set([...pendingReasons,...layoutReasons,'simulator-runtime-error','project-window-ambiguous','project-window-replaced','missing-adapter-dependencies','qualification-timeout']);
export function previewProbeReason(error){
  if(safeReasons.has(error?.reasonCode))return error.reasonCode;
  if(error?.code==='ERR_MODULE_NOT_FOUND')return 'missing-adapter-dependencies';
  if(error?.message==='Debugging command timed out: Page.captureScreenshot')return 'capture-timeout';
  return 'rendering-unverified';
}

// One deadline covers every capture and retry. Only known loading states get
// the full initialization budget; brief layout transitions get at most 3s.
export async function probeProjectFrame(project,port,{attempts=Infinity,timeout=60000,now=()=>performance.now(),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),backendFactory,expectedTargetId,returnIdentity=false,ensureDependencies=ensureAdapterDependencies}={}){
  if(!backendFactory){
    if(!ensureDependencies())throw Object.assign(Error('Preview adapter dependencies unavailable'),{reasonCode:'missing-adapter-dependencies'});
    const {FullSimulatorBackend}=await import('./browser-preview/full-simulator-backend.mjs');
    backendFactory=(path,debugPort)=>new FullSimulatorBackend(path,debugPort,{input:false});
  }
  if(!Number.isFinite(timeout)||timeout<=0)throw Error('Invalid qualification timeout');
  const started=now(),deadline=started+Math.min(60000,timeout);
  let lastError,layoutSince;
  for(let attempt=0;attempt<attempts&&now()<deadline;attempt++){
    const attemptDeadline=layoutSince===undefined?deadline:Math.min(deadline,layoutSince+3000);
    if(now()>=attemptDeadline)break;
    const backend=backendFactory(project,port);
    let timer;
    try{
      await Promise.race([backend.capture(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Object.assign(Error('Preview qualification deadline reached'),{reasonCode:'qualification-timeout'})),Math.max(1,attemptDeadline-now()));
      })]);
      if(expectedTargetId&&backend.rootId!==expectedTargetId)throw Object.assign(Error('Project window changed during capture'),{reasonCode:'project-window-replaced'});
      return returnIdentity?{targetId:backend.rootId}:true;
    }catch(error){
      lastError=error;
      const reason=previewProbeReason(error);
      if(layoutReasons.has(reason)){
        layoutSince??=now();
        if(now()-layoutSince>=3000)break;
      }else if(pendingReasons.has(reason)){layoutSince=undefined;}
      else break;
    }finally{clearTimeout(timer);await backend.close().catch(()=>{});}
    const remaining=deadline-now();
    if(remaining<=0)break;
    if(attempt+1<attempts)await wait(Math.min(500,remaining));
  }
  lastError??=Error('Preview qualification did not run');
  lastError.elapsedMs=Math.round(now()-started);
  if(pendingReasons.has(previewProbeReason(lastError))){
    lastError.lastReason=lastError.reasonCode;
    lastError.reasonCode='initialization-timeout';
  }
  throw lastError;
}

export function qualificationFailure(error){
  return {status:'unavailable',reason:error?.reasonCode==='initialization-timeout'?'initialization-timeout':previewProbeReason(error),
    ...(Number.isFinite(error?.elapsedMs)?{elapsedMs:error.elapsedMs}:{}),
    ...(pendingReasons.has(error?.lastReason)?{lastReason:error.lastReason}:{}),
  };
}

// The receipt records one exact IDE process/endpoint and permits only one
// short recheck. It is local diagnostic state, never included in source ZIPs.
export function saveQualificationReceipt({project,app,port,pid,targetId}){
  if(!Number.isInteger(pid)||pid<=0||typeof targetId!=='string'||!targetId)return undefined;
  const receipt=join(mkdtempSync(join(tmpdir(),'wechat-preview-qualification-')),'receipt.json');
  writeFileSync(receipt,JSON.stringify({version:2,project,app,port,pid,targetId,createdAt:Date.now()}),{mode:0o600});
  return receipt;
}

export async function recheckPreview(receipt,{verify=checkProfile,probe=probeProjectFrame}={}){
  let state;
  try{
    state=JSON.parse(readFileSync(receipt,'utf8'));
    if(state.version!==2||typeof state.targetId!=='string'||!state.targetId||typeof state.project!=='string'||typeof state.app!=='string'||
      !Number.isInteger(state.port)||state.port<1||state.port>65535||!Number.isInteger(state.pid)||state.pid<=0||
      !Number.isFinite(state.createdAt)||Date.now()-state.createdAt>86400000||state.createdAt>Date.now())throw Error();
    // Check identity separately from malformed/expired local receipts below.
  }catch{return {status:'unavailable',reason:'recheck-receipt-unavailable'};}
  const matches=async()=>{
    try {const checked=await verify(state);return checked.pid===state.pid&&checked.project===state.project&&checked.app===state.app&&checked.targetId===state.targetId;}
    catch{return false;}
  };
  if(!await matches())return {status:'unavailable',reason:'endpoint-identity-changed'};
  try {
    // Resolve symlinks before creating the one-use marker. Consumption is
    // atomic, including two agents attempting the same receipt concurrently.
    closeSync(openSync(`${realpathSync(receipt)}.rechecked`,'wx',0o600));
  }catch(error){return {status:'unavailable',reason:error.code==='EEXIST'?'recheck-already-used':'recheck-receipt-unavailable'};}
  const endpoint={project:state.project,ideApp:state.app,port:state.port,ownership:'existing'};
  let result;
  try{await probe(state.project,state.port,{timeout:5000,expectedTargetId:state.targetId});result={...endpoint,status:'ready'};}
  catch(error){result={...endpoint,...qualificationFailure(error)};}
  if(!await matches())return {status:'unavailable',reason:'endpoint-identity-changed'};
  return result;
}
