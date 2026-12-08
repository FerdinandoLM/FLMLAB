// Worker di visione: la selezione manuale e la correzione prospettica
// funzionano con JavaScript deterministico; OpenCV viene caricato solo
// se l'utente sceglie il rilevamento automatico.
'use strict';

const images = Object.create(null);
let cvPromise = null;

function ensureOpenCV() {
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('Timeout inizializzazione WebAssembly OpenCV.')); }
    }, 60000);
    try {
      importScripts('../../../../assets/vendor/opencv.js');
      const cv = self.cv;
      if (!cv) throw new Error('OpenCV.js non ha esposto il modulo cv.');
      cv.onAbort = reason => {
        if (!settled) { settled = true; clearTimeout(timer); reject(new Error('OpenCV abort: ' + reason)); }
      };
      const ready = () => {
        if (!settled) {
          if (!cv.Mat || !cv.findContours) { settled = true; clearTimeout(timer); reject(new Error('Runtime OpenCV avviato ma API non disponibili.')); return; }
          settled = true; clearTimeout(timer); resolve(true);
        }
      };
      if (cv.Mat && cv.findContours && cv.calledRun) ready();
      else if (typeof cv.then === 'function') cv.then(ready);
      else {
        const poll = () => {
          if (settled) return;
          if (cv.Mat && cv.findContours) ready();
          else setTimeout(poll, 100);
        };
        poll();
      }
    } catch (err) {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    }
  }).catch(err => { cvPromise = null; throw err; });
  return cvPromise;
}

function storeImage(data) {
  const {side,width,height,buffer}=data;
  images[side]={width,height,data:new Uint8ClampedArray(buffer)};
  return {loaded:true};
}

function sortCorners(points) {
  const center=points.reduce((a,p)=>({x:a.x+p.x/4,y:a.y+p.y/4}),{x:0,y:0});
  const ordered=points.slice().sort((a,b)=>Math.atan2(a.y-center.y,a.x-center.x)-Math.atan2(b.y-center.y,b.x-center.x));
  let idx=0;for(let i=1;i<4;i++)if(ordered[i].x+ordered[i].y<ordered[idx].x+ordered[idx].y)idx=i;
  const r=ordered.slice(idx).concat(ordered.slice(0,idx));
  if((r[1].x-r[0].x)*(r[2].y-r[1].y)-(r[1].y-r[0].y)*(r[2].x-r[1].x)<0)return[r[0],r[3],r[2],r[1]];
  return r;
}

function detect(data) {
  const {side,width,height,buffer}=data,cv=self.cv;
  const source=new cv.Mat(height,width,cv.CV_8UC4);
  source.data.set(new Uint8Array(buffer));
  images[side]={width,height,data:new Uint8ClampedArray(source.data)};
  const scale=Math.min(1,900/Math.max(width,height));
  const w=Math.max(2,Math.round(width*scale)),h=Math.max(2,Math.round(height*scale));
  let small=null,gray=null,blur=null,edges=null,contours=null,hierarchy=null,kernel=null;
  try {
    small=new cv.Mat();cv.resize(source,small,new cv.Size(w,h),0,0,cv.INTER_AREA);
    gray=new cv.Mat();blur=new cv.Mat();edges=new cv.Mat();
    cv.cvtColor(small,gray,cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray,blur,new cv.Size(5,5),0,0,cv.BORDER_DEFAULT);
    cv.Canny(blur,edges,45,140);
    kernel=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(3,3));cv.dilate(edges,edges,kernel);
    contours=new cv.MatVector();hierarchy=new cv.Mat();
    cv.findContours(edges,contours,hierarchy,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
    const candidates=[],minArea=w*h*.018;
    for(let i=0;i<contours.size();i++){
      const cnt=contours.get(i),area=Math.abs(cv.contourArea(cnt));
      if(area>=minArea&&area<w*h*.96)candidates.push({cnt,area});else cnt.delete();
    }
    candidates.sort((a,b)=>b.area-a.area);
    let best=null,bestScore=0;
    for(let i=0;i<candidates.length;i++){
      const {cnt,area}=candidates[i];
      if(i>=80){cnt.delete();continue;}
      const approx=new cv.Mat();
      try {
        cv.approxPolyDP(cnt,approx,.02*cv.arcLength(cnt,true),true);
        if(approx.rows===4&&cv.isContourConvex(approx)){
          const ratio=area/(w*h);
          if(ratio>.018&&ratio<.96){
            const pts=[];for(let j=0;j<4;j++)pts.push({x:approx.intAt(j,0),y:approx.intAt(j,1)});
            const q=sortCorners(pts);
            const qw=(Math.hypot(q[1].x-q[0].x,q[1].y-q[0].y)+Math.hypot(q[2].x-q[3].x,q[2].y-q[3].y))/2;
            const qh=(Math.hypot(q[3].x-q[0].x,q[3].y-q[0].y)+Math.hypot(q[2].x-q[1].x,q[2].y-q[1].y))/2;
            const ar=Math.max(qw,qh)/Math.max(1,Math.min(qw,qh));
            if(ar>=1.15&&ar<=2.35){const score=area*(1-Math.abs(ar-1.586)*.12);if(score>bestScore){bestScore=score;best=q;}}
          }
        }
      } finally {approx.delete();cnt.delete();}
    }
    if(best)best=best.map(p=>({x:p.x/scale,y:p.y/scale}));
    return {points:best};
  } finally { [source,small,gray,blur,edges,contours,hierarchy,kernel].forEach(m=>{if(m)m.delete();}); }
}

