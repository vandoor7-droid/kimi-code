import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { InputQueue } from './input.mjs';
import jpeg from 'jpeg-js';

function validateEnvelope(frame) {
  if(!Buffer.isBuffer(frame)||frame.length<64||frame.length>8*1024*1024||frame.readUInt16BE(0)!==0xffd8||frame.readUInt16BE(frame.length-2)!==0xffd9)throw Error('Simulator frame unavailable');
  return frame;
}
function validateFrame(frame) {
  validateEnvelope(frame);
  try {jpeg.decode(frame,{maxResolutionInMP:4,maxMemoryUsageInMB:64,tolerantDecoding:false});}
  catch {throw Error('Simulator frame unavailable');}
  return frame;
}

const stages=new Set(['geometry','geometry-viewport','tab','shell','keyboard','dispatch','release']);
function safeInputError(error,permanent=false) {
  const stage=stages.has(error?.stage)?error.stage:'dispatch';
  const messages={
    geometry:'Simulator position changed; try again',
    'geometry-viewport':'Simulator viewport is still resizing; try again',
    tab:'Simulator tab changed; try again',
    shell:'This simulator control requires native Developer Tools; the page preview remains available',
    keyboard:'This input needs a visible editable field or native Developer Tools; pointer input remains available',
    dispatch:'Simulator input was not accepted; use native Developer Tools if it persists',
    release:'Simulator gesture could not be released; use native Developer Tools',
  };
  return {stage,error:messages[stage],permanent};
}

// Distinguish unavailable native UI from transport loss. Reconnecting cannot
// repair an unsupported/obscured IDE layer or rebind a replaced project window.
export function previewAction(reasonCode,ready=true) {
  if(['simulator-obscured','simulator-offscreen','rendering-unverified'].includes(reasonCode))
    return {state:'native-ui-required',reconnectAvailable:false,nextAction:'native-tools-or-deliver-gap'};
  if(reasonCode==='input-unavailable')
    return {state:'input-unavailable',reconnectAvailable:false,nextAction:'native-tools-or-deliver-gap'};
  if(reasonCode==='project-window-replaced')
    return {state:'target-changed',reconnectAvailable:false,nextAction:'verify-native-project'};
  if(reasonCode==='simulator-runtime-error')
    return {state:'runtime-error',reconnectAvailable:false,nextAction:'inspect-project-logs'};
  return {state:ready?'live':'transport-disconnected',reconnectAvailable:true,nextAction:ready?'verify-interaction':'reconnect-once-or-native'};
}
function captureReason(failure) {
  if(['project-window-replaced','simulator-offscreen','simulator-obscured'].includes(failure?.reasonCode))return failure.reasonCode;
  if(/Simulator (?:tabBar )?obscured/.test(failure?.message||''))return 'simulator-obscured';
  if(failure?.stage==='runtime')return 'simulator-runtime-error';
  if(failure?.stage==='rendering-unverified')return 'rendering-unverified';
  return null;
}
const captureMessages={
  'project-window-replaced':'Developer Tools project window changed; verify the native project',
  'simulator-offscreen':'Simulator is outside the visible IDE window; inspect native Developer Tools',
  'simulator-obscured':'This IDE layer requires native Developer Tools interaction',
  'simulator-runtime-error':'Developer Tools logic layer failed to start',
  'rendering-unverified':'Simulator rendering unverified; use native Developer Tools',
};

