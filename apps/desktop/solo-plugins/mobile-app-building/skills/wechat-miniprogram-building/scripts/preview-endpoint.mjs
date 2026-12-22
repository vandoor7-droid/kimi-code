// Start a supported IDE with a loopback debugger before its CLI opens a project.
import {readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {spawn,spawnSync} from 'node:child_process';
import {setTimeout as pause} from 'node:timers/promises';
import environment from './environment.js';
import {checkProfile} from './browser-preview.mjs';
import {supportedIdeVersion,supportedIdeChannel} from './browser-preview/compatibility.mjs';

export function launchIde(binary,args,{spawnProcess=spawn,parentEnv=process.env}={}) {
  return new Promise((resolve,reject)=>{
    // Kimi's Electron-backed command runner sets this for its own Node helper.
    // Passing it into the IDE executable silently runs that Electron as Node.
    const env={...parentEnv};
    delete env.ELECTRON_RUN_AS_NODE;
    const child=spawnProcess(binary,args,{detached:true,stdio:'ignore',env});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}

export function quitIde(app,{run=spawnSync}={}) {
  const result=run(join(app,'Contents/MacOS/cli'),['quit'],{encoding:'utf8',timeout:30000});
  if(result.error||result.status!==0)throw Error('IDE did not confirm a graceful quit');
}

export function supportedApp(app,platform=process.platform) {
  if(platform!=='darwin'||!app)return false;
  try {
    const root=realpathSync(app);
    if(!root.endsWith('.app'))return false;
    const manifest=JSON.parse(readFileSync(join(root,'Contents/Resources/app.asar.unpacked/package.json'),'utf8'));
    return manifest.appname==='wechatwebdevtools'&&manifest.version===supportedIdeVersion&&String(manifest.window?.title).includes(supportedIdeChannel);
  } catch {return false;}
}

export async function freeLoopbackPort() {
  const server=createServer();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}

export async function ensureEndpoint(app,project,{
  platform=process.platform,
  running=environment.runningTools,
  reserve=freeLoopbackPort,
  launch=launchIde,
  quit=quitIde,
  verify=checkProfile,
  wait=pause,
  restartExistingIde=false,
  restartWaitAttempts=80,
  // A cold IDE launch can take over thirty seconds before Electron creates its
  // debugger listener. Keep the bounded wait ahead of `cli open`, which
  // otherwise starts a copy without the debugger.
  attempts=240,
}={}) {
  if(!supportedApp(app,platform))return {status:'unavailable',reason:'unsupported-ide-profile'};
  const root=realpathSync(app);
  const runningIdes=running(platform);
  const copies=runningIdes.filter(tool=>{try{return realpathSync(tool.app)===root;}catch{return false;}});
  // Ambiguous ownership is not a reason to attach to or restart another IDE.
  if(copies.length!==1&&copies.length!==0)return {status:'unavailable',reason:'ambiguous-ide-process'};
  if(copies.length===1){
    if(copies[0].port){
      // This runs before cli open: only the owned IDE/debugger must exist.
      // Project/frame identity is qualified by the opener after cli open.
      try {await verify({app:root,project,port:copies[0].port},{allowPendingProject:true});return {status:'ready',port:copies[0].port,ownership:'existing'};}
      catch{return {status:'unavailable',reason:'existing-debugger-unverified'};}
    }
    if(!restartExistingIde)return {status:'unavailable',reason:'ide-already-running-without-debugger'};
    if(runningIdes.length!==1)return {status:'unavailable',reason:'another-ide-running'};
    try {await quit(root);} catch {return {status:'unavailable',reason:'ide-graceful-quit-failed'};}
    let stopped=false;
    for(let n=0;n<restartWaitAttempts;n++){
      if(running(platform).length===0){stopped=true;break;}
      if(n<restartWaitAttempts-1)await wait(250);
    }
    if(!stopped)return {status:'unavailable',reason:'ide-graceful-quit-unverified'};
  }
  if(running(platform).length)return {status:'unavailable',reason:'another-ide-running'};
  const port=await reserve();
  try {
    // LaunchServices can report success without leaving an IDE process or a
    // debugger listener. Start the qualified executable directly instead.
    await launch(join(root,'Contents/MacOS/Electron'),['--remote-debugging-address=127.0.0.1',`--remote-debugging-port=${port}`]);
  } catch {return {status:'unavailable',reason:'ide-launch-failed'};}
  for(let n=0;n<attempts;n++){
    try {await verify({app:root,project,port},{allowPendingProject:true});return {status:'ready',port,ownership:'started'};}
    catch {if(n<attempts-1)await wait(250);}
  }
  return {status:'unavailable',reason:'debugger-startup-unverified'};
}
