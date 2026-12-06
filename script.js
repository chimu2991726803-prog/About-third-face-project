/**
 * BLINK & STITCH — a beginner-friendly MediaPipe prototype.
 * No framework / npm required. The camera is requested BEFORE MediaPipe loads.
 * MediaPipe Face Landmarker: detect blink + simple expression animation.
 * Use the on-screen button or Space to test the game without a camera.
 */
'use strict';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MEDIAPIPE_VERSION = '1.1.1';
const MEDIAPIPE_JS = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`;
const MEDIAPIPE_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const ASSET_MANIFEST_URL = './assets/felt-face-assets-pack/assets/manifest.json';

// Percentages of the whole doll PNG, including its transparent margins.
// x/y move the center; rx/ry set the horizontal/vertical radii.
// Add ?debugFace to the page URL to show the collision outline.
const FACE_CAPTURE = {
  x: 49.8,
  y: 50.7,
  rx: 34.5,
  ry: 23.5,
};

// To change the game, edit these rounds. No fixed positions / facial slots.
const ROUNDS = [
  { type: 'eye',  goal: 2, label: '眼睛',  title: '两只眼睛',   prompt: '当眼睛经过布娃娃的脸时，眨一下眼。' },
  { type: 'nose', goal: 1, label: '鼻子',  title: '一只鼻子',   prompt: '鼻子可以落在脸上的任意位置。' },
  { type: 'mouth',goal: 1, label: '嘴巴',  title: '一张嘴巴',   prompt: '即使嘴巴落在额头上，以后仍能跟随你张嘴。' },
  { type: 'brow', goal: 2, label: '眉毛',  title: '两条眉毛',   prompt: '最后是眉毛，别担心它们是否对称。' },
];
const FEATURE_TYPES = ROUNDS.map(round => round.type);
const FEATURE_MAX_EDGE = {eye:82,nose:70,mouth:96,brow:108};
const featureAssets = Object.fromEntries(FEATURE_TYPES.map(type => [type,[]]));
const $ = (id) => document.getElementById(id);
const stage = $('stage');
const dollImage = $('dollImage');
const faceTarget = $('faceTarget');
const partsLayer = $('partsLayer');
const video = $('webcam');
const blinkButton = $('blinkBtn');
const cameraButton = $('cameraBtn');
const overlay = $('transitionOverlay');
const roundEls = [...document.querySelectorAll('.round-item')];

let currentRound = 0;
let gameMode = 'loading'; // loading | catch | transitioning | expression
let catchCount = ROUNDS.map(() => 0);
let falling = [];
let attached = [];
let nextId = 0;
let spawnClock = 0;
let previousAnimationTime = 0;
let transitionTimer;
let model = null;
let stream = null;
let modelLoading = null;
let lastVideoTime = -1;
let lastDetectAt = 0;
let lastFaceSeenAt = 0;
let cameraActive = false;
let pendingBlink = false;
let lastBlinkAt = 0;
let blinkClosed = false;
let filteredBlink = 0;
let faceMetrics = {};
let toastTimer;
let manualExpressionEnd = 0;
let assetsReady = false;

const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
const lerp = (a,b,t) => a+(b-a)*t;
const rand = (a,b) => a+Math.random()*(b-a);
const pick = (items) => items[Math.floor(Math.random()*items.length)];
const fmt = (value) => `${Math.round(value*100)}%`;

function boundsInPartsLayer(element) {
  const bounds = element.getBoundingClientRect();
  const layer = partsLayer.getBoundingClientRect();
  return {
    x: bounds.left - layer.left,
    y: bounds.top - layer.top,
    width: bounds.width,
    height: bounds.height,
  };
}

function faceEllipse() {
  const face = boundsInPartsLayer(faceTarget);
  const rx = face.width / 2;
  const ry = face.height / 2;
  return { x: face.x + rx, y: face.y + ry, rx, ry };
}

function toast(message) {
  const el=$('toast'); el.textContent=message; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),3300);
}
function setCameraStatus(text,kind='') {
  $('trackerStatus').textContent=text;
  $('statusDot').className=`status-dot ${kind}`;
}
function setModelStatus(text) { $('modelFlag').textContent=text; }

async function preloadImage(src) {
  await new Promise((resolve,reject)=>{
    const image=new Image();
    image.onload=resolve;
    image.onerror=()=>reject(new Error(`PNG 素材无法读取：${src}`));
    image.src=src;
  });
}

async function loadFeatureAssets() {
  const requestedUrl=new URL(ASSET_MANIFEST_URL,location.href);
  const response=await fetch(requestedUrl,{cache:'no-store'});
  if(!response.ok)throw new Error(`manifest.json 读取失败（HTTP ${response.status}）`);
  const manifest=await response.json();
  if(!Array.isArray(manifest.assets))throw new Error('manifest.json 缺少 assets 数组');

  // manifest 的 src 以素材包根目录为基准（例如 assets/eyes/...）。
  const manifestUrl=new URL(response.url||requestedUrl.href);
  const packRoot=new URL('../',manifestUrl);
  for(const type of FEATURE_TYPES)featureAssets[type].length=0;

  for(const item of manifest.assets){
    if(!FEATURE_TYPES.includes(item.type))continue;
    if(typeof item.src!=='string' || !item.src || !Number(item.width) || !Number(item.height))continue;
    featureAssets[item.type].push({
      ...item,
      width:Number(item.width),
      height:Number(item.height),
      url:new URL(item.src,packRoot).href,
    });
  }

  for(const type of FEATURE_TYPES){
    if(!featureAssets[type].length)throw new Error(`manifest.json 中没有可用的 ${type} 素材`);
  }
  await Promise.all(FEATURE_TYPES.flatMap(type=>featureAssets[type]).map(asset=>preloadImage(asset.url)));
}

function featureDimensions(asset) {
  const edge=FEATURE_MAX_EDGE[asset.type];
  const ratio=asset.width/asset.height;
  return ratio>=1 ? [edge,edge/ratio] : [edge*ratio,edge];
}

function createPart(type) {
  const asset=pick(featureAssets[type]);
  if(!asset)throw new Error(`五官素材尚未就绪：${type}`);
  const dom=document.createElement('div');
  const dims=featureDimensions(asset);
  dom.className=`feature ${type}-feature`;
  dom.dataset.type=type;
  dom.dataset.assetId=asset.id;
  dom.setAttribute('role','img');
  dom.setAttribute('aria-label',asset.label||asset.id);
  dom.style.width=`${dims[0]}px`;
  dom.style.height=`${dims[1]}px`;
  dom.style.setProperty('--eye-scale',1);
  dom.style.setProperty('--mouth-width',1);
  dom.style.setProperty('--mouth-stretch',1);
  dom.style.setProperty('--brow-shift','0px');
  dom.style.setProperty('--nose-scale',1);
  dom.style.setProperty('--nose-tilt','0deg');
  dom.style.setProperty('--float-delay',`${rand(-2.5,0).toFixed(2)}s`);
  dom.style.setProperty('--float-duration',`${rand(2.2,3.4).toFixed(2)}s`);
  const expression=document.createElement('span');
  expression.className='feature-expression';
  const image=document.createElement('img');
  image.className='feature-image';
  image.src=asset.url;
  image.alt='';
  image.width=asset.width;
  image.height=asset.height;
  image.decoding='async';
  image.draggable=false;
  expression.appendChild(image);
  dom.appendChild(expression);
  partsLayer.appendChild(dom);
  const face = faceEllipse();
  const centerX = face.x + rand(-face.rx, face.rx);
  const maxX = Math.max(0, partsLayer.clientWidth - dims[0]);
  const wobble=rand(1.5,6.5);
  const part={id:++nextId,el:dom,expressionEl:expression,asset,type,w:dims[0],h:dims[1],
    x:clamp(centerX-dims[0]/2,0,maxX),y:-dims[1]-rand(0,65),
    fallSpeed:rand(95,135),gravity:rand(14,28),drift:rand(-9,9),wave:wobble,phase:rand(0,6.3),angle:rand(-18,18),
    attached:false,uv:null,
  };
  positionPart(part);
  falling.push(part);
  return part;
}

function positionPart(part) {
  part.el.style.transform=`translate3d(${part.x.toFixed(1)}px,${part.y.toFixed(1)}px,0) rotate(${part.angle.toFixed(1)}deg)`;
}
function insideFace(part, face) {
  // Test the piece's center, so an edge can overhang and pieces can overlap.
  const dx = (part.x + part.w / 2 - face.x) / face.rx;
  const dy = (part.y + part.h / 2 - face.y) / face.ry;
  return dx * dx + dy * dy <= 1;
}

function findCatchCandidate() {
  const face = faceEllipse();
  const distanceSquared = (part) => (part.x + part.w / 2 - face.x) ** 2
    + (part.y + part.h / 2 - face.y) ** 2;
  return falling
    .filter((part) => insideFace(part, face))
    .sort((a, b) => distanceSquared(a) - distanceSquared(b))[0] ?? null;
}
function fireworks(part) {
  const holder=$('catchSparkles');
  for(let i=0;i<7;i++){
    const star=document.createElement('span');star.className='spark';star.textContent=i%2?'✦':'✳';
    const rad=(Math.PI*2*i/7);
    star.style.left=`${part.x+part.w/2}px`;star.style.top=`${part.y+part.h/2}px`;
    star.style.setProperty('--sx',`${Math.cos(rad)*rand(38,75)}px`);
    star.style.setProperty('--sy',`${Math.sin(rad)*rand(30,65)}px`);
    holder.appendChild(star);setTimeout(()=>star.remove(),800);
  }
}
function freezePart(part) {
  part.attached=true;
  falling=falling.filter(p=>p!==part);
  part.el.classList.add('captured');
  setTimeout(()=>part.el.classList.add('stitched-in'),720);
  part.el.style.willChange='auto';
  const image = boundsInPartsLayer(dollImage);
  part.uv = {
    u: (part.x + part.w / 2 - image.x) / image.width,
    v: (part.y + part.h / 2 - image.y) / image.height,
  };
  if(part.type==='eye') part.side=attached.filter(p=>p.type==='eye').length===0?'left':'right';
  if(part.type==='brow') part.side=attached.filter(p=>p.type==='brow').length===0?'left':'right';
  attached.push(part);
  fireworks(part);
}

function captureOnBlink() {
  if(gameMode!=='catch') return;
  const piece=findCatchCandidate();
  if(!piece){$('detectFeedback').textContent='眨眼成功，但暂时没有五官经过脸部';return;}
  freezePart(piece);
  const index=currentRound;
  catchCount[index]++;
  $('detectFeedback').textContent=`✦ 接住了${piece.el.getAttribute('aria-label')}！`;
  updateRoundUI();
  if(catchCount[index]>=ROUNDS[index].goal){advanceRound();}
}

function clearFalling(){for(const item of falling)item.el.remove();falling=[];}
function advanceRound(){
  gameMode='transitioning';clearFalling();
  const next=currentRound+1;
  $('transitionText').textContent=next<ROUNDS.length?`下一轮：${ROUNDS[next].label}`:'你的娃娃，活过来了';
  overlay.classList.remove('hidden');
  clearTimeout(transitionTimer);
  transitionTimer=setTimeout(()=>{
    overlay.classList.add('hidden');
    if(next>=ROUNDS.length) finishGame();
    else {currentRound=next;gameMode='catch';spawnClock=0;createPart(ROUNDS[currentRound].type);updateRoundUI();}
  },1350);
}
function finishGame(){
  gameMode='expression';
  $('roundLabel').textContent='ACTIVATE / 表情模式';
  $('roundTitle').innerHTML='现在，<span>它会模仿你。</span>';
  $('progressText').textContent='✓';
  $('gameHint').textContent='试试眨眼、张嘴、微笑、挑眉：无论五官在哪里，它们都会响应。';
  blinkButton.innerHTML='◉ 测试表情 <small>(空格)</small>';
  for(const node of roundEls)node.classList.add('done');
  $('detectFeedback').textContent='拼贴完成！五官已连接真实表情。';
  toast('完成啦。让布娃娃模仿你的表情。');
}
function updateRoundUI(){
  const round=ROUNDS[currentRound];
  $('roundLabel').textContent=`ROUND ${String(currentRound+1).padStart(2,'0')} / ${round.label}`;
  $('roundTitle').innerHTML=`接住 <span>${round.title}</span>`;
  $('progressText').textContent=`${catchCount[currentRound]} / ${round.goal}`;
  $('gameHint').textContent=round.prompt;
  roundEls.forEach((el,i)=>{
    el.classList.toggle('active',i===currentRound);
    el.classList.toggle('done',i<currentRound);
  });
  catchCount.forEach((count,i)=>{
    $(`roundCount${i}`).textContent=`${count} / ${ROUNDS[i].goal}`;
  });
}
function resetGame(){
  clearTimeout(transitionTimer);
  clearFalling();for(const item of attached)item.el.remove();attached=[];
  currentRound=0;catchCount=ROUNDS.map(()=>0);gameMode=assetsReady?'catch':'loading';spawnClock=0;
  overlay.classList.add('hidden');
  blinkButton.innerHTML='◉ 模拟眨眼 <small>(空格)</small>';
  $('detectFeedback').textContent=cameraActive?'等待你眨眼 ...':'等待检测 ...';
  updateRoundUI();
  if(assetsReady){createPart('eye');toast('重新开始：接住两只眼睛。');}
  else toast('毛毡 PNG 素材仍在加载，请稍候。');
}

// --- MediaPipe / camera (camera permission is ALWAYS requested first) ---
async function toggleCamera(){
  if(cameraActive){stopCamera();return;}
  if(!navigator.mediaDevices?.getUserMedia){
    setCameraStatus('无 Camera API：请使用 Chrome 的 localhost 或 HTTPS','error');
    toast('无法申请相机：请通过 localhost 或 HTTPS 打开网页。');
    return;
  }
  cameraButton.disabled=true;
  setCameraStatus('正在申请摄像头权限 ...');
  try{
    stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:640},height:{ideal:480},frameRate:{ideal:24,max:30}}});
    video.srcObject=stream;
    await video.play();
    cameraActive=true;
    $('cameraMessage').classList.add('hidden');
    $('cameraLight').className='lamp on';$('liveLight').className='live-circle on';
    $('cameraBrief').textContent='相机已开启';
    cameraButton.textContent='◻ 关闭摄像头';
    setCameraStatus('摄像头已开启，加载人脸模型 ...');
    await loadFaceModel();
  }catch(error){
    console.error('[Camera/MediaPipe]',error);
    // A model/network failure does NOT close the already working camera.
    if(!cameraActive){
      const explanation=error.name==='NotAllowedError'?'摄像头权限被拒绝，请检查 Chrome 的网站权限。':
        error.name==='NotFoundError'?'未找到摄像头，请检查设备连接。':
        `${error.name||'相机错误'}：${error.message||'请查看 Console'}`;
      setCameraStatus(explanation,'error');toast(explanation);stopCamera(true);
    }
  }finally{cameraButton.disabled=false;}
}
function stopCamera(silent=false){
  if(stream){stream.getTracks().forEach(track=>track.stop());stream=null;}
  video.srcObject=null;cameraActive=false;lastVideoTime=-1;filteredBlink=0;blinkClosed=false;
  $('cameraMessage').classList.remove('hidden');
  $('cameraLight').className='lamp';$('liveLight').className='live-circle';
  $('cameraBrief').textContent='相机未启动';cameraButton.textContent='◉ 启动摄像头';
  if(!silent){setCameraStatus('摄像头已关闭');toast('已关闭摄像头。可以继续用空格测试。');}
  $('blinkFill').style.width='0%';$('blinkValue').textContent='0%';
}

async function chooseModelPath(){
  // Optional: if the local .task file exists, use it; otherwise use the official URL.
  try{
    const response=await fetch('./models/face_landmarker.task',{method:'HEAD',cache:'no-store'});
    const length=Number(response.headers.get('content-length')||0);
    if(response.ok && (length>100000 || response.headers.get('content-type')?.includes('octet-stream')))
      return new URL('./models/face_landmarker.task',location.href).href;
  }catch(_){}
  return MODEL_URL;
}
async function loadFaceModel(){
  if(model){setModelStatus('READY');setCameraStatus('模型就绪，正在寻找脸部','on');return;}
  if(modelLoading){await modelLoading;return;}
  modelLoading=(async()=>{
    try{
      setModelStatus('JS...');
      const {FaceLandmarker,FilesetResolver}=await import(MEDIAPIPE_JS);
      setModelStatus('WASM...');
      const files=await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
      setModelStatus('MODEL...');
      const modelPath=await chooseModelPath();
      const options={baseOptions:{modelAssetPath:modelPath,delegate:'CPU'},
        runningMode:'VIDEO',numFaces:1,outputFaceBlendshapes:true,
        minFaceDetectionConfidence:0.5,minFacePresenceConfidence:0.5,minTrackingConfidence:0.5};
      model=await FaceLandmarker.createFromOptions(files,options);
      setModelStatus('READY');setCameraStatus('模型就绪，请正对摄像头','on');
      toast('Face Landmarker 已就绪，可以用眨眼捕捉五官。');
    }catch(error){
      console.error('[MediaPipe] load error',error);
      model=null;
      setModelStatus('FAILED');
      setCameraStatus('相机正常，但 MediaPipe 加载失败（检查网络/Console）','error');
      toast('MediaPipe 模型未加载。可按空格测试，或检查 README 的离线模型方案。');
      throw error;
    }finally{modelLoading=null;}
  })();
  await modelLoading;
}
function scoresFromResults(results){
  const items=results.faceBlendshapes?.[0]?.categories||[];
  return Object.fromEntries(items.map(x=>[x.categoryName,x.score]));
}
function analyzeFrame(now){
  if(!cameraActive || !model || video.readyState<2 || now-lastDetectAt<80)return;
  lastDetectAt=now;
  if(video.currentTime===lastVideoTime)return;
  lastVideoTime=video.currentTime;
  try{
    const results=model.detectForVideo(video,now);
    const found=!!results.faceLandmarks?.length;
    if(!found){
      if(now-lastFaceSeenAt>400){$('eyeText').textContent='FACE NOT FOUND';setCameraStatus('请让脸完整出现在相机画面中');}
      faceMetrics={};filteredBlink=lerp(filteredBlink,0,.25);blinkClosed=false;
      showBlinkMeter(filteredBlink);return;
    }
    lastFaceSeenAt=now;
    if($('trackerStatus').textContent!=='FACE TRACKING')setCameraStatus('FACE TRACKING','on');
    faceMetrics=scoresFromResults(results);
    const l=faceMetrics.eyeBlinkLeft??0,r=faceMetrics.eyeBlinkRight??0;
    const blink=(l+r)/2;
    filteredBlink=lerp(filteredBlink,blink,.57);
    showBlinkMeter(filteredBlink,l,r);
    // Edge trigger + hysteresis: one blink means only one piece.
    // Closed threshold .58, open threshold .26. Guard short repeat.
    if(!blinkClosed && filteredBlink>.58 && Math.min(l,r)>.38 && now-lastBlinkAt>330){
      blinkClosed=true;lastBlinkAt=now;
      if(gameMode==='catch')captureOnBlink();
    }
    if(blinkClosed && filteredBlink<.26)blinkClosed=false;
  }catch(error){
    console.error('[MediaPipe] detectForVideo error:',error);
    setCameraStatus('视频识别错误，请刷新/查看 Console','error');
    // Disable detection rather than spamming errors every frame.
    model=null;setModelStatus('FAILED');
  }
}
function showBlinkMeter(value,left=0,right=0){
  $('blinkFill').style.width=fmt(clamp(value,0,1));$('blinkValue').textContent=fmt(clamp(value,0,1));
  const shut=value>.54;
  $('eyeText').textContent=shut?'BLINK DETECTED':'EYES OPEN';
  $('eyeDisplayLeft').textContent=left>.55?'─':'◉';
  $('eyeDisplayRight').textContent=right>.55?'─':'◉';
}

function applyExpressions(now){
  if(gameMode!=='expression'){
    // During construction previously placed eyes may blink along with the user.
    for(const part of attached){
      if(part.type==='eye'){
        const l=faceMetrics.eyeBlinkLeft??0,r=faceMetrics.eyeBlinkRight??0;
        part.el.style.setProperty('--eye-scale',(1-(part.side==='left'?l:r)*.88).toFixed(3));
      }
    }
    return;
  }
  const manual=now<manualExpressionEnd;
  const left=manual?1:(faceMetrics.eyeBlinkLeft??0);
  const right=manual?1:(faceMetrics.eyeBlinkRight??0);
  const jaw=manual?.9:(faceMetrics.jawOpen??0);
  const smile=manual?.8:((faceMetrics.mouthSmileLeft??0)+(faceMetrics.mouthSmileRight??0))/2;
  const brow=manual?.8:(faceMetrics.browInnerUp??0);
  const nose=(faceMetrics.noseSneerLeft??0)+(faceMetrics.noseSneerRight??0);
  for(const part of attached){
    if(part.type==='eye')part.el.style.setProperty('--eye-scale',clamp(1-(part.side==='left'?left:right)*.88,.1,1).toFixed(3));
    if(part.type==='mouth'){
      part.el.style.setProperty('--mouth-width',(1+smile*.28).toFixed(3));
      part.el.style.setProperty('--mouth-stretch',(1+jaw*1.6).toFixed(3));
    }
    if(part.type==='brow')part.el.style.setProperty('--brow-shift',`${Math.round(brow*-15)}px`);
    if(part.type==='nose'){
      part.el.style.setProperty('--nose-scale',(1+nose*.06).toFixed(3));
      part.el.style.setProperty('--nose-tilt',`${(nose*7).toFixed(1)}deg`);
    }
  }
}
function manualBlink(){
  if(gameMode==='transitioning')return;
  if(gameMode==='loading'){toast('毛毡 PNG 素材仍在加载，请稍候。');return;}
  if(gameMode==='expression'){
    manualExpressionEnd=performance.now()+650;
    toast('测试表情：眨眼、张嘴、微笑。');
  }else{
    showBlinkMeter(1,1,1);
    captureOnBlink();
    setTimeout(()=>{if(!cameraActive)showBlinkMeter(0);},330);
  }
}
function onResize() {
  if (!attached.length) return;
  const image = boundsInPartsLayer(dollImage);
  for (const part of attached) {
    part.x = image.x + image.width * part.uv.u - part.w / 2;
    part.y = image.y + image.height * part.uv.v - part.h / 2;
    positionPart(part);
  }
}
function renderFrame(now){
  const dt=clamp((now-(previousAnimationTime||now))/1000,0,.05);
  previousAnimationTime=now;
  analyzeFrame(now);
  if(gameMode==='catch'){
    spawnClock+=dt;
    if(spawnClock>.9 && falling.length<5){spawnClock=0;createPart(ROUNDS[currentRound].type);}
    for(let i=falling.length-1;i>=0;i--){
      const p=falling[i];
      p.fallSpeed+=p.gravity*dt;
      p.y+=p.fallSpeed*dt;
      p.x+=Math.sin(now/720+p.phase)*p.wave*dt +p.drift*dt*.27;
      p.x=clamp(p.x,0,Math.max(0,stage.clientWidth-p.w));
      positionPart(p);
      if(p.y>stage.clientHeight+80){p.el.remove();falling.splice(i,1);}
    }
  }
  let ready = false;
  if (gameMode === 'catch' && falling.length) {
    const face = faceEllipse();
    ready = falling.some((part) => insideFace(part, face));
  }
  faceTarget.classList.toggle('can-catch',ready);
  $('readyHint').classList.toggle('visible',ready);
  applyExpressions(now);
  requestAnimationFrame(renderFrame);
}

cameraButton.addEventListener('click',toggleCamera);
$('resetBtn').addEventListener('click',resetGame);
blinkButton.addEventListener('click',manualBlink);
window.addEventListener('keydown',e=>{
  if(e.code==='Space' && !e.repeat && !['INPUT','TEXTAREA','BUTTON'].includes(document.activeElement?.tagName)){
    e.preventDefault();manualBlink();
  }
});
const dollResizeObserver = new ResizeObserver(onResize);
dollResizeObserver.observe(partsLayer);
dollResizeObserver.observe(dollImage);
window.addEventListener('beforeunload',()=>{if(stream)stream.getTracks().forEach(t=>t.stop());});

async function initializeGame(){
  for (const [name, value] of Object.entries(FACE_CAPTURE)) {
    faceTarget.style.setProperty(`--face-${name}`, `${value}%`);
  }
  faceTarget.classList.toggle('debug', new URLSearchParams(location.search).has('debugFace'));
  updateRoundUI();
  requestAnimationFrame(renderFrame);
  try{
    await Promise.all([
      loadFeatureAssets(),
      dollImage.decode().catch(() => {
        throw new Error(`娃娃 PNG 无法读取：${dollImage.getAttribute('src')}`);
      }),
    ]);
    assetsReady = true;
    gameMode='catch';
    createPart('eye');
    $('detectFeedback').textContent='毛毡 PNG 素材已就绪，等待眨眼 ...';
    console.info('[Blink & Stitch] PNG assets ready.',Object.fromEntries(FEATURE_TYPES.map(type=>[type,featureAssets[type].length])));
  }catch(error){
    console.error('[Blink & Stitch] Asset load error:',error);
    $('detectFeedback').textContent=`素材加载失败：${error.message}`;
    toast('毛毡素材加载失败，请通过项目启动脚本或 localhost 打开。');
  }
}

initializeGame();
console.info('[Blink & Stitch] Initializing. Press Space to test without a camera.');
