/**
 * BLINK & STITCH — a beginner-friendly MediaPipe prototype.
 * No framework / npm required. The camera is requested BEFORE MediaPipe loads.
 * Face Landmarker drives blinks and expressions; Gesture Recognizer tracks hands.
 * Use the on-screen button, Space, or G without a camera.
 */
'use strict';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const GESTURE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';
const MEDIAPIPE_VERSION = '1.1.1';
const MEDIAPIPE_BASE = `https://unpkg.com/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}`;
const MEDIAPIPE_JS = `${MEDIAPIPE_BASE}/vision_bundle.mjs`;
const MEDIAPIPE_WASM = `${MEDIAPIPE_BASE}/wasm`;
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

const ACTIONS = {
  BLINK: { label: '眨眼', key: '空格' },
  GRAB: { label: '握拳', key: 'G', icon: '✊' },
};
const KEY_ACTIONS = { Space: 'BLINK', KeyG: 'GRAB' };

const ROUNDS = [
  { type: 'eye', goal: 2, label: '眼睛', title: '两只眼睛', action: 'BLINK' },
  {
    type: 'nose',
    goal: 1,
    label: '鼻子',
    title: '一只鼻子',
    action: 'GRAB',
    prompt: '张开手掌，再握拳接住鼻子',
  },
  { type: 'mouth', goal: 1, label: '嘴巴', title: '一张嘴巴', action: 'GRAB' },
  { type: 'brow', goal: 2, label: '眉毛', title: '两条眉毛', action: 'GRAB' },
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
const actionButton = $('blinkBtn');
const cameraButton = $('cameraBtn');
const overlay = $('transitionOverlay');
const roundEls = [...document.querySelectorAll('.round-item')];
const handGestures = new HandGestures();
const drawFace = new DrawFace(video);
const modePicker = $('modePicker');
const stitchMode = $('stitchMode');
const drawMode = $('drawMode');
let siteMode;
let gameInitialization;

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
let handModel = null;
let stream = null;
let visionRuntime = null;
let lastVideoTime = -1;
let lastHandVideoTime = -1;
let lastHandDetectAt = -Infinity;
let handMessageUntil = 0;
let faceFrameRequest = null;
let lastFaceSeenAt = -Infinity;
let cameraActive = false;
let lastBlinkAt = -Infinity;
let blinkClosed = false;
let blinkEventTimer;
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
function setModelStatus(id, state, source = '', path = '', detail = '') {
  const badge = $(id);
  badge.dataset.state = state;
  badge.dataset.source = source;
  badge.dataset.modelPath = path;
  badge.textContent = source ? `${source} · ${state}` : state;
  badge.title = [path, detail].filter(Boolean).join('\n');
}

function markModelInferenceFailed(id, error) {
  const { source, modelPath } = $(id).dataset;
  setModelStatus(id, 'FAILED', source, modelPath, error.message);
}

function modelErrorSummary(error) {
  return String(error?.message ?? error).split('\n')[0].slice(0, 150);
}

function closeFailedModel(task, failedModel) {
  try {
    failedModel.close();
  } catch (error) {
    console.warn(`[${task}] 无法释放已失败的模型`, error);
  }
}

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

function attemptCapture(triggerType, simulated = false) {
  if (gameMode !== 'catch') return;

  const round = ROUNDS[currentRound];
  const action = ACTIONS[triggerType];
  if (!action) return;
  $('lastAction').textContent = simulated ? `${triggerType}（模拟）` : triggerType;
  if (triggerType !== round.action) {
    if (simulated || triggerType === 'BLINK') {
      const reason = `本轮请用${ACTIONS[round.action].label}捕捉`;
      $('captureResult').textContent = reason;
      if (simulated) $('detectFeedback').textContent = `${reason}。`;
    }
    return;
  }

  const piece = findCatchCandidate();
  if (!piece) {
    $('captureResult').textContent = '脸部区域内无五官';
    $('detectFeedback').textContent = `已识别${action.label}，等五官经过脸部时再试。`;
    return;
  }

  freezePart(piece);
  catchCount[currentRound]++;
  $('captureResult').textContent = 'SUCCESS';
  $('detectFeedback').textContent = `✦ 接住了${piece.el.getAttribute('aria-label')}！`;
  updateRoundUI();
  if (catchCount[currentRound] >= round.goal) advanceRound();
}

function clearFalling() {
  for (const item of falling) item.el.remove();
  falling = [];
}

function resetActionTracking() {
  handGestures.reset();
  handMessageUntil = 0;
  filteredBlink = 0;
  lastBlinkAt = -Infinity;
  clearTimeout(blinkEventTimer);
  $('blinkEvent').textContent = 'IDLE';
}

function advanceRound() {
  gameMode = 'transitioning';
  clearFalling();
  handGestures.reset();
  const next = currentRound + 1;
  $('transitionText').textContent = next < ROUNDS.length ? `下一轮：${ROUNDS[next].label}` : '你的娃娃，活过来了';
  overlay.classList.remove('hidden');
  scheduleRoundChange();
}

function scheduleRoundChange() {
  clearTimeout(transitionTimer);
  transitionTimer = setTimeout(() => {
    if (siteMode !== 'stitch') return;
    const next = currentRound + 1;
    overlay.classList.add('hidden');
    if (next >= ROUNDS.length) {
      finishGame();
      return;
    }
    currentRound = next;
    gameMode = 'catch';
    spawnClock = 0;
    resetActionTracking();
    createPart(ROUNDS[currentRound].type);
    updateRoundUI();
  }, 1350);
}

function finishGame() {
  gameMode = 'expression';
  $('roundLabel').textContent = 'ACTIVATE / 表情模式';
  $('roundTitle').innerHTML = '现在，<span>它会模仿你。</span>';
  $('progressText').textContent = '✓';
  $('roundAction').textContent = 'EXPRESSION MODE';
  $('gameHint').textContent = '试试眨眼、张嘴、微笑或抬眉。';
  $('debugRound').textContent = 'FINISH';
  $('debugAction').textContent = 'EXPRESSION';
  actionButton.innerHTML = '◉ 测试表情 <small>(空格)</small>';
  for (const node of roundEls) {
    node.classList.add('done');
    node.classList.remove('active');
  }
  if (cameraActive && handModel) setHandStatus(null, 'STANDBY');
  $('detectFeedback').textContent = '拼贴完成！试试用表情驱动五官。';
  toast('完成啦。让布娃娃模仿你的表情。');
}

function updateRoundUI() {
  const round = ROUNDS[currentRound];
  const action = ACTIONS[round.action];
  const roundNumber = String(currentRound + 1).padStart(2, '0');
  $('roundLabel').textContent = `ROUND ${roundNumber} / ${round.label}`;
  $('roundTitle').innerHTML = `接住 <span>${round.title}</span>`;
  $('progressText').textContent = `${catchCount[currentRound]} / ${round.goal}`;
  $('roundAction').textContent = `${round.action} TO CATCH`;
  $('gameHint').textContent = round.prompt ?? `${action.label}接住${round.label}`;
  $('readyHint').textContent = `${action.icon ?? '✳'} NOW · ${round.action}!`;
  stage.setAttribute('aria-label', `五官经过脸部时，请${action.label}捕捉`);
  actionButton.innerHTML = `<span aria-hidden="true">${action.icon ?? '◉'}</span> 模拟${action.label} <small>(${action.key})</small>`;
  $('debugRound').textContent = `${roundNumber} / ${String(ROUNDS.length).padStart(2, '0')}`;
  $('debugAction').textContent = round.action;
  if (round.action === 'BLINK' && cameraActive && handModel) {
    setHandStatus(null, 'STANDBY');
  }
  roundEls.forEach((el, index) => {
    el.classList.toggle('active', index === currentRound);
    el.classList.toggle('done', index < currentRound);
  });
  catchCount.forEach((count, index) => {
    $(`roundCount${index}`).textContent = `${count} / ${ROUNDS[index].goal}`;
  });
}

function resetGame() {
  clearTimeout(transitionTimer);
  clearFalling();
  for (const item of attached) item.el.remove();
  attached = [];
  currentRound = 0;
  catchCount = ROUNDS.map(() => 0);
  gameMode = assetsReady ? 'catch' : 'loading';
  spawnClock = 0;
  manualExpressionEnd = 0;
  resetActionTracking();
  overlay.classList.add('hidden');
  $('lastAction').textContent = '—';
  $('captureResult').textContent = '—';
  $('detectFeedback').textContent = cameraActive ? '等待你眨眼 ...' : '等待动作 ...';
  updateRoundUI();
  if (assetsReady) {
    createPart(ROUNDS[currentRound].type);
    toast('重新开始：接住两只眼睛。');
  } else {
    toast('毛毡 PNG 素材仍在加载，请稍候。');
  }
}

// Both models consume the same video stream. Request camera permission first.
async function toggleCamera() {
  if (cameraButton.disabled) return;
  if (cameraActive) {
    stopCamera();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    $('cameraFlag').textContent = 'FAILED';
    setCameraStatus('请通过 localhost 或 HTTPS 打开网页以使用摄像头。', 'error');
    syncDrawCamera();
    return;
  }

  cameraButton.disabled = true;
  $('cameraFlag').textContent = 'REQUESTING';
  setCameraStatus('正在申请摄像头权限 ...');
  syncDrawCamera();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 24, max: 30 },
      },
    });
    video.srcObject = stream;
    await video.play();
    cameraActive = true;
    resetActionTracking();
    $('cameraMessage').classList.add('hidden');
    $('cameraLight').className = 'lamp on';
    $('liveLight').className = 'live-circle on';
    $('cameraFlag').textContent = 'ON';
    $('cameraBrief').textContent = '相机已开启';
    cameraButton.textContent = '◻ 关闭摄像头';
    setCameraStatus('摄像头已开启，加载识别模型 ...');
    setHandStatus(null, '正在加载手部模型');
    syncDrawCamera();
    await loadFaceModel();
    if (model && typeof video.requestVideoFrameCallback === 'function') {
      faceFrameRequest = video.requestVideoFrameCallback(trackFaceVideo);
    }
    await loadHandModel();
  } catch (error) {
    console.error('[Camera]', error);
    stopCamera();
    const explanation = error.name === 'NotAllowedError' ? '摄像头权限被拒绝，请检查浏览器权限。' :
      error.name === 'NotFoundError' ? '未找到摄像头，请检查设备连接。' : `摄像头启动失败：${error.message}`;
    $('cameraFlag').textContent = 'FAILED';
    setCameraStatus(explanation, 'error');
    toast(explanation);
  } finally {
    cameraButton.disabled = false;
    syncDrawCamera();
  }
}

