'use strict';

const DRAW_STORAGE_KEY = 'blink-stitch-drawing-v1';
const DRAW_FEATURES = ['left-eye', 'right-eye', 'nose', 'mouth', 'left-brow', 'right-brow'];
const DRAW_BLENDSHAPES = [
  'eyeBlinkLeft', 'eyeBlinkRight', 'jawOpen', 'mouthSmileLeft', 'mouthSmileRight',
  'browOuterUpLeft', 'browOuterUpRight', 'browInnerUp',
];
const PINCH = { close: 0.31, open: 0.44, debounceMs: 45, trackingGapMs: 230 };

function drawVideoPoint(landmark, aspect) {
  return { x: (1 - landmark.x) * aspect, y: landmark.y };
}

function drawFacePose(landmarks, aspect) {
  if (!landmarks?.[168] || !landmarks[33] || !landmarks[263]) return null;

  const origin = drawVideoPoint(landmarks[168], aspect);
  const left = drawVideoPoint(landmarks[263], aspect);
  const right = drawVideoPoint(landmarks[33], aspect);
  const pose = { ...origin, a: right.x - left.x, b: right.y - left.y };
  const scale = Math.hypot(pose.a, pose.b);
  return Number.isFinite(scale) && scale > 0.02 ? pose : null;
}

function toDrawFacePoint(point, pose) {
  const x = point.x - pose.x;
  const y = point.y - pose.y;
  const scaleSquared = pose.a ** 2 + pose.b ** 2;
  return {
    x: (x * pose.a + y * pose.b) / scaleSquared,
    y: (y * pose.a - x * pose.b) / scaleSquared,
  };
}

function drawView(width, height, aspect) {
  const scale = Math.min(width / aspect, height);
  return {
    left: (width - aspect * scale) / 2,
    top: (height - scale) / 2,
    width: aspect * scale,
    scale,
    aspect,
  };
}

function drawExpression(feature, scores) {
  const score = (key) => scores[key] ?? 0;
  if (feature === 'left-eye' || feature === 'right-eye') {
    const blink = score(feature === 'left-eye' ? 'eyeBlinkLeft' : 'eyeBlinkRight');
    return { x: 1, y: 1 - blink * 0.88, up: 0 };
  }
  if (feature === 'mouth') {
    const smile = (score('mouthSmileLeft') + score('mouthSmileRight')) / 2;
    return { x: 1 + smile * 0.36, y: 1 + score('jawOpen') * 1.65, up: 0 };
  }
  if (feature === 'left-brow' || feature === 'right-brow') {
    const outer = score(feature === 'left-brow' ? 'browOuterUpLeft' : 'browOuterUpRight');
    return { x: 1, y: 1, up: -Math.max(outer, score('browInnerUp') * 0.7) * 0.24 };
  }
  return { x: 1, y: 1, up: 0 };
}

function drawStrokePath(points) {
  const path = new Path2D();
  path.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length - 1; index++) {
    const point = points[index];
    const next = points[index + 1];
    path.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
  }
  path.lineTo(points.at(-1).x, points.at(-1).y);
  return path;
}

class DrawFace {
  constructor(video) {
    this.video = video;
    this.ui = Object.fromEntries([
      'Viewport', 'Canvas', 'Cursor', 'Placeholder', 'CameraBtn', 'Status', 'Tools', 'ToolHint',
      'Feature', 'Input', 'Brush', 'Eraser', 'Color', 'Size', 'SizeValue', 'Undo', 'Redo',
      'Clear', 'Edit', 'Done', 'Phase',
    ].map((name) => [name, document.getElementById(`draw${name}`)]));
    this.canvas = this.ui.Canvas;
    this.context = this.canvas.getContext('2d');
    this.layer = document.createElement('canvas');
    this.layerContext = this.layer.getContext('2d');
    this.paths = new WeakMap();
    this.operations = [];
    this.historyIndex = 0;
    this.aspect = 4 / 3;
    this.poseAspect = this.aspect;
    this.pose = null;
    this.faceFound = false;
    this.scores = {};
    this.lastFaceTime = 0;
    this.active = false;
    this.expression = false;
    this.tool = 'brush';
    this.camera = { active: false };
    this.restore();
    this.bindControls();
    this.refreshControls();
  }

  get wantsHands() {
    return this.active && !this.expression && this.ui.Input.value === 'gesture';
  }

