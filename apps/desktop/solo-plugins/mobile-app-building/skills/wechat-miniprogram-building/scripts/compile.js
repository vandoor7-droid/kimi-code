#!/usr/bin/env node
// Usage: node compile.js <project-dir> <output.zip>
const fs = require('fs');
const crypto = require('crypto');
const { projectInfo, loadCI, outputPath, ignores } = require('./common');
(async () => {
  let out, temporary;
  try {
    if (process.argv.length !== 4) throw new Error('usage: node compile.js <project-dir> <output.zip>');
    const { root } = projectInfo(process.argv[2]);
    const ci = loadCI();
    out = outputPath(process.argv[3], root);
    temporary = `${out}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    // Ephemeral constructor placeholder; never persisted or used for preview/upload.
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const project = new ci.Project({
      appid: 'touristappid', type: 'miniProgram', projectPath: root, privateKey, ignores,
      // Undocumented compatibility path, tested and pinned to miniprogram-ci 2.1.31.
      attr: async () => ci.DefaultProjectAttr,
    });
    // miniprogram-ci only validates WXML when minifyWXML is set. The zip is
    // a compilation check artifact, not a delivery artifact.
    const result = await ci.getCompiledResult({ project, setting: { useProjectConfig: true, minifyWXML: true } }, temporary);
    if (!fs.existsSync(temporary) || !fs.statSync(temporary).size) throw new Error('compiler did not produce a code package');
    fs.renameSync(temporary, out);
    console.log('COMPILE_OK ' + JSON.stringify({ zip: out, files: Object.keys(result || {}).length,
      rendering: 'unverified', deployable: false }));
    process.exit(0); // CI compiler workers may remain alive after completion.
  } catch (e) {
    if (temporary) fs.rmSync(temporary, { force: true });
    console.error('COMPILE_FAIL ' + String(e.message).slice(0, 500));
    process.exit(1);
  }
})();
