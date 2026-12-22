#!/usr/bin/env node
// Open the requested project in the installed native IDE; rendering still needs inspection.
import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import common from './common.js';
import environment from './environment.js';
import {ensureEndpoint} from './preview-endpoint.mjs';
import {checkProfile} from './browser-preview.mjs';
import {probeProjectFrame,qualificationFailure,saveQualificationReceipt} from './preview-qualification.mjs';
export {probeProjectFrame} from './preview-qualification.mjs';
import {discoverTestAppid,effectiveAppid,placeholderAppid,setLocalTestAppid} from './project-identity.mjs';

function timeoutMs(value) {
  const parsed=Number(value);
  return Number.isFinite(parsed)&&parsed>=100&&parsed<=120000?parsed:30000;
}

function cmdQuote(value) {
  // cmd.exe expands these characters even inside quotes. Fail closed instead of
  // opening another project or executing a command hidden in a path.
  if(typeof value!=='string'||/["%\r\n^!]/.test(value))throw Error('unsafe Windows IDE path');
  return `"${value}"`;
}

export function cliInvocation(cli,project,platform=process.platform,comspec=process.env.ComSpec||'cmd.exe',mode='open') {
  const args=mode==='auto'?['auto','--project',project,'--trust-project']:['open','--project',project];
  if(platform!=='win32'||!cli.toLowerCase().endsWith('.bat'))return {file:cli,args,options:{}};
  const command=`"${[cli,...args].map(cmdQuote).join(' ')}"`;
  return {file:comspec,args:['/d','/v:off','/s','/c',command],options:{windowsVerbatimArguments:true,windowsHide:true}};
}

export function ideFailureDetails(result) {
  // CLI output is untrusted and can contain credentials or private paths.
  // Redact before truncating, so a long PEM/token cannot leak via its tail.
  const output=`${result.stdout||''}\n${result.stderr||''}`;
  const tail=output
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/g,'[redacted key]')
    .replace(/\b(?:authorization|cookie|set-cookie)\s*:[^\r\n]*/gi,'[redacted header]')
    .replace(/(["']?(?:[\w-]*(?:token|secret|password)|authorization|cookie|set-cookie|private[_-]?key|api[_-]?key|session[_-]?id|ticket|credential|signature|openid|unionid)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi,'$1[redacted]')
    .replace(/\bBearer\s+\S+/gi,'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,'[redacted token]')
    .replace(/(?:https?|wss?|file):\/\/[^\s"'<>]+/gi,'[redacted URL]')
    .replace(/\\\\[^\r\n"'<>]*/g,'[redacted path]')
    .replace(/\b[A-Z]:[\\/][^\r\n"'<>]*/gi,'[redacted path]')
    .replace(/\/(?:Users|home|private|tmp|var|Applications|Volumes)\/[^\r\n"'<>]*/g,'[redacted path]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[redacted email]')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'')
    .trim().split('\n').slice(-6).join('\n').slice(-1200);
  const code=String(result.error?.code||'');
  return {exitCode:Number.isInteger(result.status)?result.status:null,
    ...( /^[A-Z][A-Z0-9_]{0,39}$/.test(code)?{code}:{}),
    ...(tail?{tail}:{})};
}

function checked(result) {
  const failure=message=>Error(`${message} IDE_DIAGNOSTIC ${JSON.stringify(ideFailureDetails(result))}`);
  const output=`${result.stdout||''}\n${result.stderr||''}`.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  if(/Enable IDE Service\s*\(y\/n\)|(?:服务端口未开启|将服务端口开启)/i.test(output))
    throw Object.assign(failure('IDE_SERVICE_DISABLED: 请在当前微信开发者工具的「设置 → 安全设置」开启「服务端口」，再重试打开此项目。不要重复启动或重新安装 IDE；尚未验证原生渲染。'),{code:'IDE_SERVICE_DISABLED'});
  if(result.error?.code==='ETIMEDOUT')throw failure('WeChat IDE CLI timed out before confirming this project opened. Do not validate a different open project.');
  if(result.error)throw failure('WeChat IDE CLI could not start.');
  // Some IDE releases print a structured error but still return exit code 0.
  // Preserve the actionable cause before falling back to a generic CLI error.
  if(/\bENOENT\b/.test(output)&&/[\\/]Default[\\/]\.cli\b/.test(output))
    throw failure('IDE_PROFILE_UNINITIALIZED: the installed IDE is missing its CLI profile. Open the selected Developer Tools to complete initialization, then retry this project once. Native rendering was not verified.');
  if(/(?:不存在此\s*AppID|AppID\s*(?:不存在|无效|not found|invalid))/i.test(output))
    throw failure('APPID_UNAVAILABLE: this IDE rejected the project AppID. Keep the source/compile result; do not retry IDE startup or replace the AppID without authorization. Native rendering was not verified.');
  if(result.status!==0)throw failure('WeChat IDE rejected the project open request.');
  if(/^\[error\]|需要重新登录/m.test(output)||(/^✖/m.test(output)&&!/^✔ (?:open|auto)/m.test(output)))
    throw failure('WeChat IDE reported an error; check login, service port, trust prompts, and project permissions.');
  return output.trim();
}

export function openProject(input,{platform=process.platform,env=environment.detect(),run=spawnSync,timeout=process.env.WECHAT_IDE_OPEN_TIMEOUT_MS,mode,foreground=true}={}) {
  const info=common.projectInfo(input);
  const project=info.root;
  if(!env.ideCli) {
    if(env.ideDiscoveryError)throw Error(`IDE_DISCOVERY_INCOMPLETE: ${env.ideDiscoveryError.code}; could not verify the local WeChat IDE installation.`);
    throw Error('no usable local WeChat IDE CLI was found in this environment');
  }
  mode??=placeholderAppid(effectiveAppid(info))?'auto':'open';
  const invocation=cliInvocation(env.ideCli,project,platform,process.env.ComSpec||'cmd.exe',mode);
  const options={encoding:'utf8',timeout:timeoutMs(timeout),killSignal:'SIGTERM',maxBuffer:2*1024*1024,...invocation.options};
  const output=checked(run(invocation.file,invocation.args,options));
  if(platform==='darwin') {
    const app=process.env.WECHAT_DEVTOOLS_APP||env.ideApp;
    if(!app?.endsWith('.app'))throw Error('cannot locate the IDE app for foreground activation; set WECHAT_DEVTOOLS_APP');
    const activated=run('/usr/bin/open',[...(foreground?[]:['-g']),'-a',app],{encoding:'utf8',timeout:5000});
    if(activated.error||activated.status!==0)throw Error('could not bring the WeChat IDE to the foreground');
  }
  return {output,mode,foreground:platform==='darwin'?(foreground?'requested':'background-requested'):'cli-requested'};
}

export async function openProjectWithPreview(input,{platform=process.platform,env=environment.detect(),prepare=ensureEndpoint,open=openProject,discover=discoverTestAppid,verify=checkProfile,probe=probeProjectFrame,testAppid,restartExistingIde=false,withBrowserPreview=true,activate=(app)=>spawnSync('/usr/bin/open',['-a',app],{encoding:'utf8',timeout:5000})}={}) {
  const info=common.projectInfo(input);
  const project=info.root;
  const selection=env.browserPreview;
  if(withBrowserPreview&&selection?.canSelect){
    // Only select a qualified dormant installation when no IDE is running and
    // the user has not explicitly selected another one. Never close projects.
    env={...env,ideApp:selection.candidate.app,ideCli:selection.candidate.cli,configuredDebugPort:null};
  }
  // Account discovery can start the IDE through wechatide. Reserve the
  // debugger before any tool gets a chance to launch it without one.
  let preview;
  try {preview=withBrowserPreview?await prepare(env.ideApp,project,{platform,restartExistingIde}):{status:'unavailable',reason:'not-requested'};}
  catch {preview={status:'unavailable',reason:'debugger-setup-failed'};}
  if(withBrowserPreview&&preview.status!=='ready'&&selection?.candidate){
    if(preview.reason==='unsupported-ide-profile'&&selection.reason==='supported-ide-not-selected')
      preview.reason='supported-ide-not-selected';
    preview.supportedIde=selection.candidate;
    preview.blockingIdes=selection.blockers||[];
  }
  let identity={mode:'project'};
  let localIdentity;
  if(placeholderAppid(effectiveAppid(info))){
    // The account identity is local to this workstation and excluded from
    // delivered source. Never select one of several account AppIDs by guess.
    const selected=testAppid||discover(env,{platform});
    if(selected){
      try {
        const path=join(project,'project.private.config.json');
        const previous=existsSync(path)?readFileSync(path,'utf8'):null;
        identity=setLocalTestAppid(info,selected);
        localIdentity={path,previous,written:readFileSync(path,'utf8')};
      }
      catch(error){
        if(testAppid)throw error;
        identity={mode:'automation',reason:'local-test-identity-unavailable'};
      }
    } else identity={mode:'automation',reason:'no-unique-account-test-appid'};
  }
  let result;
  const runOpen=mode=>open(project,{platform,env,mode,foreground:preview.status!=='ready'});
  const restoreLocalIdentity=()=>{
    if(!localIdentity)return;
    if(readFileSync(localIdentity.path,'utf8')!==localIdentity.written)
      throw Error('Local project identity changed during validation');
    if(localIdentity.previous===null)unlinkSync(localIdentity.path);
    else writeFileSync(localIdentity.path,localIdentity.previous);
    localIdentity=null;
  };
  try {
    const mode=identity.mode==='automation'?'auto':'open';
    try {result=runOpen(mode);}
    catch(error) {
      // On a cold launch the IDE debugger can accept connections before its
      // official CLI service is ready. Retry only that startup timeout once.
      try {
        if(error.code==='IDE_SERVICE_DISABLED'||preview.ownership!=='started'||!String(error.message).includes('timed out'))throw error;
        result=runOpen(mode);
      } catch(failure) {
        if(!localIdentity||!String(failure.message).includes('APPID_UNAVAILABLE'))throw failure;
        restoreLocalIdentity();
        identity={mode:'automation',reason:'account-test-rejected'};
        result=runOpen('auto');
      }
    }
    if(preview.status==='ready'){
      // CLI success is not readiness. Keep the exact endpoint even when the
      // page is still loading; later native evidence can justify one recheck.
      const endpoint={...preview,project,ideApp:env.ideApp};
      let checked;
      try {checked=await verify({app:env.ideApp,project,port:endpoint.port},{allowPendingProject:true});}
      catch {preview={status:'unavailable',reason:'automation-replaced-debugger'};}
      if(checked){
        let capturedTargetId=checked.targetId;
        try {
          const captured=await probe(project,endpoint.port,{expectedTargetId:checked.targetId,returnIdentity:true});
          capturedTargetId=captured?.targetId||capturedTargetId;
          preview=endpoint;
        }
        catch(error){preview={...endpoint,...qualificationFailure(error)};}
        try {
          const current=await verify({app:env.ideApp,project,port:endpoint.port});
          if(!current.targetId||current.pid!==checked.pid||
             (capturedTargetId&&current.targetId!==capturedTargetId)||
             (preview.status==='ready'&&!capturedTargetId))throw Error('IDE process/window changed');
          try {
            const receipt=saveQualificationReceipt({project:current.project||project,app:current.app||env.ideApp,port:endpoint.port,pid:current.pid,targetId:current.targetId});
            if(receipt)preview.receipt=receipt;
          }catch {preview.recheckReason='recheck-receipt-unavailable';}
        }catch {preview={status:'unavailable',reason:'automation-replaced-debugger'};}
      }
    }
  } catch(error) {
    // A failed project open must not leave the installed native IDE hidden.
    // Foregrounding the app is best effort and does not claim this project loaded.
    if(platform==='darwin'&&env.ideApp?.endsWith('.app')){
      try {activate(env.ideApp);} catch {}
    }
    throw error;
  }
  if(preview.status!=='ready'&&platform==='darwin'&&env.ideApp?.endsWith('.app')){
    const activation=activate(env.ideApp);
    result={...result,foreground:activation?.error||activation?.status!==0?'unavailable':'requested'};
  }
  return {...result,identity,preview};
}

function isDirectExecution() {
  try {return !!process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url);}
  catch {return false;} // Imports from stdin/eval have no filesystem entrypoint.
}

if(isDirectExecution()) {
  try {
    const args=process.argv.slice(2);
    const usage='usage: node open-ide.mjs <project-dir> [--with-browser-preview | --no-browser-preview] [--restart-existing-ide] [--test-appid wx...]';
    if(args.length===1&&['--help','-h'].includes(args[0])) {console.log(usage);process.exit(0);}
    const project=args.shift();
    if(!project||project.startsWith('-'))throw Error(usage);
    let withPreview=process.platform==='darwin',previewFlag,restartExistingIde=false,testAppid;
    for(let index=0;index<args.length;index++){
      if(args[index]==='--with-browser-preview'&&!previewFlag){withPreview=true;previewFlag=true;}
      else if(args[index]==='--no-browser-preview'&&!previewFlag){withPreview=false;previewFlag=true;}
      else if(args[index]==='--restart-existing-ide'&&!restartExistingIde)restartExistingIde=true;
      else if(args[index]==='--test-appid'&&testAppid===undefined&&args[index+1]&&!args[index+1].startsWith('--'))testAppid=args[++index];
      else throw Error('Invalid or duplicate IDE opener option');
    }
    if(testAppid&&!withPreview)throw Error('--test-appid requires --with-browser-preview');
    if(restartExistingIde&&!withPreview)throw Error('--restart-existing-ide requires --with-browser-preview');
    const result=await openProjectWithPreview(project,{testAppid,restartExistingIde,withBrowserPreview:withPreview});
    if(result.output)console.log(result.output);
    console.log(`OPEN_OK rendering=unverified foreground=${result.foreground}; inspect the requested project window and changed interactions.`);
    if(result.preview)console.log(`PREVIEW_ENDPOINT ${JSON.stringify(result.preview)}`);
    if(result.identity)console.log(`VALIDATION_IDENTITY ${JSON.stringify(result.identity)}`);
  } catch(error) {console.error(`OPEN_FAIL ${error.message}`);process.exitCode=1;}
}