  bindControls() {
    this.canvas.addEventListener('pointerdown', (event) => this.pointerDown(event));
    this.canvas.addEventListener('pointermove', (event) => this.pointerMove(event));
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.canvas.addEventListener(type, (event) => {
        if (event.pointerId === this.pointerId) this.finishStroke();
      });
    }
    this.ui.Size.addEventListener('input', () => {
      this.ui.SizeValue.value = `${this.ui.Size.value} px`;
    });
    this.ui.Input.addEventListener('change', () => {
      this.finishStroke();
      this.resetHand();
      this.refreshControls();
    });
    this.ui.Brush.addEventListener('click', () => this.setTool('brush'));
    this.ui.Eraser.addEventListener('click', () => this.setTool('eraser'));
    this.ui.Undo.addEventListener('click', () => this.moveHistory(-1));
    this.ui.Redo.addEventListener('click', () => this.moveHistory(1));
    this.ui.Clear.addEventListener('click', () => {
      this.finishStroke();
      this.record({ kind: 'clear' });
    });
    this.ui.Done.addEventListener('click', () => this.setExpression(true));
    this.ui.Edit.addEventListener('click', () => this.setExpression(false));
  }

  setActive(active) {
    this.active = active;
    this.finishStroke();
    this.resetHand();
    this.faceFound = false;
    this.scores = {};
    this.dirty = true;
    this.refreshControls();
    if (!active) this.save();
  }

  setCameraStatus(camera) {
    const stopped = !camera.active;
    this.camera = camera;
    this.ui.CameraBtn.disabled = camera.pending;
    this.ui.CameraBtn.textContent = camera.pending ? '正在连接…' : camera.active ? '关闭摄像头' : '启动摄像头';
    this.ui.Placeholder.hidden = camera.active;
    if (stopped) {
      this.faceFound = false;
      this.scores = {};
    }
    if (stopped || camera.hand === 'FAILED') this.resetHand();
    this.dirty = true;
    this.refreshStatus();
  }

  refreshStatus() {
    const camera = this.camera;
    let related;
    if (camera.camera === 'FAILED') {
      related = camera.cameraMessage;
    } else if (!camera.active) {
      related = camera.pending ? '正在连接摄像头' : this.expression
        ? '摄像头未开启 · 等待表情同步' : '摄像头未开启，可用鼠标绘画';
    } else if (camera.face === 'FAILED') {
      related = '人脸模型失败 · 可普通绘画，面部跟随和表情同步暂不可用';
    } else if (this.faceFound) {
      related = this.expression ? '面部跟踪中 · 试试眨眼、微笑或抬眉' : '面部跟踪中 · 笔画会跟随面孔';
    } else {
      related = camera.face === 'READY' ? '等待检测到面孔' : '正在加载人脸模型';
    }
    if (camera.active && this.wantsHands) {
      related += camera.hand === 'FAILED' ? ' · 手部模型失败，请切换鼠标' :
        camera.hand === 'READY' ? (this.hand ? ' · 手部已检测' : ' · 请将一只手放入画面') : ' · 正在加载手部模型';
    }
    if (this.ui.Status.textContent !== related) this.ui.Status.textContent = related;
    this.ui.Status.title = [camera.faceError, camera.handError].filter(Boolean).join('\n');
  }

  refreshControls() {
    const canEdit = !this.expression;
    this.ui.Phase.textContent = canEdit ? '· DRAWING' : '· EXPRESSION MODE';
    this.ui.Placeholder.textContent = canEdit
      ? '启动摄像头，在镜面上绘画。也可以直接用鼠标试画。'
      : '开启摄像头后，手绘五官会随面孔和表情变化。';
    this.ui.Tools.disabled = !canEdit;
    this.ui.Done.hidden = !canEdit;
    this.ui.Done.disabled = !this.visibleOperations().some((stroke) => stroke.tool === 'brush') &&
      this.stroke?.tool !== 'brush';
    this.ui.Edit.hidden = canEdit;
    this.ui.Undo.disabled = !canEdit || this.historyIndex === 0;
    this.ui.Redo.disabled = !canEdit || this.historyIndex === this.operations.length;
    this.ui.Clear.disabled = !canEdit || !this.visibleOperations().length;
    this.ui.Brush.setAttribute('aria-pressed', String(this.tool === 'brush'));
    this.ui.Eraser.setAttribute('aria-pressed', String(this.tool === 'eraser'));
    this.ui.Viewport.dataset.input = canEdit ? this.ui.Input.value : '';
    this.ui.ToolHint.textContent = this.wantsHands
      ? '用食指指向画面。拇指和食指捏合开始，分开结束。'
      : '笔画归入所选五官。橡皮擦作用于当前分类。';
    this.refreshStatus();
  }

  setTool(tool) {
    this.finishStroke();
    this.tool = tool;
    this.refreshControls();
  }

  setExpression(expression) {
    this.finishStroke();
    this.resetHand();
    this.expression = expression;
    this.dirty = true;
    this.refreshControls();
    this.save();
  }

  visibleOperations() {
    let start = this.historyIndex;
    while (start > 0 && this.operations[start - 1].kind !== 'clear') start--;
    return this.operations.slice(start, this.historyIndex);
  }

  record(operation) {
    this.operations.splice(this.historyIndex, Infinity, operation);
    this.historyIndex++;
    this.dirty = true;
    this.refreshControls();
    this.save();
  }

  moveHistory(step) {
    this.finishStroke();
    this.historyIndex = Math.max(0, Math.min(this.historyIndex + step, this.operations.length));
    this.dirty = true;
    this.refreshControls();
    this.save();
  }

  save() {
    try {
      sessionStorage.setItem(DRAW_STORAGE_KEY, JSON.stringify({
        operations: this.operations,
        historyIndex: this.historyIndex,
        expression: this.expression,
        pose: this.pose,
        poseAspect: this.poseAspect,
        aspect: this.aspect,
      }));
    } catch {
      // The current drawing still works when storage is disabled or full.
    }
  }

  restore() {
    try {
      const drawing = JSON.parse(sessionStorage.getItem(DRAW_STORAGE_KEY));
      if (!Array.isArray(drawing?.operations)) return;
      this.operations = drawing.operations;
      this.historyIndex = drawing.historyIndex;
      this.pose = drawing.pose;
      this.poseAspect = drawing.poseAspect;
      this.aspect = drawing.aspect;
      this.expression = drawing.expression;
    } catch {
      // Start with an empty drawing if a saved session cannot be read.
    }
  }

  currentView() {
    const aspect = this.video.videoWidth && this.video.videoHeight
      ? this.video.videoWidth / this.video.videoHeight : this.aspect;
    return drawView(this.canvas.clientWidth, this.canvas.clientHeight, aspect);
  }

  adaptDrafts(pose, aspect) {
    // Drafts use the normalized video frame until the first face can anchor them.
    this.finishStroke();
    this.operations = this.operations.map((stroke) => {
      if (stroke.kind === 'clear' || stroke.space === 'face') return stroke;
      return {
        ...stroke,
        space: 'face',
        size: stroke.size / Math.hypot(pose.a, pose.b),
        points: stroke.points.map(({ x, y }) => toDrawFacePoint({ x: x * aspect, y }, pose)),
      };
    });
  }

  receiveFace(landmarks, scores, now) {
    const aspect = this.currentView().aspect;
    const pose = drawFacePose(landmarks, aspect);
    const elapsed = Math.max(1, now - this.lastFaceTime);
    this.lastFaceTime = now;
    if (pose) {
      const hadPose = Boolean(this.pose);
      if (!hadPose) this.adaptDrafts(pose, aspect);
      const blend = this.faceFound && this.poseAspect === aspect ? 1 - Math.exp(-elapsed / 43) : 1;
      for (const key of Object.keys(pose)) {
        if (blend < 1) pose[key] = this.pose[key] + (pose[key] - this.pose[key]) * blend;
      }
      this.pose = pose;
      this.poseAspect = aspect;
      if (!hadPose) this.save();
    }
    this.faceFound = Boolean(pose);
    const targets = pose ? scores : {};
    const response = 1 - Math.exp(-elapsed / 62);
    for (const key of DRAW_BLENDSHAPES) {
      const previous = this.scores[key] ?? 0;
      this.scores[key] = previous + ((targets[key] ?? 0) - previous) * response;
    }
    this.dirty = true;
    this.refreshStatus();
  }

  pointerPoint(event, bounds, view) {
    const x = (event.clientX - bounds.left - view.left) / view.scale;
    const y = (event.clientY - bounds.top - view.top) / view.scale;
    return { x, y };
  }

  pointerDown(event) {
    if (!this.active || this.expression || this.ui.Input.value !== 'pointer' ||
        event.button !== 0 || this.pointerId !== undefined) return;
    const view = this.currentView();
    const point = this.pointerPoint(event, this.canvas.getBoundingClientRect(), view);
    if (point.x < 0 || point.y < 0 || point.x > view.aspect || point.y > 1) return;

    this.pointerId = event.pointerId;
    this.canvas.setPointerCapture(event.pointerId);
    this.startStroke(point, view);
  }

  pointerMove(event) {
    if (event.pointerId !== this.pointerId || !this.stroke) return;
    const bounds = this.canvas.getBoundingClientRect();
    const view = this.currentView();
    const samples = event.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event]) {
      const point = this.pointerPoint(sample, bounds, view);
      this.addPoint({
        x: Math.max(0, Math.min(view.aspect, point.x)),
        y: Math.max(0, Math.min(1, point.y)),
      }, view);
    }
  }

  startStroke(point, view) {
    if (this.expression || !view.scale) return;
    const poseWidth = this.pose ? Math.hypot(this.pose.a, this.pose.b) : 1;
    this.stroke = {
      kind: 'stroke',
      feature: this.ui.Feature.value,
      tool: this.tool,
      color: this.ui.Color.value,
      size: Number(this.ui.Size.value) / view.scale / poseWidth,
      space: this.pose ? 'face' : 'frame',
      points: [],
    };
    this.addPoint(point, view);
  }

  addPoint(point, view) {
    if (!this.stroke) return;
    const previous = this.lastStrokePoint;
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) * view.scale < 0.7) return;

    const anchored = this.pose
      ? toDrawFacePoint({ x: point.x * this.poseAspect / view.aspect, y: point.y }, this.pose)
      : { x: point.x / view.aspect, y: point.y };
    this.stroke.points.push(anchored);
    this.lastStrokePoint = point;
    this.dirty = true;
  }

  finishStroke() {
    const pointerId = this.pointerId;
    this.pointerId = undefined;
    if (pointerId !== undefined && this.canvas.hasPointerCapture(pointerId)) {
      this.canvas.releasePointerCapture(pointerId);
    }
    const stroke = this.stroke;
    this.stroke = null;
    this.lastStrokePoint = null;
    if (stroke?.points.length) this.record(stroke);
  }

  resetHand() {
    if (this.hand?.pinched) this.finishStroke();
    this.hand = null;
    this.ui.Cursor.hidden = true;
  }

  receiveHand(results, now) {
    if (!this.wantsHands) return;
    const hands = results?.landmarks ?? [];
    const sides = (results?.handedness ?? results?.handednesses ?? [])
      .map((hand) => hand[0]?.categoryName);
    if (this.hand && now - this.hand.time > PINCH.trackingGapMs) this.resetHand();
    const index = this.hand?.side ? sides.indexOf(this.hand.side) : 0;
    const points = hands[index];
    if (!points?.[8] || !points[4] || !points[0] || !points[9] || !points[5] || !points[17]) {
      this.refreshStatus();
      return;
    }

    const view = this.currentView();
    const distance = (first, second) => Math.hypot(
      (points[first].x - points[second].x) * view.aspect,
      points[first].y - points[second].y,
    );
    const palm = Math.max(distance(0, 9), distance(5, 17));
    if (!Number.isFinite(palm) || palm < 0.02) {
      this.resetHand();
      this.refreshStatus();
      return;
    }

    const tip = drawVideoPoint(points[8], view.aspect);
    const ratio = distance(4, 8) / palm;
    this.hand ??= { side: sides[index], tip, ratio, pinched: false, armed: false, pendingAt: null };
    const hand = this.hand;
    hand.time = now;
    hand.tip = { x: hand.tip.x + (tip.x - hand.tip.x) * 0.55, y: hand.tip.y + (tip.y - hand.tip.y) * 0.55 };
    hand.ratio += (ratio - hand.ratio) * 0.65;
    if (!hand.armed && hand.ratio >= PINCH.open) hand.armed = true;

    const changesPose = hand.pinched ? hand.ratio >= PINCH.open : hand.armed && hand.ratio <= PINCH.close;
    hand.pendingAt = changesPose ? hand.pendingAt ?? now : null;
    if (hand.pendingAt !== null && now - hand.pendingAt >= PINCH.debounceMs) {
      hand.pinched = !hand.pinched;
      hand.pendingAt = null;
      if (hand.pinched) this.startStroke(hand.tip, view);
      else this.finishStroke();
    }
    if (hand.pinched) this.addPoint(hand.tip, view);
    this.dirty = true;
    this.refreshStatus();
  }

  drawGroup(context, strokes, view, pixelRatio) {
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.translate(view.left, view.top);
    context.scale(view.scale, view.scale);
    if (this.pose) {
      const { x, y, a, b } = this.pose;
      context.scale(view.aspect / this.poseAspect, 1);
      context.transform(a, b, -b, a, x, y);
    }

    if (this.expression && this.pose) {
      const pivot = this.groupCenter(strokes);
      const expression = drawExpression(strokes[0].feature, this.scores);
      context.translate(pivot.x, pivot.y + expression.up);
      context.scale(expression.x, expression.y);
      context.translate(-pivot.x, -pivot.y);
    }

    for (const stroke of strokes) {
      const { points, size, color } = stroke;
      context.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
      context.strokeStyle = color;
      context.fillStyle = color;
      const aspect = this.pose ? 1 : view.aspect;
      const path = this.strokePath(stroke, aspect);
      if (points.length === 1) {
        context.beginPath();
        context.arc(points[0].x * aspect, points[0].y, size / 2, 0, Math.PI * 2);
        context.fill();
      } else {
        context.lineWidth = size;
        context.lineJoin = 'round';
        context.lineCap = 'round';
        context.stroke(path);
      }
    }
    context.globalCompositeOperation = 'source-over';
  }

  strokePath(stroke, aspect) {
    const cached = this.paths.get(stroke);
    if (cached?.aspect === aspect && cached.length === stroke.points.length) return cached.path;
    const points = aspect === 1 ? stroke.points : stroke.points.map(({ x, y }) => ({ x: x * aspect, y }));
    const path = drawStrokePath(points);
    this.paths.set(stroke, { aspect, length: points.length, path });
    return path;
  }

  groupCenter(strokes) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const stroke of strokes) {
      if (stroke.tool !== 'brush') continue;
      for (const { x, y } of stroke.points) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    return { x: (minX + maxX) / 2 || 0, y: (minY + maxY) / 2 || 0 };
  }

  render(now) {
    if (this.hand && now - this.hand.time > PINCH.trackingGapMs) {
      this.resetHand();
      this.refreshStatus();
    }
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(this.canvas.clientWidth * ratio);
    const height = Math.round(this.canvas.clientHeight * ratio);
    if (!width || !height) return;
    if (width !== this.canvas.width || height !== this.canvas.height) {
      this.canvas.width = this.layer.width = width;
      this.canvas.height = this.layer.height = height;
      this.dirty = true;
    }
    const view = this.currentView();
    if (view.aspect !== this.renderAspect) {
      this.renderAspect = view.aspect;
      this.aspect = view.aspect;
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;

    const context = this.context;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.save();
    context.beginPath();
    context.rect(view.left * ratio, view.top * ratio, view.width * ratio, view.scale * ratio);
    context.clip();
    const operations = this.visibleOperations();
    if (this.stroke?.points.length) operations.push(this.stroke);
    for (const feature of DRAW_FEATURES) {
      const strokes = operations.filter((stroke) => stroke.feature === feature);
      if (!strokes.some((stroke) => stroke.tool === 'brush')) continue;
      if (strokes.some((stroke) => stroke.tool === 'eraser')) {
        // Erase within this feature's layer before compositing it over other features.
        this.layerContext.setTransform(1, 0, 0, 1, 0, 0);
        this.layerContext.clearRect(0, 0, width, height);
        this.drawGroup(this.layerContext, strokes, view, ratio);
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.drawImage(this.layer, 0, 0);
      } else {
        this.drawGroup(context, strokes, view, ratio);
      }
    }
    context.restore();

    this.ui.Cursor.hidden = !this.hand;
    if (this.hand) {
      this.ui.Cursor.style.left = `${view.left + this.hand.tip.x * view.scale}px`;
      this.ui.Cursor.style.top = `${view.top + this.hand.tip.y * view.scale}px`;
      this.ui.Cursor.dataset.pinched = String(this.hand.pinched);
    }
  }
}
