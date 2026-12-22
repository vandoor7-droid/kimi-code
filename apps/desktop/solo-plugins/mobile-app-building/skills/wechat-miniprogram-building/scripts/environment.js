#!/usr/bin/env node
// Discovery only: never starts an IDE or treats a QR code as a renderer.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
function windowsDiscovery(run = execFileSync) {
  // Work subprocesses may have a reduced environment. Query Windows' known
  // folders rather than requiring ProgramFiles variables, and specify the byte
  // encoding for paths returned by Windows PowerShell.
  try {
    const raw = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
      "$processes = @(Get-Process -Name '微信开发者工具','wechatwebdevtools' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path -Unique); " +
      "$folders = @([Environment]::GetFolderPath('ProgramFilesX86'), [Environment]::GetFolderPath('ProgramFiles'), [Environment]::GetFolderPath('LocalApplicationData')); " +
      "@{ processes = $processes; folders = $folders } | ConvertTo-Json -Compress"],
    { encoding: 'utf8', timeout: 10000, windowsHide: true }).trim();
    const result = JSON.parse(raw);
    if (!Array.isArray(result.processes) || !Array.isArray(result.folders)) throw new Error('invalid Windows discovery result');
    return {
      running: result.processes.filter(v => typeof v === 'string' && v)
        .map(v => ({ app: path.win32.dirname(v), port: null })),
      folders: result.folders.filter(v => typeof v === 'string' && v),
    };
  } catch (error) {
    return { running: [], folders: [], error: { code: error.code || 'WINDOWS_DISCOVERY_FAILED' } };
  }
}
function windowsCandidates(env = process.env, folders = []) {
  const bases = [...new Set([
    env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA, ...folders,
  ].filter(Boolean))];
  return bases.flatMap(base => ['微信web开发者工具', '微信开发者工具'].map(name => {
    const app = path.win32.join(base, 'Tencent', name);
    return { app, cli: path.win32.join(app, 'cli.bat'), port: null };
  }));
}
function runningTools(platform, run = execFileSync) {
  try {
    if (platform === 'darwin') {
      return run('/bin/ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 3000 })
        // Only the Electron main process owns the IDE/debugger lifecycle.
        // Renderer/GPU helpers also live inside nested .app bundles.
        .split('\n').filter(s => /^.+?wechatwebdevtools[^/]*\.app\/Contents\/MacOS\/Electron(?:\s|$)/i.test(s))
        .map(command => {
          const app = command.match(/^(.*?\.app)\/Contents\/MacOS\//)?.[1];
          const port = Number(command.match(/--remote-debugging-port=(\d+)/)?.[1]);
          return { app, port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null };
        }).filter(t => t.app);
    }
    if (platform === 'win32') {
      return windowsDiscovery(run).running;
    }
  } catch { /* Process discovery is optional; installed-path discovery remains. */ }
  return [];
}
function cliIssue(file) {
  try {
    if (!fs.statSync(file).isFile()) return {path: file, reason: 'error', code: 'NOT_A_FILE'};
    fs.accessSync(file, process.platform === 'win32' ? fs.constants.R_OK : fs.constants.X_OK);
    return null;
  } catch (error) {
    const reason = ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing'
      : ['EACCES', 'EPERM'].includes(error.code) ? 'permission' : 'error';
    return {path: file, reason, code: error.code || 'CLI_CHECK_FAILED'};
  }
}
function chooseTool(candidates, usable = p => !cliIssue(p)) {
  return candidates.find(t => t.cli && usable(t.cli)) || null;
}
// An installed GUI and a usable CLI are separate prerequisites. A broken CLI
// needs a reason before choosing reinstall versus access repair.
function installedApp(candidates) {
  const paths = process.platform === 'win32' ? path.win32 : path.posix;
  const executables = process.platform === 'win32'
    ? ['微信开发者工具.exe', 'wechatwebdevtools.exe'] : ['Contents/MacOS/Electron'];
  return candidates.find(t => t.app && executables.some(name => {
    try { return fs.statSync(paths.join(t.app, name)).isFile(); }
    catch { return false; }
  }))?.app || null;
}
function previewSelection(tool,candidates,running,{platform=process.platform,
  explicit=Boolean(process.env.WECHAT_DEVTOOLS_CLI||process.env.WECHAT_DEVTOOLS_APP),
  readManifest=app=>JSON.parse(fs.readFileSync(path.join(app,'Contents/Resources/app.asar.unpacked/package.json'),'utf8')),
  usable=cli=>{try{fs.accessSync(cli,fs.constants.X_OK);return true;}catch{return false;}},
}={}) {
  if(platform!=='darwin')return {status:'unavailable',reason:'unsupported-platform',candidate:null,canSelect:false};
  const profile=require('./browser-preview/compatibility.json');
  const qualified=candidates.filter(t=>t.app&&t.cli&&usable(t.cli)).flatMap(t=>{
    try {
      const manifest=readManifest(t.app);
      if(manifest.appname==='wechatwebdevtools'&&manifest.version===profile.version&&String(manifest.window?.title).includes(profile.channel))
        return [{app:t.app,cli:t.cli,version:manifest.version,channel:profile.channel}];
    } catch {}
    return [];
  });
  const selected=qualified.find(t=>t.app===tool?.app);
  const candidate=selected||qualified[0]||null;
  const blockers=running.filter(t=>t.app!==candidate?.app).map(t=>t.app);
  return {status:selected?'eligible':'unavailable',
    reason:selected?null:candidate?'supported-ide-not-selected':'no-supported-ide-installation',
    candidate,canSelect:Boolean(candidate&&!selected&&!explicit&&!running.length),
    blockers};
}
function automationSdk(resolve = require.resolve) {
  // Discovery only. Publish the existing official SDK entry rather than making
  // every agent rediscover cache paths or assume a default automation port.
  try {
    return {sdk:resolve('miniprogram-automator',{paths:[__dirname,path.join(os.homedir(),'.cache','wechat-miniprogram','automator')]}),
      status:'installed-unverified',requiresProjectBoundPort:true};
  } catch { return {sdk:null,status:'unavailable',requiresProjectBoundPort:true}; }
}
function detect(host = process.env.MINIPROGRAM_HOST || 'auto') {
  if (!['auto', 'web', 'desktop'].includes(host)) throw new Error('host must be auto, web, or desktop');
  let tool = null;
  let candidates = [], running = [], windows = null;
  if (host !== 'web' && ['darwin', 'win32'].includes(process.platform)) {
    windows = process.platform === 'win32' ? windowsDiscovery() : null;
    running = windows ? windows.running : runningTools(process.platform);
    const app = process.env.WECHAT_DEVTOOLS_APP;
    const paths = process.platform === 'win32' ? path.win32 : path.posix;
    candidates = [{ cli: process.env.WECHAT_DEVTOOLS_CLI || (app && paths.join(app,
      process.platform === 'darwin' ? 'Contents/MacOS/cli' : 'cli.bat')), app, port: null }];
    if (app && process.env.WECHAT_DEVTOOLS_CLI) candidates.push({app, cli: paths.join(app,
      process.platform === 'darwin' ? 'Contents/MacOS/cli' : 'cli.bat'), port: null});
    // A configured running simulator precedes a dormant older installation.
    running.sort((a, b) => Number(Boolean(b.port)) - Number(Boolean(a.port)));
    for (const t of running) candidates.push({ ...t, cli: path.join(t.app, process.platform === 'darwin' ? 'Contents/MacOS/cli' : 'cli.bat') });
    if (process.platform === 'darwin') {
      for (const base of [path.join(os.homedir(), 'Applications'), '/Applications']) {
        let names = [];
        try { names = fs.readdirSync(base).filter(n => /^wechatwebdevtools.*\.app$/i.test(n)); } catch {}
        names.sort((a, b) => Number(/stable/i.test(b)) - Number(/stable/i.test(a)) || b.localeCompare(a, undefined, { numeric: true }));
        for (const name of names) {
          const app = path.join(base, name);
          candidates.push({ cli: path.join(app, 'Contents/MacOS/cli'), app, port: null });
        }
      }
    } else {
      candidates.push(...windowsCandidates(process.env, windows.folders));
    }
    tool = chooseTool(candidates);
  }
  const ideCli = tool?.cli || null;
  const ideApp = tool?.app || (ideCli && process.platform === 'darwin' && ideCli.endsWith('/Contents/MacOS/cli') ? ideCli.slice(0, -'/Contents/MacOS/cli'.length) : null) || installedApp(candidates);
  const paths = process.platform === 'win32' ? path.win32 : path.posix;
  const ideCliIssue = !ideCli && ideApp ? cliIssue(paths.join(ideApp,
    process.platform === 'darwin' ? 'Contents/MacOS/cli' : 'cli.bat')) : null;
  const accountCli = ideApp && path.join(ideApp,process.platform === 'darwin' ? 'Contents/MacOS/wechatide' : 'wechatide.cmd');
  return { host, platform: process.platform, ideCli,
    ...(windows?.error ? { ideDiscoveryError: windows.error } : {}),
    ideApp, ideCliIssue,
    accountTools: accountCli && fs.existsSync(accountCli) ? 'installed-unverified' : 'unavailable',
    configuredDebugPort: tool?.port || null,
    automation:automationSdk(),
    browserPreview: host==='web'?{status:'unavailable',reason:'web-host',candidate:null,canSelect:false}:previewSelection(tool,candidates,running),
    rendering: ideCli ? 'ide-available-unverified' : 'unavailable',
    cloudRenderer: 'not-configured', credentialsRequiredForSource: false };
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length && !(args.length === 2 && args[0] === '--host')) throw new Error('usage: node environment.js [--host web|desktop|auto]');
    console.log(JSON.stringify(detect(args[1])));
  } catch (e) { console.error('ENVIRONMENT_FAIL ' + e.message); process.exitCode = 1; }
}
module.exports = { detect, runningTools, chooseTool, previewSelection, windowsDiscovery, windowsCandidates, automationSdk };
