#!/usr/bin/env node
// Install the pinned compiler outside the project without destroying a usable cache.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import common from './common.js';
import environment from './environment.js';
import {npmCommand} from '../../mobile-app-preview/scripts/npm-command.mjs';

export function npmInvocation(prefix,platform=process.platform,_comspec,options={}) {
  return npmCommand(['ci','--prefix',prefix,'--no-fund','--no-audit'],{platform,...options});
}

function usable(home) {
  // Native compiler modules may keep files open until Node exits. Validate in
  // a child so publishing/replacing a cache never moves our own loaded DLLs.
  const script=`require(${JSON.stringify(fileURLToPath(new URL('./common.js',import.meta.url)))}).loadCI();process.exit(0)`;
  const result=spawnSync(process.execPath,['-e',script],{
    env:{...process.env,MINIPROGRAM_CI_HOME:home},stdio:'ignore',timeout:30000,windowsHide:true,
  });
  return !result.error&&result.status===0;
}

export function renameCache(source,target,{platform=process.platform,rename=fs.renameSync,
  now=()=>performance.now(),sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms),timeout=10000}={}) {
  const deadline=now()+timeout;
  for(;;) {
    try {rename(source,target);return;} catch(error) {
      if(platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;
      if(now()>=deadline) {
        error.message+=`; cache files remain in use after ${timeout/1000}s; close processes using this compiler cache and retry`;
        throw error;
      }
      sleep(100);
    }
  }
}

export function setupProject(input,{host='auto',platform=process.platform,run=spawnSync,cacheHome=common.ciHome()}={}) {
  if(!input)throw Error('project-dir is required');
  if(Number(process.versions.node.split('.')[0])<18)throw Error('Node.js 18+ is required');
  fs.mkdirSync(input,{recursive:true});
  const project=fs.realpathSync(input),home=path.resolve(cacheHome);
  if(common.inside(project,common.canonical(home)))throw Error('toolchain cache must be outside the project');
  const scripts=path.dirname(fileURLToPath(import.meta.url));
  const toolchain=path.join(scripts,'toolchain');
  const lock=fs.readFileSync(path.join(toolchain,'package-lock.json'));
  const marker=`.installed-${crypto.createHash('sha256').update(lock).digest('hex')}`;
  const hadWorking=usable(home);
  if(hadWorking&&fs.existsSync(path.join(home,marker)))return {project,ci:home,warning:null,environment:environment.detect(host)};
  fs.mkdirSync(path.dirname(home),{recursive:true});
  const stage=fs.mkdtempSync(`${home}.staging-`);
  let warning=null;
  try {
    fs.copyFileSync(path.join(toolchain,'package.json'),path.join(stage,'package.json'));
    fs.copyFileSync(path.join(toolchain,'package-lock.json'),path.join(stage,'package-lock.json'));
    const invocation=npmInvocation(stage,platform);
    const result=run(invocation.file,invocation.args,{encoding:'utf8',timeout:600000,maxBuffer:2*1024*1024,...invocation.options});
    if(result.error||result.status!==0) {
      const detail=String(result.error?.message||result.stderr||result.stdout||'').trim().slice(-1000);
      throw Error(`pinned npm ci failed${detail?`: ${detail}`:''}`);
    }
    if(!usable(stage))throw Error('installed pinned compiler is unusable');
    const backup=`${home}.previous-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    let moved=false;
    try {
      if(fs.existsSync(home)){renameCache(home,backup,{platform});moved=true;}
      renameCache(stage,home,{platform});
    } catch(error) {
      if(moved&&!fs.existsSync(home))renameCache(backup,home,{platform});
      throw error;
    }
    fs.writeFileSync(path.join(home,marker),'');
    if(moved)try{fs.rmSync(backup,{recursive:true,force:true});}catch{warning='old cache cleanup pending';}
  } catch(error) {
    if(!hadWorking)throw Error(`SETUP_FAIL ${error.message}; pinned compiler unavailable`);
    warning=`SETUP_WARN ${error.message}; existing compiler retained`;
  } finally {
    if(fs.existsSync(stage))try{fs.rmSync(stage,{recursive:true,force:true,maxRetries:20,retryDelay:100});}
    catch{console.error(`SETUP_WARN temporary cache cleanup pending: ${stage}`);}
  }
  return {project,ci:home,warning,environment:environment.detect(host)};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const args=process.argv.slice(2);
    if(args.length!==1&&!(args.length===3&&args[1]==='--host'))throw Error('usage: node setup.mjs <project-dir> [--host web|desktop|auto]');
    const result=setupProject(args[0],{host:args[2]||'auto'});
    if(result.warning)console.error(result.warning);
    console.log(`SETUP_OK project=${result.project} ci=${result.ci}`);
    console.log(JSON.stringify(result.environment));
  } catch(error){console.error(error.message.startsWith('SETUP_FAIL')?error.message:`SETUP_FAIL ${error.message}`);process.exitCode=1;}
}