function solveLinear8(A,b) {
  for(let col=0;col<8;col++){
    let pivot=col;
    for(let row=col+1;row<8;row++)if(Math.abs(A[row][col])>Math.abs(A[pivot][col]))pivot=row;
    if(Math.abs(A[pivot][col])<1e-10)throw new Error('I quattro punti non definiscono una prospettiva valida.');
    [A[col],A[pivot]]=[A[pivot],A[col]];[b[col],b[pivot]]=[b[pivot],b[col]];
    const div=A[col][col];for(let j=col;j<8;j++)A[col][j]/=div;b[col]/=div;
    for(let row=0;row<8;row++)if(row!==col){const f=A[row][col];if(!f)continue;for(let j=col;j<8;j++)A[row][j]-=f*A[col][j];b[row]-=f*b[col];}
  }
  return b;
}
function homographyFromDestinationToSource(points,outW,outH) {
  const dest=[[0,0],[outW-1,0],[outW-1,outH-1],[0,outH-1]];
  const A=[],b=[];
  for(let i=0;i<4;i++){
    const [x,y]=dest[i],{x:u,y:v}=points[i];
    A.push([x,y,1,0,0,0,-u*x,-u*y]);b.push(u);
    A.push([0,0,0,x,y,1,-v*x,-v*y]);b.push(v);
  }
  return solveLinear8(A,b);
}
function warp(data) {
  const source=images[data.side];
  if(!source)throw new Error('Immagine sorgente non disponibile. Ricarica la fotografia.');
  const {points,outW,outH}=data;
  if(!Array.isArray(points)||points.length!==4)throw new Error('Indica tutti e quattro gli angoli prima di procedere.');
  if(!(outW>0&&outH>0&&outW*outH<=40e6))throw new Error('Dimensioni di uscita non valide.');
  const h=homographyFromDestinationToSource(points,outW,outH);
  const out=new Uint8ClampedArray(outW*outH*4),src=source.data,sw=source.width,sh=source.height;
  // Supersampling (ss×ss campioni per pixel) quando l'immagine viene ridotta:
  // evita l'effetto "seghettato" sui testi piccoli del documento.
  const ss=Math.max(1,Math.min(3,data.ss|0||1)),n=ss*ss,offs=[];
  for(let i=0;i<ss;i++)offs.push((i+.5)/ss-.5);
  const acc=[0,0,0,0];
  for(let y=0;y<outH;y++){
    for(let x=0;x<outW;x++){
      const di=(y*outW+x)*4;acc[0]=acc[1]=acc[2]=acc[3]=0;
      for(let oy=0;oy<ss;oy++)for(let ox=0;ox<ss;ox++){
        const px=x+offs[ox],py=y+offs[oy],den=h[6]*px+h[7]*py+1;
        const sx=Math.abs(den)<1e-12?-1:(h[0]*px+h[1]*py+h[2])/den,sy=Math.abs(den)<1e-12?-1:(h[3]*px+h[4]*py+h[5])/den;
        if(sx<0||sy<0||sx>sw-1||sy>sh-1){acc[0]+=255;acc[1]+=255;acc[2]+=255;acc[3]+=255;continue;}
        const x0=Math.floor(sx),y0=Math.floor(sy),x1=Math.min(sw-1,x0+1),y1=Math.min(sh-1,y0+1),fx=sx-x0,fy=sy-y0;
        const i00=(y0*sw+x0)*4,i10=(y0*sw+x1)*4,i01=(y1*sw+x0)*4,i11=(y1*sw+x1)*4;
        for(let c=0;c<4;c++){
          const top=src[i00+c]*(1-fx)+src[i10+c]*fx,bottom=src[i01+c]*(1-fx)+src[i11+c]*fx;
          acc[c]+=top*(1-fy)+bottom*fy;
        }
      }
      out[di]=acc[0]/n;out[di+1]=acc[1]/n;out[di+2]=acc[2]/n;out[di+3]=acc[3]/n;
    }
  }
  return {buffer:out.buffer};
}

self.onmessage=async e=>{
  const m=e.data||{};
  if(m.type==='clear'){delete images[m.side];return;}
  try {
    let result;
    if(m.type==='load')result=storeImage(m);
    else if(m.type==='warp')result=warp(m);
    else if(m.type==='detect'){await ensureOpenCV();result=detect(m);}
    else throw new Error('Comando worker sconosciuto: '+m.type);
    self.postMessage({type:'result',id:m.id,result},result.buffer?[result.buffer]:[]);
  } catch(err) {
    self.postMessage({type:'error',id:m.id,error:String(err&&err.message||err)});
  }
};

// Il worker è pronto subito: OpenCV non viene scaricato né inizializzato
// finché non viene richiesto esplicitamente il rilevamento automatico.
self.postMessage({type:'ready'});