function stopCamera() {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  video.srcObject = null;
  cameraActive = false;
  if (faceFrameRequest !== null) {
    video.cancelVideoFrameCallback(faceFrameRequest);
    faceFrameRequest = null;
  }
  lastVideoTime = -1;
  lastFaceSeenAt = -Infinity;
  lastHandVideoTime = -1;
  lastHandDetectAt = -Infinity;
  faceMetrics = {};
  blinkClosed = false;
  resetActionTracking();
  $('cameraMessage').classList.remove('hidden');
  $('cameraLight').className = 'lamp';
  $('liveLight').className = 'live-circle';
  $('cameraFlag').textContent = 'OFF';
  $('cameraBrief').textContent = '相机未启动';
  cameraButton.textContent = '◉ 启动摄像头';
  setCameraStatus('摄像头已关闭');
  setHandStatus(null, '等待摄像头');
  showFaceDiagnostics(false);
  showBlinkMeter(0);
  syncDrawCamera();
}

function syncDrawCamera() {
  const faceStatus = $('modelFlag');
  const handStatus = $('gestureModelFlag');
  drawFace.setCameraStatus({
    active: cameraActive,
    pending: cameraButton.disabled,
    camera: $('cameraFlag').textContent,
    cameraMessage: $('trackerStatus').textContent,
    face: faceStatus.dataset.state,
    hand: handStatus.dataset.state,
    faceError: faceStatus.dataset.state === 'FAILED' ? faceStatus.title : '',
    handError: handStatus.dataset.state === 'FAILED' ? handStatus.title : '',
  });
  $('pickerCameraStop').hidden = !cameraActive;
  $('pickerCameraStop').disabled = cameraButton.disabled;
}