export async function serve(backend,{onUnavailable=async()=>{},onRebind}={}) {
  const prefix = `/p/${randomBytes(24).toString('base64url')}/`;
  const viewers = new Set(), queues = new Set(); let latest=validateFrame(await backend.capture()), frameAt=Date.now(), stopped=false, error=null, reasonCode=null, transient=null, pumping=null, owner=null, ownerQueue=null, handoff=Promise.resolve(), closing=null;
  const html=readFileSync(new URL('./viewer.html',import.meta.url));
  let unavailableAt=null,nativeFallbackRequested=false,nativeFallbackPending=false,ownerActiveAt=0;
  let rebinding=false,rebindFailed=false;
  const rebindAttempted=new WeakSet();
  const fresh=()=>Boolean(latest && Date.now()-frameAt<3000 && !error);
  const rejectedInput=failure=>{
    const reason=captureReason(failure);
    if(!reason)return {ok:false,...safeInputError(failure,Boolean(backend.inputFailure)),
      ...(backend.inputFailure?previewAction('input-unavailable',false):{})};
    reasonCode=reason;error=captureMessages[reason];latest=null;transient=null;
    return {ok:false,...safeInputError(failure,true),error,reasonCode,...previewAction(reasonCode,false)};
  };
  const server=http.createServer((req,res)=>{
    if (req.method !== 'GET' || !req.url.startsWith(prefix)) { res.writeHead(404).end(); return; }
    if(stopped){res.writeHead(503).end();return;}
    res.setHeader('Cache-Control','no-store'); res.setHeader('Referrer-Policy','no-referrer');
    const route=req.url.slice(prefix.length).split('?')[0];
    if (route === '') { res.setHeader('Content-Type','text/html;charset=utf-8'); res.end(html); }
    else if(route==='health') { const ready=fresh();res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({ready,inputReady:ready&&!backend.inputFailure&&!transient,error:reasonCode?error:backend.inputFailure?safeInputError(backend.lastInputError,true).error:transient||error,reasonCode,...previewAction(reasonCode||(backend.inputFailure?'input-unavailable':null),ready&&!backend.inputFailure),nativeUiInput:false,capabilities:backend.capabilities||null,transient:Boolean(transient),lastInputError:backend.lastInputError?safeInputError(backend.lastInputError,Boolean(backend.inputFailure)):null,viewport:backend.viewport})); }
    else if(route==='frame') { if (!fresh()) res.writeHead(503).end(); else {res.setHeader('Content-Type','image/jpeg');res.end(latest);} }
    else if(route==='stream') {
      res.writeHead(200,{'Content-Type':'multipart/x-mixed-replace; boundary=frame'}); res.flushHeaders(); viewers.add(res);
      res.on('close',()=>viewers.delete(res)); res.on('error',()=>viewers.delete(res));
    } else res.writeHead(404).end();
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const origin=`http://127.0.0.1:${server.address().port}`;
  const wss=new WebSocketServer({noServer:true,maxPayload:8192,perMessageDeflate:false});
  server.on('upgrade',(req,socket,head)=>{
    if (stopped||req.url!==prefix+'input'||req.headers.origin!==origin||req.headers.host!==new URL(origin).host) {socket.destroy();return;}
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
  });
  wss.on('connection',ws=>{
    ws.on('error',()=>{});
    // A delivery-card click can open the same URL while the agent's validation
    // tab is still connected. Let the newest tab take over only after the old
    // queue releases any held gesture, so the two views cannot inject together.
    handoff=handoff.then(async()=>{
      if(stopped||rebinding||ws.readyState!==1){if(ws.readyState===1)ws.close(1013,'Preview unavailable');return;}
      if(owner){
        const previous=owner, previousQueue=ownerQueue;
        previous.close(1012,'Preview opened in another tab');
        await previousQueue.close().catch(()=>{});
        queues.delete(previousQueue);
        if(owner===previous){owner=null;ownerQueue=null;}
      }
      if(stopped||rebinding||ws.readyState!==1){if(ws.readyState===1)ws.close(1013,'Preview unavailable');return;}
      owner=ws;ownerActiveAt=0;const queue=ownerQueue=new InputQueue(backend);queues.add(queue);
      ws.on('message',data=>{
        if(stopped||owner!==ws)return;
        let m;try{m=JSON.parse(data);}catch{ws.close(1003);return;}
        // A stream connection can outlive a hidden tab. Only the current input
        // owner's fresh visible+focused heartbeat permits foreground fallback.
        if(m?.type==='viewer-state'){
          ownerActiveAt=m.active===true?Date.now():0;
          if(m.active!==true)queue.push({type:'cancel'}).catch(()=>{});
          return;
        }
        if(m?.type!=='cancel'&&(!fresh()||backend.inputFailure||transient)){
          const failure=transient?{stage:'geometry',error:transient,permanent:false}
            :!fresh()?{stage:'disconnected',error:error||'Simulator stream unavailable',permanent:true}
            :safeInputError(backend.lastInputError,true);
          ws.send(JSON.stringify({ok:false,...failure,reasonCode,...previewAction(reasonCode||(backend.inputFailure?'input-unavailable':null),false)}));return;
        }
        queue.push(m).then(result=>{if(ws.readyState===1)ws.send(JSON.stringify({ok:true,stage:result?.stage||'dispatched'}));}).catch(failure=>{if(ws.readyState===1)ws.send(JSON.stringify(rejectedInput(failure)));});
      });
      ws.on('close',()=>{queue.close().catch(()=>{}).finally(()=>{queues.delete(queue);if(owner===ws){owner=null;ownerQueue=null;}});});
    }).catch(()=>{if(ws.readyState===1)ws.close(1013,'Preview unavailable');});
  });
  const pump=()=>{
    if(stopped||pumping)return pumping;
    pumping=(async()=>{
    try {
      if(rebindFailed)return;
      // Refresh idle previews before their readiness window expires. Waiting
      // until expiry creates a brief false-disconnected interval on first input.
      if(!viewers.size && latest && !error && Date.now()-frameAt<2000)return;
      const frame=await backend.capture(); if(stopped)return;
      validateEnvelope(frame);
      if(!latest||error)validateFrame(frame);
      latest=frame;frameAt=Date.now();error=null;reasonCode=null;transient=null;
      for(const res of viewers){
        if(res.writableLength>1024*1024){res.destroy();viewers.delete(res);continue;}
        res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);res.write(frame);res.write('\r\n');
      }
    }catch(failure){
      const reason=captureReason(failure);
      const changing=!reason&&(failure?.reasonCode==='simulator-page-not-ready'||failure?.stage?.startsWith('geometry')||/geometry|viewport|page unavailable/i.test(failure?.message||''));
      if(changing&&latest&&Date.now()-frameAt<3000)transient='Simulator geometry changing; waiting for a stable frame';
      else {
        reasonCode=reason;
        error=captureMessages[reasonCode]||'Simulator disconnected';
        transient=null;latest=null;
        await (backend.cancelSafely ? backend.cancelSafely() : backend.cancel()).catch(()=>{});
        if(reason==='project-window-replaced'&&onRebind&&!stopped&&!rebindAttempted.has(backend)){
          rebindAttempted.add(backend);rebinding=true;
          let replacement;
          try{
            // Drain/reject all old-window events before accepting a new target.
            // A socket must reconnect after the new frame; queued input is never
            // replayed against the replacement project window.
            await handoff;
            await Promise.all([...queues].map(queue=>queue.close().catch(()=>{})));
            queues.clear();
            await backend.close();
            if(stopped)return;
            replacement=await onRebind();
            validateFrame(replacement.frame);
            if(stopped){await replacement.backend.close();return;}
            backend=replacement.backend;latest=replacement.frame;frameAt=Date.now();
            error=null;reasonCode=null;transient=null;unavailableAt=null;nativeFallbackRequested=false;
            owner=null;ownerQueue=null;ownerActiveAt=0;
            for(const ws of wss.clients)ws.close(1012,'Project rebound');
          }catch{
            if(replacement)await replacement.backend.close().catch(()=>{});
            // Leave the original failure visible; no repeated rebind loop.
            rebindFailed=true;
          }finally{rebinding=false;}
        }
      }
    }
    })().finally(()=>{pumping=null;});
    return pumping;
  };
  const tick=async()=>{
    await pump();
    const failed=Boolean(error||backend.inputFailure);
    if(!failed){unavailableAt=null;return;}
    unavailableAt??=Date.now();
    const activeOwner=()=>owner?.readyState===1&&ownerActiveAt>0&&Date.now()-ownerActiveAt<2500;
    if(viewers.size&&activeOwner()&&!stopped&&!nativeFallbackRequested&&!nativeFallbackPending&&Date.now()-unavailableAt>=3000){
      nativeFallbackPending=true;
      const requestingOwner=owner;
      try{
        await (backend.cancelSafely?backend.cancelSafely():backend.cancel()).catch(()=>{});
        // A cancelled preparation is not an activation attempt. Recheck both
        // visibility and failure after releasing input, without stealing focus.
        if(!stopped&&viewers.size&&owner===requestingOwner&&activeOwner()&&(error||backend.inputFailure)){
          nativeFallbackRequested=true;
          await onUnavailable().catch(()=>{});
        }
      }finally{nativeFallbackPending=false;}
    }
  };
  await pump(); const timer=setInterval(tick,100);
  return {url:origin+prefix,server,close(){
    if(closing)return closing;
    stopped=true;clearInterval(timer);
    // Close queues synchronously before terminating sockets. Their promises
    // include in-flight input and gesture release; capture may also still own
    // a CDP connection. Both must settle before restoring/closing the backend.
    const pending=[...queues].map(queue=>queue.close().catch(()=>{}));
    if(pumping)pending.push(pumping);
    for(const res of viewers)res.destroy();for(const ws of wss.clients)ws.terminate();wss.close();
    closing=(async()=>{
      await Promise.all(pending);
      try{await backend.close();}
      finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
    })();
    return closing;
  }};
}
