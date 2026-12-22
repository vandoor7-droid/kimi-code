#!/usr/bin/env node
// Explicit opt-in only; preview failure never blocks native source delivery.
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFile as execFileCallback, spawn, spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import common from './common.js';
import {projectRoot} from './browser-preview/identity.mjs';
import {npmCommand} from '../../mobile-app-preview/scripts/npm-command.mjs';
import {supportedIdeVersion,supportedIdeChannel} from './browser-preview/compatibility.mjs';

const execFile=promisify(execFileCallback);
const scripts=dirname(fileURLToPath(import.meta.url));
const self=fileURLToPath(import.meta.url);
const rejectGate=reasonCode=>{throw Object.assign(Error(reasonCode),{reasonCode});};

export function ensureAdapterDependencies({run=spawnSync,home=join(scripts,'browser-preview')}={}) {
  const versions={ws:'8.21.0','jpeg-js':'0.4.4'};
  const ready=Object.entries(versions).every(([name,version])=>{
    const manifest=join(home,'node_modules',name,'package.json');
    if(!existsSync(manifest))return false;
    try{return JSON.parse(readFileSync(manifest,'utf8')).version===version;}catch{return false;}
  });
  if(ready)return true;
  // The plugin ZIP excludes node_modules. Install only the locked, script-free
  // adapter dependencies when the optional preview is first used.
  const command=npmCommand(['ci','--prefix',home,'--ignore-scripts','--no-fund','--no-audit']);
  const result=run(command.file,command.args,{
    encoding:'utf8',timeout:90000,maxBuffer:64*1024,
  });
  return !result.error&&result.status===0;
}

export function parseArgs(args) {
  const enabled=args.includes('--experimental');
  const rest=args.filter(a=>a!=='--experimental');
  if(args.filter(a=>a==='--experimental').length>1)throw Error('Duplicate opt-in');
  const opts=common.options(rest,['--project','--cdp-port','--ide-app']);
  if(!enabled)return {enabled:false};
  const port=Number(opts['--cdp-port']);
  if(!opts['--project']||!opts['--ide-app']||!/^\d+$/.test(opts['--cdp-port']||'')||!Number.isInteger(port)||port<1||port>65535)throw Error('Use --experimental --project <dir> --cdp-port <port> --ide-app <app>');
  return {enabled:true,project:opts['--project'],app:opts['--ide-app'],port};
}

export async function checkProfile(options, {platform=process.platform, run=execFile, allowPendingProject=false, listTargets=async port=>{
  const response=await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(3000)});
  if(!response.ok)throw Error('Debugger unavailable');
  const list=await response.json();if(!Array.isArray(list))throw Error('Invalid targets');return list;
}}={}) {
  if(platform!=='darwin')rejectGate('unsupported-platform');
  const app=realpathSync(options.app);
  if(!app.endsWith('.app'))rejectGate('invalid-ide-app');
  const manifest=JSON.parse(readFileSync(join(app,'Contents/Resources/app.asar.unpacked/package.json'),'utf8'));
  if(manifest.appname!=='wechatwebdevtools')rejectGate('invalid-ide-app');
  if(manifest.version!==supportedIdeVersion||!String(manifest.window?.title).includes(supportedIdeChannel))rejectGate('unsupported-ide-version');
  const {stdout:listeners}=await run('/usr/sbin/lsof',['-nP','-a',`-iTCP:${options.port}`,'-sTCP:LISTEN','-FpLn'],{timeout:3000});
  const pids=[...new Set([...listeners.matchAll(/^p(\d+)$/gm)].map(m=>m[1]))];
  const addresses=[...listeners.matchAll(/^n(.+)$/gm)].map(m=>m[1]);
  if(pids.length!==1||!addresses.length||addresses.some(a=>a!==`127.0.0.1:${options.port}`))rejectGate('endpoint-not-loopback');
  const {stdout:command}=await run('/bin/ps',['-p',pids[0],'-o','comm='],{timeout:3000});
  if(realpathSync(command.trim())!==realpathSync(join(app,'Contents/MacOS/Electron')))rejectGate('endpoint-ide-mismatch');
  const project=common.projectInfo(options.project).root;
  let target;
  try {target=projectRoot(await listTargets(options.port),project);}
  catch(error){
    if(!allowPendingProject||error.reasonCode!=='project-not-open')throw error;
    return {app,version:manifest.version,project,pid:Number(pids[0]),targetId:null};
  }
  if(typeof target.id!=='string'||!target.id)rejectGate('project-window-unverified');
  return {app,version:manifest.version,project,pid:Number(pids[0]),targetId:target.id};
}

export async function fallback(project, app, run=execFile) {
  try {
    await run('/bin/bash',[join(scripts,'open-simulator.sh'),project,'--no-browser-preview'],{
      env:{...process.env,WECHAT_DEVTOOLS_APP:app,WECHAT_DEVTOOLS_CLI:join(app,'Contents/MacOS/cli')},timeout:15000,maxBuffer:64*1024,
    });
    return {kind:'native-ide',status:'foreground-requested',rendering:'unverified'};
  } catch {
    // CLI login/service/trust failures must not prevent the user seeing the IDE.
    // Activating the app alone does not establish that this project is open.
    try {
      await run('/usr/bin/open',['-a',app],{timeout:5000});
      return {kind:'native-ide',status:'foreground-requested',project:'unverified',rendering:'unverified'};
    } catch {return {kind:'native-ide',status:'unavailable',rendering:'unverified'};}
  }
}