async function importVisionTasks() {
  try {
    return await import(MEDIAPIPE_JS);
  } catch (error) {
    console.warn('[MediaPipe] 首次读取 JS 模块失败，重试一次。', error);
    const retryUrl = new URL(MEDIAPIPE_JS);
    retryUrl.searchParams.set('retry', '1');
    return import(retryUrl.href);
  }
}

function loadVisionRuntime() {
  visionRuntime ??= importVisionTasks()
    .then(async (tasks) => ({ tasks, files: await tasks.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM) }))
    .catch((error) => {
      visionRuntime = null;
      throw error;
    });
  return visionRuntime;
}

async function loadVisionModel(taskName, statusId, filename, fallbackUrl, options) {
  setModelStatus(statusId, 'LOADING');
  let runtime;
  try {
    runtime = await loadVisionRuntime();
  } catch (error) {
    setModelStatus(statusId, 'FAILED', '', '', `MediaPipe JS/WASM：${error.message}`);
    throw error;
  }

  const { tasks, files } = runtime;
  const localUrl = new URL(`./models/${filename}`, location.href).href;
  const sources = [
    { source: 'LOCAL', modelAssetPath: localUrl },
    { source: 'REMOTE', modelAssetPath: fallbackUrl },
  ];

  for (const { source, modelAssetPath } of sources) {
    setModelStatus(statusId, 'LOADING', source, modelAssetPath);
    try {
      const initializedModel = await tasks[taskName].createFromOptions(files, {
        baseOptions: { modelAssetPath, delegate: 'CPU' },
        runningMode: 'VIDEO',
        ...options,
      });
      setModelStatus(statusId, 'READY', source, modelAssetPath);
      console.info(`[${taskName}] ${source} READY`, modelAssetPath);
      return initializedModel;
    } catch (error) {
      if (source === 'REMOTE') {
        setModelStatus(statusId, 'FAILED', source, modelAssetPath, error.message);
        throw error;
      }
      console.warn(`[${taskName}] 本地模型无法初始化，尝试官方远程模型。`, modelAssetPath, error);
    }
  }
}

