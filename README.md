# BLINK & STITCH · 眨眼缝一张脸

这是一个使用 HTML、CSS、JavaScript 和 MediaPipe 制作的毛毡布娃娃互动网页。等五官落到脸部，再用本轮指定动作捕捉。

## 现在具备的功能

- 首页可以选择原有的 BLINK &amp; STITCH 拼脸游戏，或进入 DRAW YOUR FACE 绘画模式。
- 第一轮眨眼接住两只眼睛。第二轮接住一个鼻子，第三轮接住一张嘴，第四轮接住两条眉毛。这三轮都先张开一只手再握拳。
- 每轮只有对应种类的五官从上方自由落下，拥有不同颜色与形状。
- **五官可以固定在娃娃脸上任意位置**，包括嘴巴落在额头、眼睛落在鼻子附近；没有五官槽位限制。
- 每次指定动作只会接住一枚中心位于脸部椭圆内、最靠近脸中心的五官。
- 每轮完成后，保留已安装五官并自动进入下一轮。
- 完成后进入「表情模式」，安装的眼睛响应用户左右眼眨眼，嘴巴响应张嘴/微笑，眉毛响应抬眉，鼻子有轻微动作。**位置不影响功能**。
- 无摄像头时，空格模拟眨眼，G 模拟握拳。舞台下的按钮也可以模拟本轮动作。表情模式下可用空格测试表情。
- 摄像头权限先于 MediaPipe 网络加载申请，避免旧版无法弹出相机权限的问题。
- 界面显示相机及模型状态；如果模型下载失败，网页和手动模式仍可用。

## DRAW YOUR FACE 绘画模式

在镜面上选一个五官分类，再用鼠标、触控或单手捏合画线。食指控制光标，拇指与食指捏合开始画线，松开结束。橡皮擦只作用于当前分类。UNDO、REDO 和 CLEAR 可以管理绘制历史。

检测到人脸后，笔画会跟随脸部平移、倾斜和缩放。点 DONE 进入表情模式，左右眼、嘴巴和眉毛各自响应表情。摄像头未开启或人脸模型不可用时，可以继续画普通涂鸦。绘画数据保存在当前浏览器标签页的会话中，刷新后可继续编辑。

模式间共用一条摄像头流。可在任一模式或返回模式选择页时关闭摄像头。

## 文件

```
blink-stitch-prototype/
├── index.html               网页结构
├── style.css                手工毛毡效果、布局、动画
├── script.js                下落、轮次、MediaPipe、表情动画
├── hand-gestures.js         握拳识别与可调阈值
├── draw-face.js            绘画工具、捏合输入、人脸局部坐标和表情渲染
├── start-mac.command        macOS 本地服务器快捷脚本
├── start-windows.bat        Windows 本地服务器快捷脚本
├── models/
│   └── README.txt           本地人脸和手部模型的存放位置
└── scripts/
    └── download_model.py    可选：将模型下载到本地
```

## 最简单启动方法（无需 npm）

请用 VS Code / Codex 打开整个文件夹，终端运行：

```bash
python3 -m http.server 8000
```

在 Chrome 中打开：

```
http://localhost:8000
```

**不要直接双击 `index.html`，也尽量不要用 VS Code 内置网页预览。** 摄像头需要 localhost 或 HTTPS 的安全上下文。按 Ctrl+C 停止服务器。

点击右上角「启动摄像头」，允许访问后，两个模型会处理同一个视频流。握拳使用 `Open_Palm` 和 `Closed_Fist` 分类。

### MediaPipe 如何工作

- JS 和 WASM 从 unpkg 加载固定版本的 `@mediapipe/tasks-vision@1.1.1`。
- `.task` 模型优先从 `models/face_landmarker.task` 和 `models/gesture_recognizer.task` 加载。本地文件无法初始化时，才会尝试 Google 官方远程模型。
- 相机面板分别显示两个模型的来源（`LOCAL` 或 `REMOTE`）和初始化结果（`READY` 或 `FAILED`）。将指针移到状态文字上可查看实际 URL。
- MediaPipe 用 `outputFaceBlendshapes: true` 返回 `eyeBlinkLeft / eyeBlinkRight / jawOpen / mouthSmileLeft / mouthSmileRight / browInnerUp` 等表情系数。
- Gesture Recognizer 在 `VIDEO` 模式下可以用一只手触发握拳动作。每次触发前，同一只手需要先张开再合拢。

初始化识别时需要能访问 unpkg。模型切换到远程来源时还需要能访问 `storage.googleapis.com`。加载失败时可在 Chrome 开发者工具 Console 查看原因。

**可选：提前将官方模型保存到项目中**（网络正常时执行一次）：

```bash
python3 scripts/download_model.py gesture
python3 scripts/download_model.py face
```

脚本将通过完整性检查的模型保存到 `models/`。

## 从哪里改

在 `script.js` 中修改 `ROUNDS` 就能增减轮次，例如：

```js
const ROUNDS = [
  { type: 'eye', goal: 2, label: '眼睛', title: '两只眼睛', action: 'BLINK' },
  { type: 'nose', goal: 1, label: '鼻子', title: '一只鼻子', action: 'GRAB' },
  // ...
];
```

所有脸部捕捉位置由 `insideFace(part)` 的椭圆命中检测决定，**没有** eyeSlot / mouthSlot 这类固定位置。

眨眼灵敏度在 `analyzeFrame()` 调整：

```js
filteredBlink > .58   // 闭眼触发
filteredBlink < .26   // 睁眼复位
```

`hand-gestures.js` 中的 `GRAB_SETTINGS` 控制拳掌置信度、防抖和冷却时间。右侧相机卡显示模型状态、当前动作和最近一次识别结果。

下落速度在 `createPart()` 的 `fallSpeed:rand(95,135)` / `gravity:rand(14,28)` 修改，生成频率在 `renderFrame()` 的 `spawnClock>.9` 修改。

所有装上去的五官依然是独立 DOM 元素，表达式只依赖 `type`，不依赖 x/y 位置。可以把它们替换为 PNG / WebP 美术素材，原本的捕捉逻辑不需要大改。

## 当前原型的边界

- 布娃娃主体和五官使用透明 PNG，表情通过独立五官层的 CSS 变形呈现。
- 如果本机 Face Landmarker 检测不到眨眼，请确认整张脸清晰可见、光线充足，调整阈值或换用手动测试。
- 对于精致的独立左/右眼表情，已安装的首个眼睛绑定真实左眼、第二个绑定真实右眼，即使它们在脸上处于错位位置也不影响。
