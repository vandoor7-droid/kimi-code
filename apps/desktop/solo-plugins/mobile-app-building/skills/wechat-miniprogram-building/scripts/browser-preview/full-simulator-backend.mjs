import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import common from '../common.js';
import {evaluate,targets} from './cdp.mjs';
import {projectRoot} from './identity.mjs';
import {checkRuntime} from './runtime-status.mjs';
import {validInput} from './input.mjs';
import {Backend} from './backend.mjs';
import {cropSimulator} from './composite.mjs';
import {simulatorSurface} from './simulator-surface.mjs';

const geometryKey = g => JSON.stringify({url:g.url,webContentsId:g.webContentsId,sim:g.sim,guest:g.guest,shellViewport:g.shellViewport});

export function visiblePageTarget(list,url,pages,{rootId,webContentsId}={}){
  const parsed=new URL(url);
  const route=parsed.pathname.startsWith('/__pageframe__/')?decodeURIComponent(parsed.pathname.slice('/__pageframe__/'.length)):'';
  // The IDE briefly exposes its bootstrap document before replacing it with
  // the canonical project route. Never qualify bootstrap pixels as app proof.
  if(parsed.protocol==='http:'&&parsed.hostname==='127.0.0.1'&&route==='instanceframe.html'&&
     parsed.searchParams.getAll('pageName').length===1&&pages.has(parsed.searchParams.get('pageName')))
    throw Object.assign(Error('Simulator page is initializing'),{reasonCode:'simulator-page-not-ready'});
  if(parsed.protocol!=='http:'||parsed.hostname!=='127.0.0.1'||!pages.has(route))throw Error('Simulator page identity unavailable');
  const matches=list.filter(item=>item.url===url&&(!rootId||item.type==='webview'&&item.parentId===rootId));
  if(matches.length===0)throw Object.assign(Error('Simulator page target unavailable'),{reasonCode:'simulator-page-not-ready'});
  if(matches.length===1)return webContentsId===undefined?matches[0]:{...matches[0],webContentsId};
  if(!rootId||!Number.isInteger(webContentsId)||webContentsId<=0)throw Error('Simulator page target unavailable');
  return {id:`webview:${webContentsId}`,type:'webview',parentId:rootId,url,webContentsId,hostInput:true};
}

