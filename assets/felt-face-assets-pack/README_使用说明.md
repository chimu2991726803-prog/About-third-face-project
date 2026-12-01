# BLINK & STITCH · 毛毡五官独立素材包

本包由原先的五张 4×2 毛毡透明 PNG 素材表拆分而来，共 **40 个透明 PNG**：8 个 eyes、8 个 noses、8 个 mouths、8 个 brows、5 个 cheeks、3 个 decorations。

## 快速安装到原网站

1. 解压后找到 `felt-face-assets-pack/assets` 文件夹。
2. 将整个 `assets` 文件夹复制到 VS Code 打开的 `blink-stitch-prototype/` 项目根目录，和 `index.html`、`script.js`、`style.css` 并列。
3. 在浏览器直接打开这个包的 `preview.html` 可预览全部素材；将 `CODEX_接入指令.md` 的内容发给 Codex Agent，让它把 CSS 五官替换为图片，保留原游戏逻辑。
4. 改好后，仍按原先方式在 VS Code 终端运行 `python3 -m http.server 8000` 并在 Chrome 打开 `http://localhost:8000`。

## 文件说明

- `assets/eyes`：8 只独立眼睛贴片。
- `assets/noses`：8 种鼻子。
- `assets/mouths`：8 种嘴巴。
- `assets/brows`：8 种眉毛。
- `assets/cheeks`：5 种腮红。
- `assets/decorations`：3 种装饰。
- `assets/manifest.json`：机器可读清单，记录 `type`、`label`、`src`、`width`、`height`、以及可选 `state`。
- `source_sheets`：五张原始精灵图备份。
- `preview.html`：带文件名的素材图库，点击可复制相对路径。
- `CODEX_接入指令.md`：复制给 Codex 的完整接入说明。

## 核心提醒

**透明 PNG 已经真正分离成独立文件**，不是通过 CSS `background-position` 假分割。它们具有不同形状与宽高比例，请在 CSS 中使用 `object-fit:contain`。眼睛、嘴巴目前并非同款开合的逐帧配对素材；现阶段适合通过 CSS 变形实现基本表情，若要更真实的眨眼/开口动画需后续制作匹配帧。

## 相对路径示例

`assets/eyes/eye_01_brown_open.png`、`assets/noses/nose_01_triangle_pink.png`、`assets/mouths/mouth_02_tongue_open.png`。

## 使用范围

当前四轮游戏仅用到 eyes / noses / mouths / brows。腮红和装饰是后续可选扩展素材，不会自动新增游戏轮次。
