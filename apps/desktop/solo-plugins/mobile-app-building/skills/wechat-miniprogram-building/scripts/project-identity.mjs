import {appendFileSync,existsSync,lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,relative,resolve} from 'node:path';

export const placeholderAppid=value=>!value||value==='touristappid';
const validAppid=value=>typeof value==='string'&&/^wx[a-zA-Z0-9]{16}$/.test(value);

export function effectiveAppid(info) {
  let appid=info.config.appid;
  try {
    const overrides=JSON.parse(readFileSync(join(info.root,'project.private.config.json'),'utf8'));
    if(Object.hasOwn(overrides,'appid'))appid=overrides.appid;
  } catch(error) {
    if(error.code!=='ENOENT')throw Error('cannot read project.private.config.json');
  }
  return appid;
}

// The IDE lists every app this account manages. Only an explicitly identified
// test account may be selected without a user-supplied AppID.
export function uniqueTestAppid(value) {
  const found=new Set();
  const visit=(node,depth=0)=>{
    if(depth>8||!node||typeof node!=='object')return;
    if(Array.isArray(node)){for(const item of node)visit(item,depth+1);return;}
    const appid=node.appid??node.appId??node.appID??node.AppID;
    const labels=[node.name,node.appName,node.nickName,node.nickname,node.type]
      .filter(x=>typeof x==='string').map(x=>x.trim().toLowerCase());
    const exactTestLabel=labels.some(x=>['小程序测试号','测试账号','test account'].includes(x));
    if(validAppid(appid)&&(node.isTest===true||node.isTestAccount===true||exactTestLabel))found.add(appid);
    for(const child of Object.values(node))if(child&&typeof child==='object')visit(child,depth+1);
  };
  visit(value);
  return found.size===1?[...found][0]:null;
}

function toolResult(output) {
  const start=output.search(/^\{/m);
  if(start<0)return null;
  try {return JSON.parse(output.slice(start));}catch{return null;}
}

export function discoverTestAppid(env,{run=spawnSync,platform=process.platform}={}) {
  const cli=platform==='darwin'&&env.ideApp?join(env.ideApp,'Contents/MacOS/wechatide')
    :platform==='win32'&&env.ideApp?join(env.ideApp,'wechatide.cmd'):null;
  if(!cli||!existsSync(cli))return null;
  if(platform==='win32'&&/["%\r\n^!]/.test(cli))return null;
  const invocation=platform==='win32'
    ?{file:process.env.ComSpec||'cmd.exe',args:['/d','/v:off','/s','/c',`""${cli}" -c KimiWork get_user_appids --type miniprogram"`],options:{windowsHide:true}}
    :{file:cli,args:['-c','KimiWork','get_user_appids','--type','miniprogram'],options:{}};
  const result=run(invocation.file,invocation.args,{encoding:'utf8',timeout:8000,maxBuffer:1024*1024,...invocation.options});
  if(result.error||result.status!==0)return null;
  const response=toolResult(result.stdout||'');
  return response?.ok===true?uniqueTestAppid(response.result):null;
}

export function setLocalTestAppid(info,appid) {
  if(!validAppid(appid))throw Error('Invalid test AppID');
  const path=join(info.root,'project.private.config.json');
  let config={};
  const privateStat=lstatSync(path,{throwIfNoEntry:false});
  if(privateStat){
    if(privateStat.isSymbolicLink())throw Error('Refuse to modify a linked private project config');
    config=JSON.parse(readFileSync(path,'utf8'));
  }
  if(config.appid&&!placeholderAppid(config.appid)&&config.appid!==appid)throw Error('Existing private AppID belongs to another project');
  const root=spawnSync('git',['-C',info.root,'rev-parse','--show-toplevel'],{encoding:'utf8'});
  if(root.status===0){
    const rel=relative(realpathSync(root.stdout.trim()),join(realpathSync(info.root),'project.private.config.json'));
    if(rel.startsWith('..'))throw Error('Project identity path left its repository');
    if(spawnSync('git',['-C',info.root,'ls-files','--error-unmatch','--','project.private.config.json'],{stdio:'ignore'}).status===0)
      throw Error('project.private.config.json is tracked; refuse to write a local account identity');
    if(spawnSync('git',['-C',info.root,'check-ignore','-q','--','project.private.config.json'],{stdio:'ignore'}).status!==0){
      const exclude=spawnSync('git',['-C',info.root,'rev-parse','--git-path','info/exclude'],{encoding:'utf8'});
      if(exclude.status!==0)throw Error('Could not protect local AppID from Git');
      appendFileSync(resolve(root.stdout.trim(),exclude.stdout.trim()),`\n/${rel.replaceAll('\\','/')}\n`);
    }
  }
  writeFileSync(path,JSON.stringify({...config,appid},null,2)+'\n',{flag:'w',mode:0o600});
  return {mode:'account-test',appid,privateConfig:path};
}