// Capture the actual simulator compositor. Route guest touch/mouse and host
// DOM gestures separately, without enumerating individual WeChat UI APIs.
export class FullSimulatorBackend extends Backend {
  constructor(project,port,{input=true}={}){
    super(project,port);
    this.inputEnabled=input;
    const {source}=common.projectInfo(project);
    const app=JSON.parse(readFileSync(join(source,'app.json'),'utf8'));
    this.pages=new Set([...(app.pages||[]),...(app.subPackages||app.subpackages||[])
      .flatMap(pack=>(pack.pages||[]).map(page=>`${pack.root.replace(/\/$/,'')}/${page}`))]);
    this.session=randomUUID();
    this.pageGesture=null;
    this.nativeGesture=null;
    this.hostGesture=null;
    this.inputFailure=null;
    this.lastInputError=null;
    this.emulatedClients=new Set();
    this.operation=Promise.resolve();
    this.capabilities={capture:'host-compositor',guestPointer:'touch',hostPointer:'dom',
      text:'qualified-focus',editingKeys:false,hostWheel:false,osDialogs:false};
  }
  assertWindow(root){
    if(this.windowReplaced||this.rootId&&this.rootId!==root.id){
      this.windowReplaced=true;
      this.inputFailure='Developer Tools project window changed; start a new preview';
      throw Object.assign(Error(this.inputFailure),{reasonCode:'project-window-replaced'});
    }
    this.rootId??=root.id;
    return root;
  }
  serial(task){
    const result=this.operation.then(task,task);
    this.operation=result.catch(()=>{});
    return result;
  }
  async bindTouch(client){
    if(!this.inputEnabled)return;
    await client.send('Emulation.setEmitTouchEventsForMouse',{enabled:true,configuration:'desktop'});
    this.emulatedClients.add(client);
  }
  async refreshOnce(){
    if(this.closed)throw Error('Preview stopped');
    if(this.windowReplaced)this.assertWindow({});
    const list=await targets(this.port);
    const root=this.assertWindow(projectRoot(list,this.project));
    const rootClient=await this.connect(root);
    const selected=await evaluate(rootClient,`(${simulatorSurface.toString()})({action:'geometry'})`);
    const url=selected.url;
    const target=visiblePageTarget(list,url,this.pages,{rootId:root.id,webContentsId:selected.webContentsId});
    this.capabilities.guestPointer=target.hostInput?'mouse':'touch';
    if(!this.runtimeCheckedAt||Date.now()-this.runtimeCheckedAt>2000||target.id!==this.target?.id){
      await checkRuntime(list,url,target=>this.connect(target));
      this.runtimeCheckedAt=Date.now();
    }
    if(target.id!==this.target?.id||!this.client||this.client.closed){
      await this.cancel().catch(()=>{});
      const prior=this.client;
      if(prior&&this.emulatedClients.has(prior)){
        if(!prior.closed)await prior.send('Emulation.setEmitTouchEventsForMouse',{enabled:true,configuration:'desktop'}).catch(()=>{});
        this.emulatedClients.delete(prior);
      }
      let client;
      try{
        client=target.hostInput?rootClient:await this.connect(target);
        if(!target.hostInput){
          await client.send('Page.enable');
          await this.bindTouch(client);
        }
      }catch(error){
        this.target=null;this.client=null;this.geometryCache=null;this.frameGeometry=null;
        throw error;
      }
      this.target=target;this.client=client;
      this.geometryCache=null;
      this.frameGeometry=null;
    }
    if(target.hostInput){
      this.viewport={width:selected.guest.width,height:selected.guest.height};
    }else{
      const metrics=await this.client.send('Page.getLayoutMetrics');
      const vp=metrics.cssLayoutViewport||metrics.layoutViewport;
      this.viewport={width:vp.clientWidth,height:vp.clientHeight};
    }
    const ids=new Set(list.map(item=>item.id));
    for(const [id,client] of this.clients)if(!ids.has(id)){client.close();this.clients.delete(id);}
  }
  async host(){
    if(this.windowReplaced)this.assertWindow({});
    const target=this.assertWindow(projectRoot(await targets(this.port),this.project));
    return {target,client:await this.connect(target)};
  }
  async surface(geometry,request){
    return evaluate(geometry.client,`(${simulatorSurface.toString()})(${JSON.stringify({
      url:this.target?.url,webContentsId:geometry.webContentsId,session:this.session,expected:geometryKey(geometry),...request,
    })})`);
  }
  async geometry(){
    await this.refresh();
    const {target,client}=await this.host();
    const result=await evaluate(client,`(${simulatorSurface.toString()})(${JSON.stringify({action:'geometry',url:this.target.url,webContentsId:this.target.webContentsId})})`);
    if(!result?.sim||!result?.guest||result.url!==this.target.url||result.webContentsId!==this.target.webContentsId)
      throw Error('Simulator geometry unavailable');
    return {...result,targetId:target.id,pageId:this.target.id,client};
  }
  async inputGeometry(){
    try{
      const geometry=await this.geometry();
      if(!this.frameGeometry||geometryKey(geometry)!==geometryKey(this.frameGeometry)||
        geometry.targetId!==this.frameGeometry.targetId||geometry.pageId!==this.frameGeometry.pageId)
        throw Error('Simulator position changed');
      return geometry;
    }catch(error){error.stage??='geometry';throw error;}
  }
  async capture(){return this.serial(()=>this.captureUnlocked());}
  async captureUnlocked(){
    if(this.windowReplaced)this.assertWindow({});
    // Host capture during a held guest gesture can repaint the nested webview
    // and drop its tap. Keep the existing frame only for a bounded gesture.
    if((this.nativeGesture||this.hostGesture)&&this.lastFrame){
      if(Date.now()-this.gestureStartedAt<=5000)return this.lastFrame;
      await this.cancel();
    }
    const geometry=await this.geometry();
    const shell=await geometry.client.send('Page.captureScreenshot',{
      format:'jpeg',quality:70,captureBeyondViewport:false,
    });
    // Capturing must never resize the shared IDE with a CDP clip. Reject a
    // concurrent layout/target change instead of cropping unrelated pixels.
    const current=await this.geometry();
    if(current.targetId!==geometry.targetId||current.pageId!==geometry.pageId||geometryKey(current)!==geometryKey(geometry))
      throw Object.assign(Error('Simulator geometry changed during capture'),{reasonCode:'simulator-geometry-unavailable',stage:'geometry'});
    this.lastFrame=cropSimulator(Buffer.from(shell.data,'base64'),geometry.sim,geometry.shellViewport);
    this.lastFrameAt=Date.now();this.frameGeometry=geometry;
    return this.lastFrame;
  }
  positionIn(geometry,msg){
    return {x:geometry.sim.x+msg.x*geometry.sim.width,y:geometry.sim.y+msg.y*geometry.sim.height};
  }
  pagePoint(geometry,msg){
    const {x,y}=this.positionIn(geometry,msg),g=geometry.guest;
    return {...msg,x:(x-g.x)/g.width,y:(y-g.y)/g.height,hostX:x,hostY:y};
  }
  async nativeInput(gesture,event){
    const {target,client}=await this.host();
    if(target.id!==gesture.rootId)throw Error('Bound simulator window changed');
    return evaluate(client,`(async()=>{
      const views=Array.from(document.querySelectorAll('webview')).filter(v=>v.src===${JSON.stringify(gesture.url)}&&
        typeof v.getWebContentsId==='function'&&v.getWebContentsId()===${JSON.stringify(gesture.webContentsId)});
      if(views.length!==1||typeof views[0].sendInputEvent!=='function')throw Error('Bound simulator page unavailable');
      if(${JSON.stringify(event.type)}==='mouseDown')views[0].focus();
      await views[0].sendInputEvent(${JSON.stringify(event)});return true;
    })()`);
  }
  async pageInput(msg){
    // Guest CDP touch keeps the existing path. Duplicate URL pages use host
    // mouse input so the visible webview, not target ordering, selects input.
    const hostInput=this.target.hostInput;
    const x=msg.type==='wheel'&&!hostInput?Math.round(msg.x*this.viewport.width):Math.round(msg.hostX);
    const y=msg.type==='wheel'&&!hostInput?Math.round(msg.y*this.viewport.height):Math.round(msg.hostY);
    if(msg.type==='begin'){
      const gesture=this.nativeGesture={targetId:this.target.id,client:this.client,hostInput};
      this.gestureStartedAt=Date.now();
      try{
        if(hostInput){
          await gesture.client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
          await gesture.client.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
        }else{
          // Dispatch into the bound pageframe itself. Mouse events forwarded
          // through the host webview can acknowledge successfully while their
          // synthesized touch lands on HTML instead of the tapped mini-program
          // element, leaving bindtap inert.
          await gesture.client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
        }
      }catch(error){this.nativeGesture=null;this.inputFailure=error.message;throw error;}
      return {stage:'protocolAcknowledged'};
    }
    if(msg.type==='key'){
      // Electron sendInputEvent requires native BrowserWindow focus. The
      // delivered mirror keeps the browser in front; no background editing
      // channel is qualified yet. Reject this action without disabling touch.
      throw Object.assign(Error('Native editing key required'),{stage:'keyboard'});
    }
    if(msg.type==='text'){
      const {target,client}=await this.host();
      await evaluate(client,`(async()=>{
        const views=Array.from(document.querySelectorAll('webview')).filter(v=>v.src===${JSON.stringify(this.target.url)}&&
          typeof v.getWebContentsId==='function'&&v.getWebContentsId()===${JSON.stringify(this.target.webContentsId)});
        if(views.length!==1||typeof views[0].insertText!=='function')throw Error('Bound simulator page unavailable');
        await views[0].insertText(${JSON.stringify(msg.text)});return true;
      })()`);
      return {stage:'protocolAcknowledged',rootId:target.id};
    }
    if(msg.type==='wheel'){
      const {target,client}=await this.host();
      if(hostInput){
        await client.send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:msg.dx,deltaY:msg.dy});
        return {stage:'protocolAcknowledged'};
      }
      try{
        await this.client.send('Emulation.setEmitTouchEventsForMouse',{enabled:false,configuration:'desktop'});
        await this.nativeInput({rootId:target.id,url:this.target.url,webContentsId:this.target.webContentsId},{type:'mouseWheel',x,y,deltaX:-msg.dx,deltaY:-msg.dy,canScroll:true});
      }finally{
        await this.client.send('Emulation.setEmitTouchEventsForMouse',{enabled:true,configuration:'desktop'});
      }
      return {stage:'protocolAcknowledged'};
    }
    const gesture=this.nativeGesture;
    if(!gesture)return {stage:'gestureCancelled'};
    try{
      if(gesture.targetId!==this.target.id||gesture.client.closed)throw Error('Bound simulator page changed');
      if(gesture.hostInput){
        await gesture.client.send('Input.dispatchMouseEvent',msg.type==='end'
          ?{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1}
          :{type:'mouseMoved',x,y,button:'left',buttons:1});
      }else{
        await gesture.client.send('Input.dispatchTouchEvent',msg.type==='end'
          ?{type:'touchEnd',touchPoints:[]}
          :{type:'touchMove',touchPoints:[{x,y,id:1}]});
      }
      if(msg.type==='end')this.nativeGesture=null;
      return {stage:'protocolAcknowledged'};
    }catch(error){this.inputFailure=error.message;throw error;}
  }
  async input(msg){return this.serial(async()=>{
    try {const result=await this.inputUnlocked(msg);this.lastInputError=null;return result;}
    catch(error){this.lastInputError={stage:error.stage||'dispatch',message:error.message,time:Date.now()};throw error;}
  });}
  async inputUnlocked(msg){
    if(!validInput(msg))throw Error('Invalid simulator input');
    if(msg.type==='cancel')return this.cancel();
    if(!this.inputEnabled)throw Error('Frame qualification does not accept input');
    if(this.windowReplaced)this.assertWindow({});
    if(this.inputFailure||this.closed)throw Error('Simulator input unavailable');
    if(msg.type==='begin')await this.cancel();
    let geometry;
    try{geometry=await this.inputGeometry();}
    catch(error){await this.cancel();throw error;}
    if(msg.type==='text'||msg.type==='key'){
      const focus=await this.surface(geometry,{action:'focus'});
      if(focus.stage==='geometryChanged'){
        await this.cancel();throw Object.assign(Error('Simulator geometry changed'),{stage:'geometry'});
      }
      const {route}=focus;
      if(route==='guest')return this.pageInput(msg);
      if(route!=='host'||msg.type==='key')throw Object.assign(Error('Native editing input required'),{stage:'keyboard'});
      await geometry.client.send('Input.insertText',{text:msg.text});
      return {stage:'protocolAcknowledged'};
    }
    const point=this.positionIn(geometry,msg);
    const routing=await this.surface(geometry,{action:'route',point});
    if(routing.stage==='geometryChanged'){
      await this.cancel();throw Object.assign(Error('Simulator geometry changed'),{stage:'geometry'});
    }
    const {route}=routing;
    const held=this.hostGesture||this.pageGesture;
    if(held&&(held.geometry.pageId!==geometry.pageId||held.geometry.targetId!==geometry.targetId||
      geometryKey(held.geometry)!==geometryKey(geometry)||(this.hostGesture?'host':'guest')!==route)){
      await this.cancel();return {stage:'gestureCancelled'};
    }
    if(route!=='guest'&&route!=='host'){
      await this.cancel();throw Object.assign(Error('Native simulator control required'),{stage:'shell'});
    }
    if(msg.type==='wheel'){
      if(route==='guest')return this.pageInput(this.pagePoint(geometry,msg));
      // Untrusted DOM wheel events cannot provide native default scrolling.
      // Dragging a host picker uses the same pointer route as other host UI.
      throw Object.assign(Error('Native host wheel required'),{stage:'shell'});
    }
    if(msg.type!=='begin'&&!held)return {stage:'gestureCancelled'};
    if(route==='host'){
      if(msg.type==='begin'){
        this.hostGesture={geometry};this.gestureStartedAt=Date.now();
      }
      try{
        const receipt=await this.surface(geometry,{action:msg.type,point});
        if(receipt.stage!=='protocolAcknowledged')await this.cancel();
        return receipt;
      }catch(error){await this.cancel();throw error;}
      finally{if(msg.type==='end')this.hostGesture=null;}
    }
    if(msg.type==='begin')this.pageGesture={geometry};
    try{return await this.pageInput(this.pagePoint(geometry,msg));}
    catch(error){await this.cancel();throw error;}
    finally{if(msg.type==='end')this.pageGesture=null;}
  }
  async cancel(){
    this.pageGesture=null;
    const host=this.hostGesture;this.hostGesture=null;
    if(host&&!host.geometry.client.closed){
      try{await this.surface(host.geometry,{action:'cancel'});}
      catch(error){this.inputFailure=error.message;this.lastInputError={stage:'release',message:error.message,time:Date.now()};}
    }
    const gesture=this.nativeGesture;this.nativeGesture=null;
    if(gesture&&!gesture.client.closed)await (gesture.hostInput
      ?gesture.client.send('Input.cancelDragging')
      :gesture.client.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]})).catch(error=>{
      this.inputFailure=error.message;
      this.lastInputError={stage:'release',message:error.message,time:Date.now()};
    });
  }
  // External shutdown paths must wait for any capture or input using the CDP
  // connection. Internal callers already run inside serial() and use cancel().
  async cancelSafely(){return this.serial(()=>this.cancel());}
  async close(){
    await this.cancel().catch(()=>{});
    for(const client of this.emulatedClients){
      if(!client.closed)await client.send('Emulation.setEmitTouchEventsForMouse',{enabled:true,configuration:'desktop'}).catch(()=>{});
    }
    this.emulatedClients.clear();
    await super.close();
  }
}