async function loadFaceModel() {
  try {
    if (!model) {
      model = await loadVisionModel('FaceLandmarker', 'modelFlag', 'face_landmarker.task', MODEL_URL, {
        numFaces: 1,
        outputFaceBlendshapes: true,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    }
    setCameraStatus('面部模型就绪，请正对摄像头。', 'on');
  } catch (error) {
    console.error('[Face Landmarker]', error);
    showFaceDiagnostics(false);
    setCameraStatus(`人脸模型加载失败：${modelErrorSummary(error)}`, 'error');
  } finally {
    syncDrawCamera();
  }
}

async function loadHandModel() {
  try {
    if (!handModel) {
      handModel = await loadVisionModel('GestureRecognizer', 'gestureModelFlag', 'gesture_recognizer.task', GESTURE_MODEL_URL, {
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    }
    if (gameMode === 'expression' || ROUNDS[currentRound].action === 'BLINK') {
      setHandStatus(null, 'STANDBY');
    } else {
      setHandStatus(0, 'TRACKING LOST');
    }
  } catch (error) {
    console.error('[Gesture Recognizer]', error);
    setHandStatus(null, `手部模型加载失败：${modelErrorSummary(error)}`, 'error');
  } finally {
    syncDrawCamera();
  }
}

function setHandStatus(count, message, state = '') {
  const countLabel = count === null ? '— / 2' : `${count} / 2`;
  const countNode = $('handCount');
  const status = $('handStatus');
  if (countNode.textContent !== countLabel) countNode.textContent = countLabel;
  if (status.textContent !== message) status.textContent = message;
  if (status.dataset.state !== state) status.dataset.state = state;
}

function analyzeHands(now) {
  if (!cameraActive || !handModel || video.readyState < 2) return;
  const drawing = siteMode === 'draw';
  const catching = siteMode === 'stitch' && gameMode === 'catch' && ROUNDS[currentRound].action === 'GRAB';
  if (!(drawing ? drawFace.wantsHands : catching)) return;
  if (now - lastHandDetectAt < 50 || video.currentTime === lastHandVideoTime) return;

  lastHandDetectAt = now;
  lastHandVideoTime = video.currentTime;
  try {
    const results = handModel.recognizeForVideo(video, now);
    if (drawing) {
      drawFace.receiveHand(results, now);
      return;
    }
    const count = results.landmarks.length;
    if (handGestures.detectGrab(results, now)) {
      handMessageUntil = now + 650;
      setHandStatus(count, 'GRAB!', 'event');
      attemptCapture('GRAB');
      return;
    }
    if (count && now < handMessageUntil) {
      setHandStatus(count, 'GRAB!', 'event');
      return;
    }

    const gestures = (results.gestures ?? []).map((items) => items[0]);
    if (!count) {
      setHandStatus(count, 'TRACKING LOST');
    } else if (gestures.some((gesture) => gesture?.categoryName === 'Open_Palm' && gesture.score >= GRAB_SETTINGS.openConfidence)) {
      setHandStatus(count, 'PALM OPEN', 'ready');
    } else if (gestures.some((gesture) => gesture?.categoryName === 'Closed_Fist' && gesture.score >= GRAB_SETTINGS.fistConfidence)) {
      setHandStatus(count, 'FIST CLOSED');
    } else {
      setHandStatus(count, 'HANDS DETECTED');
    }
  } catch (error) {
    console.error('[Gesture Recognizer] recognizeForVideo:', error);
    const failedModel = handModel;
    handModel = null;
    handGestures.reset();
    markModelInferenceFailed('gestureModelFlag', error);
    setHandStatus(null, `手部识别中断：${modelErrorSummary(error)}`, 'error');
    closeFailedModel('Gesture Recognizer', failedModel);
    syncDrawCamera();
  }
}

function scoresFromResults(results){
  const items=results.faceBlendshapes?.[0]?.categories||[];
  return Object.fromEntries(items.map(x=>[x.categoryName,x.score]));
}
function showFaceDiagnostics(found, left, right) {
  $('faceDetected').textContent = found ? 'YES' : 'NO';
  $('leftBlinkScore').textContent = Number.isFinite(left) ? left.toFixed(3) : '—';
  $('rightBlinkScore').textContent = Number.isFinite(right) ? right.toFixed(3) : '—';
}

function trackFaceVideo(now, { mediaTime }) {
  faceFrameRequest = null;
  if (!cameraActive || !model) return;

  try {
    analyzeFrame(now, mediaTime);
  } finally {
    if (cameraActive && model) {
      faceFrameRequest = video.requestVideoFrameCallback(trackFaceVideo);
    }
  }
}

function analyzeFrame(now, videoTime = video.currentTime) {
  if (siteMode === 'menu' || !cameraActive || !model || video.readyState < 2 || videoTime === lastVideoTime) return;
  lastVideoTime = videoTime;

  let results;
  try {
    results = model.detectForVideo(video, now);
  } catch (error) {
    console.error('[Face Landmarker] detectForVideo:', error);
    const failedModel = model;
    model = null;
    faceMetrics = {};
    showFaceDiagnostics(false);
    showBlinkMeter(0);
    markModelInferenceFailed('modelFlag', error);
    setCameraStatus(`人脸识别中断：${modelErrorSummary(error)}`, 'error');
    closeFailedModel('Face Landmarker', failedModel);
    syncDrawCamera();
    return;
  }

  if (siteMode === 'draw') {
    drawFace.receiveFace(results.faceLandmarks?.[0], scoresFromResults(results), now);
    return;
  }

  if (!results.faceLandmarks?.length) {
    // A tracking gap preserves the previous blink edge until eyes reopen.
    faceMetrics = {};
    filteredBlink = lerp(filteredBlink, 0, .25);
    showFaceDiagnostics(false);
    showBlinkMeter(filteredBlink);
    if (now - lastFaceSeenAt > 400) {
      $('eyeText').textContent = 'FACE NOT FOUND';
      setCameraStatus('请让脸完整出现在相机画面中');
    }
    return;
  }

  lastFaceSeenAt = now;
  if ($('trackerStatus').textContent !== 'FACE TRACKING') {
    setCameraStatus('FACE TRACKING', 'on');
  }
  faceMetrics = scoresFromResults(results);
  const left = faceMetrics.eyeBlinkLeft;
  const right = faceMetrics.eyeBlinkRight;
  showFaceDiagnostics(true, left, right);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return;

  const blink = (left + right) / 2;
  filteredBlink = lerp(filteredBlink, blink, .57);
  showBlinkMeter(filteredBlink, left, right);

  // The meter is smoothed, but a brief closure may occupy only one video frame.
  // Use raw scores with a lower reopening threshold to emit one event per blink.
  if (blink < .38) {
    blinkClosed = false;
    return;
  }
  if (blinkClosed || blink < .58 || Math.min(left, right) < .38) return;

  blinkClosed = true;
  if (now - lastBlinkAt < 330) return;
  lastBlinkAt = now;
  $('blinkEvent').textContent = 'TRIGGERED';
  clearTimeout(blinkEventTimer);
  blinkEventTimer = setTimeout(() => { $('blinkEvent').textContent = 'IDLE'; }, 650);
  if (gameMode === 'catch') attemptCapture('BLINK');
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
function simulateAction(action) {
  if (siteMode !== 'stitch') return;
  if (gameMode === 'transitioning') return;
  if (gameMode === 'loading') {
    toast('毛毡 PNG 素材仍在加载，请稍候。');
    return;
  }
  if (gameMode === 'expression') {
    if (action === 'BLINK') {
      manualExpressionEnd = performance.now() + 650;
      toast('测试表情：眨眼、张嘴、微笑、抬眉。');
    }
    return;
  }
  if (action === 'BLINK' && !cameraActive) {
    showBlinkMeter(1, 1, 1);
    setTimeout(() => {
      if (!cameraActive) showBlinkMeter(0);
    }, 330);
  }
  attemptCapture(action, true);
}
function onResize() {
  if (siteMode !== 'stitch' || !attached.length) return;
  const image = boundsInPartsLayer(dollImage);
  for (const part of attached) {
    part.x = image.x + image.width * part.uv.u - part.w / 2;
    part.y = image.y + image.height * part.uv.v - part.h / 2;
    positionPart(part);
  }
}
function renderFrame(now){
  requestAnimationFrame(renderFrame);
  const dt=clamp((now-(previousAnimationTime||now))/1000,0,.05);
  previousAnimationTime=now;
  if (siteMode === 'menu') return;
  if (typeof video.requestVideoFrameCallback !== 'function') {
    analyzeFrame(now);
  }
  analyzeHands(now);
  if (siteMode === 'draw') {
    drawFace.render(now);
    return;
  }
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
}

cameraButton.addEventListener('click',toggleCamera);
drawFace.ui.CameraBtn.addEventListener('click', toggleCamera);
$('pickerCameraStop').addEventListener('click', toggleCamera);
$('resetBtn').addEventListener('click',resetGame);
actionButton.addEventListener('click', () => {
  simulateAction(gameMode === 'expression' ? 'BLINK' : ROUNDS[currentRound].action);
});
window.addEventListener('keydown', (event) => {
  if (siteMode !== 'stitch') return;
  const action = KEY_ACTIONS[event.code];
  if (!action || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const target = event.target;
  if (target.isContentEditable || target.closest?.('input, textarea, select')) return;
  if (event.code === 'Space' && target.closest?.('button:not(#blinkBtn)')) return;
  event.preventDefault();
  if (!event.repeat) simulateAction(action);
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
  try{
    await Promise.all([
      loadFeatureAssets(),
      dollImage.decode().catch(() => {
        throw new Error(`娃娃 PNG 无法读取：${dollImage.getAttribute('src')}`);
      }),
    ]);
    assetsReady = true;
    gameMode='catch';
    if (siteMode === 'stitch') createPart('eye');
    $('detectFeedback').textContent='毛毡 PNG 素材已就绪，等待动作 ...';
    console.info('[Blink & Stitch] PNG assets ready.',Object.fromEntries(FEATURE_TYPES.map(type=>[type,featureAssets[type].length])));
  }catch(error){
    console.error('[Blink & Stitch] Asset load error:',error);
    $('detectFeedback').textContent=`素材加载失败：${error.message}`;
    toast('毛毡素材加载失败，请通过项目启动脚本或 localhost 打开。');
  }
}

function selectSiteMode() {
  const hash = location.hash.slice(1);
  const next = hash === 'stitch' || hash === 'draw' ? hash : 'menu';
  if (siteMode === next) return;
  const previous = siteMode;
  siteMode = next;
  modePicker.hidden = next !== 'menu';
  stitchMode.hidden = next !== 'stitch';
  drawMode.hidden = next !== 'draw';

  if (previous === 'draw') drawFace.setActive(false);
  if (previous === 'stitch') clearTimeout(transitionTimer);
  if (next === 'draw') {
    drawFace.ui.Viewport.prepend(video);
    drawFace.setActive(true);
  } else if (video.parentNode === drawFace.ui.Viewport) {
    $('cameraMessage').before(video);
  }
  if (cameraActive && next !== 'menu' && video.paused) {
    video.play().catch((error) => console.warn('[Camera] 预览无法继续播放', error));
  }
  faceMetrics = {};
  blinkClosed = false;
  resetActionTracking();
  if (next === 'stitch') {
    gameInitialization ??= initializeGame();
    if (gameMode === 'transitioning') scheduleRoundChange();
    if (gameMode === 'catch' && !falling.length) createPart(ROUNDS[currentRound].type);
    onResize();
  }
  const title = next === 'draw' ? 'drawTitle' : next === 'stitch' ? 'stitchTitle' : 'modeTitle';
  if (previous) $(title).focus();
  syncDrawCamera();
}

window.addEventListener('hashchange', selectSiteMode);
window.addEventListener('pagehide', () => drawFace.save());
selectSiteMode();
requestAnimationFrame(renderFrame);