// A supported SDK launch may replace this project's window without changing
// the IDE process. Qualify a fresh backend; never reuse old gesture/target state.
export async function rebindProject(checked,port,{
  verify=checkProfile,createBackend,timeoutMs=5000,
}={}) {
  const options={app:checked.app,project:checked.project,port};
  const sameOwner=profile=>profile.pid===checked.pid&&profile.app===checked.app&&profile.project===checked.project;
  const before=await verify(options);
  if(!sameOwner(before)||!before.targetId)rejectGate('endpoint-identity-changed');
  if(!createBackend){
    const {FullSimulatorBackend}=await import('./browser-preview/full-simulator-backend.mjs');
    createBackend=(project,debugPort)=>new FullSimulatorBackend(project,debugPort);
  }
  const backend=createBackend(checked.project,port);
  backend.rootId=before.targetId;
  let timer;
  try {
    let expired=false,layoutSince;
    const captureReady=async()=>{
      while(!expired){
        try{return await backend.capture();}
        catch(error){
          if(['simulator-obscured','simulator-offscreen','simulator-geometry-unavailable'].includes(error.reasonCode)){
            layoutSince??=Date.now();
            if(Date.now()-layoutSince>=3000)throw error;
          }else if(['simulator-not-ready','simulator-page-not-ready'].includes(error.reasonCode)){layoutSince=undefined;}
          else throw error;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
      }
      throw Error('Project rebind expired');
    };
    const frame=await Promise.race([captureReady(),new Promise((_,reject)=>{
      timer=setTimeout(()=>{expired=true;reject(Object.assign(Error('Project rebind timed out'),{reasonCode:'qualification-timeout'}));},timeoutMs);
    })]);
    const after=await verify(options);
    if(!sameOwner(after)||after.targetId!==before.targetId||backend.rootId!==before.targetId)rejectGate('endpoint-identity-changed');
    return {backend,frame};
  }catch(error){await backend.close().catch(()=>{});throw error;}
  finally{clearTimeout(timer);}
}

export async function main(args) {
  const options=parseArgs(args);
  if(!options.enabled){console.log(JSON.stringify({status:'disabled',experimental:true,fallback:{kind:'native-ide',status:'unchanged'}}));return;}
  let backend,stage='capability-check';
  try {
    const checked=await checkProfile(options);
    const {FullSimulatorBackend}=await import('./browser-preview/full-simulator-backend.mjs');
    const {serve}=await import('./browser-preview/server.mjs');
    stage='startup';
    backend=new FullSimulatorBackend(checked.project,options.port);
    const runtime=await serve(backend,{onRebind:async()=>{
      const replacement=await rebindProject(checked,options.port);
      backend=replacement.backend;
      return replacement;
    },onUnavailable:async()=>{
      try {
        const {client}=await backend.host();
        await client.send('Page.bringToFront');
        await execFile('/usr/bin/open',['-a',checked.app],{timeout:5000});
      } catch {await fallback(options.project,options.app);}
    }});
    const result={status:'ready',experimental:true,version:checked.version,url:runtime.url,validation:'simulator-only',
      session:{pid:process.pid,project:checked.project,ideApp:checked.app,cdpPort:options.port}};
    if(process.send)process.send(result);else console.log(JSON.stringify(result));
    let stopping=false;
    const stop=async()=>{if(stopping)return;stopping=true;try{await runtime.close();}finally{process.exit(0);}};
    process.on('SIGINT',stop);process.on('SIGTERM',stop);
  } catch(error) {
    await backend?.close().catch(()=>{});
    // Do not expose paths, debugger messages or a URL from a partial startup.
    const reasonCode=error.reasonCode||(error.code==='ERR_MODULE_NOT_FOUND'?'missing-adapter-dependencies':stage==='capability-check'?'capability-check-failed':'startup-failed');
    const nativeFallback=reasonCode==='invalid-ide-app'||reasonCode==='unsupported-platform'?{kind:'native-ide',status:'unavailable',rendering:'unverified'}:await fallback(options.project,options.app);
    const result={status:'unavailable',experimental:true,reasonCode,fallback:nativeFallback};
    if(process.send)process.send(result);else console.log(JSON.stringify(result));
  }
}
export async function start(args,{launch=spawn,timeoutMs=30000,ensureDependencies=ensureAdapterDependencies}={}) {
  // Reject malformed input before creating a detached process.
  const options=parseArgs(args);
  if(!options.enabled)return {status:'disabled',experimental:true,fallback:{kind:'native-ide',status:'unchanged'}};
  // If npm is unavailable, the child reports the existing native-IDE fallback.
  try{ensureDependencies();}catch{}
  return await new Promise(resolve=>{
    const child=launch(process.execPath,[self,'serve',...args],{
      detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],
    });
    let settled=false;
    const finish=(result,keep=false)=>{
      if(settled)return;
      settled=true;clearTimeout(timer);
      if(!keep)child.kill('SIGTERM');
      else {child.disconnect();child.unref();}
      resolve(result);
    };
    const timer=setTimeout(()=>finish({status:'unavailable',experimental:true,reasonCode:'startup-timeout'}),timeoutMs);
    child.once('message',result=>finish(result,result?.status==='ready'));
    child.once('error',()=>finish({status:'unavailable',experimental:true,reasonCode:'startup-failed'}));
    child.once('exit',()=>finish({status:'unavailable',experimental:true,reasonCode:'startup-failed'}));
  });
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [mode,...args]=process.argv.slice(2);
  (mode==='start'?start(args).then(result=>console.log(JSON.stringify(result))):main(mode==='serve'?args:process.argv.slice(2)))
    .catch(()=>{console.error('Invalid experimental preview arguments');process.exitCode=1;});
}
