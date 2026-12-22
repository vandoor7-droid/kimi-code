/** Run the selected Node's npm CLI; never borrow an unrelated PATH wrapper. */
import fs from 'node:fs';
import path from 'node:path';

export function npmCommand(args, {execPath=process.execPath, platform=process.platform, exists=fs.existsSync}={}) {
  const paths=platform==='win32'?path.win32:path;
  const bin=paths.dirname(execPath);
  const bases=[paths.join(bin,'node_modules','npm','bin'),paths.join(bin,'..','lib','node_modules','npm','bin')];
  const base=bases.find(dir=>['npm-cli.js','npx-cli.js'].every(name=>exists(paths.join(dir,name))));
  if(!base)throw Error('NODE_RUNTIME_TOOLCHAIN_INCOMPLETE: selected Node lacks npm/npx; retry through the shared runtime launcher with --with-npm');
  return {file:execPath,args:[paths.join(base,'npm-cli.js'),...args],options:{windowsHide:true}};
}
