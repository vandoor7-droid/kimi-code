#!/usr/bin/env node
import {recheckPreview} from './preview-qualification.mjs';
const args=process.argv.slice(2);
if(args.length!==2||args[0]!=='--receipt'){
  console.error('usage: recheck-preview --receipt <receipt.json>');process.exitCode=1;
}else console.log(`PREVIEW_ENDPOINT ${JSON.stringify(await recheckPreview(args[1]))}`);
