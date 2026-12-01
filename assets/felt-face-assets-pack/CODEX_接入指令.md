# 给 Codex 的完整指令（复制以下内容到 Codex Agent）

请先阅读当前工作区的 index.html、script.js、style.css 和 README.md。当前项目是 BLINK & STITCH：MediaPipe Face Landmarker 识别眨眼，五官自由下落并可在脸部任意位置停止，分四轮完成后，表情控制已安装的五官。

我已经把毛毡素材包的 assets/ 文件夹复制到项目根目录，`assets/manifest.json` 包含全部素材的分类、中文标签、相对路径与尺寸，请读取它，不要手工猜测文件名。

请直接修改现有项目，替换「运行时由 CSS 绘制的五官」为上述 40 个独立透明 PNG。要求：

1. 核心功能必须原样保留：眼睛2个→鼻子1个→嘴巴1个→眉毛2个；五官随机生成并自然下落；只有当用户眨眼（或空格模拟）且五官处于娃娃脸部区域时才捕捉一个；捕捉点必须保留原始坐标，不能吸附到预设眼睛/鼻子/嘴巴位置；捕捉后的五官继续响应 MediaPipe 的表情系数。
2. 请重点检查 `script.js` 中的 `STYLES`、`FEATURE_SIZES`、`createPart()`、`positionPart()`、`freezePart()`、`insideFace()`、`updateExpressions()`。用 manifest 里的 `assets` 按 type 建立素材池；渲染时可用 `<img class="feature-art" src="...">`。`createPart()` 依然建立 `.feature` 容器，以保留 fall/capture/定位结构。不要把素材路径写成未经核实的 `/public/...`。
3. 为了不让下落时的 `transform: translate3d(...) rotate(...)` 覆盖表情 `transform`，把五官的「位置旋转」放在外层 `.feature`，把表情缩放/位移放在内层 `.feature-art` 或 `.feature-motion`。不要对同一个元素同时写两套 transform。
4. 眼睛在任何位置都响应眨眼，嘴巴在任何位置都响应张嘴/微笑，眉毛在任何位置都响应抬眉，鼻子可在皱鼻时轻微缩放或左右摆动。表情映射必须按 `type` / `side` 判定，绝不能通过摆放位置推断类别或左右侧。
5. 目前 PNG 是各自独立的静态造型，并非每款眼睛都提供同色闭眼帧，每款嘴巴也没有对应开合帧。先通过适度的 CSS `scaleY` / `scaleX`、位移、明暗或裁切等实现近似表情；不要误将随机闭眼素材当作某只已安装眼睛的对应帧。保留将来扩展表情成对素材的接口。
6. 保留摄像头启动后再初始化模型的流程、空格模拟眨眼、当前轮次提示、游戏复位和主要 DOM id。暂时不要重构 MediaPipe 核心、不要安装 React/Vue，也不要删除现有风格。
7. 新素材保留原始宽高比例，使用 `object-fit:contain`，给 eyes、noses、mouths、brows 各设合适显示尺寸。图片是贴片式的圆形边缘，不要额外加白底、边框或遮罩。
8. 图片加载失败时在 Console 打印缺失路径，并可 fallback 到旧 CSS 素材；不要让任何资源错误中断整个游戏。
9. 修改完成后运行已有项目的语法检查和必要测试，确认 4 个轮次可以通过空格完成、不会因素材替换中断；报告变更文件及仍需手工浏览器验证的功能。请直接修改文件，而非只输出代码建议。

请先列出你识别到的关键代码函数与预期修改清单，然后执行修改并核对。不要改动项目中与此任务无关的文件。
