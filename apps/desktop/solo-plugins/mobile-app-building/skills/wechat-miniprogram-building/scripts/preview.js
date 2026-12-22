#!/usr/bin/env node
// Usage: node preview.js <project-dir> --key <external-key> --out <external-qr.jpg>
// Optional: --appid, --desc, --robot. Flags > WX_APPID/WX_PRIVATE_KEY > project appid.
const fs = require('fs');
const { projectInfo, loadCI, outputPath, ignores, options, inside } = require('./common');
const usage='usage: node preview.js <project-dir> --key <external-key> --out <external-qr.jpg> [--appid wx...] [--desc text] [--robot 1-30]';
if(process.argv.length===3&&['--help','-h'].includes(process.argv[2])) {console.log(usage);process.exit(0);}
function explain(error) {
  const msg = String(error.message || error);
  if (/-10008|invalid ip/i.test(msg)) return 'Exit IP is not authorized; configure a fixed egress/proxy and add it to the WeChat IP allowlist. Never auto-disable the allowlist.';
  if (/41001|access_token missing/i.test(msg)) return 'Authentication failed; verify the appid, the account that owns the key, and upload permission. Keep error code 41001.';
  if (/game.json|800059/i.test(msg)) return 'Check the account type and project type: this script supports mini programs only.';
  return msg.slice(0, 400);
}
(async () => {
  let out;
  try {
    if(!process.argv[2]||process.argv[2].startsWith('-'))throw Error(usage);
    const { root, config } = projectInfo(process.argv[2]);
    const opts = options(process.argv.slice(3), ['--appid', '--key', '--out', '--desc', '--robot']);
    const appid = opts['--appid'] || process.env.WX_APPID || config.appid;
    const key = opts['--key'] || process.env.WX_PRIVATE_KEY;
    if (!/^wx[0-9a-f]{16}$/i.test(appid || '') || !key) {
      throw new Error('WeChat preview requires a real appid and a code upload key; credential-free source development/compile can continue.');
    }
    const privateKeyPath = fs.realpathSync(key);
    if (!fs.statSync(privateKeyPath).isFile() || inside(root, privateKeyPath)) {
      throw new Error('the upload key must be a file outside the project directory');
    }
    if (config.appid && config.appid !== 'touristappid' && config.appid !== appid) {
      throw new Error('the specified appid differs from the existing project; confirm the target account, then update the config explicitly');
    }
    const robot = Number(opts['--robot'] || 1);
    if (!Number.isInteger(robot) || robot < 1 || robot > 30) throw new Error('robot must be an integer between 1 and 30');
    const ci = loadCI();
    out = outputPath(opts['--out'], root);
    const project = new ci.Project({ appid, type: 'miniProgram', projectPath: root, privateKeyPath, ignores });
    await ci.preview({ project, robot, desc: opts['--desc'] || 'preview', qrcodeFormat: 'image',
      qrcodeOutputDest: out, setting: { useProjectConfig: true } });
    if (!fs.existsSync(out) || !fs.statSync(out).size) throw new Error('WeChat did not return a QR code file');
    console.log('PREVIEW_OK ' + JSON.stringify({ qr: out, appid, robot, rendering: 'unverified', published: false }));
    process.exit(0);
  } catch (e) {
    if (out) fs.rmSync(out, { force: true });
    console.error('PREVIEW_FAIL ' + explain(e));
    process.exit(1);
  }
})();
