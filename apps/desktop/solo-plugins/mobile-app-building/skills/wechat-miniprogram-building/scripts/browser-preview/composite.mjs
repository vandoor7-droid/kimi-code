import jpeg from 'jpeg-js';

function simulatorPixels(shellJpeg,sim,shellViewport){
  let shell=jpeg.decode(shellJpeg,{maxResolutionInMP:shellViewport?16:4,maxMemoryUsageInMB:shellViewport?128:64});
  if(shellViewport){
    const {width,height}=shellViewport;
    if(!(width>0&&height>0)||Math.abs((shell.width/shell.height)/(width/height)-1)>.02)
      throw Error('IDE screenshot viewport unavailable');
    const sx=shell.width/width,sy=shell.height/height;
    const left=Math.round(sim.x*sx),top=Math.round(sim.y*sy);
    const right=Math.round((sim.x+sim.width)*sx),bottom=Math.round((sim.y+sim.height)*sy);
    if(left<0||top<0||right>shell.width||bottom>shell.height||right<=left||bottom<=top)
      throw Error('Simulator screenshot geometry unavailable');
    const data=Buffer.alloc((right-left)*(bottom-top)*4);
    for(let y=top;y<bottom;y++)data.set(shell.data.subarray((y*shell.width+left)*4,(y*shell.width+right)*4),(y-top)*(right-left)*4);
    shell={width:right-left,height:bottom-top,data};
  }
  return shell;
}

// Preserve the actual host compositor, including guest and host UI layers.
export function cropSimulator(shellJpeg,sim,shellViewport){
  if(!shellViewport)throw Error('IDE screenshot viewport unavailable');
  return jpeg.encode(simulatorPixels(shellJpeg,sim,shellViewport),65).data;
}
