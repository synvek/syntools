# SynTools

[English](./README.md) | **简体中文**

**面向所有人的隐私优先、浏览器本地工具集 —— 开发者、办公用户与日常文档处理者皆宜。**

SynTools 把日常常用的工具收拢到同一入口：办公文档（Word / Excel / PowerPoint）、PDF 处理、图片与照片编辑、编解码、格式化、哈希、生成器等，全部在浏览器中运行。无需安装、无需账号，默认情况下**数据不会离开本机**。

您可在线使用: www.syntools.net

**桌面版（可选）** —— macOS（Apple Silicon / Intel）、Windows（x64 / ARM64）、Linux（deb / rpm / AppImage）安装包见 [Releases](https://github.com/synvek/syntools/releases/latest)。桌面版是同一套界面，可完全离线运行，不受浏览器内存上限约束，并能直接读写本地文件。

---

## 为什么选择 SynTools？

| 痛点                                     | SynTools 如何解决                   |
| ---------------------------------------- | ----------------------------------- |
| 工具散落在多个广告密集的网站             | 统一界面与单一搜索入口              |
| 敏感文本需上传到第三方服务器             | 默认纯前端本地计算                  |
| 常用工具反复搜索、收藏困难               | 收藏、最近使用与 ⌘K 搜索            |
| 改一个 .docx / .xlsx / .pptx 得装 Office | 浏览器内编辑器，无需安装与授权      |
| PDF、图片处理被注册和付费墙挡住          | 完整的 PDF 与图像工具集，免费且本地 |
| 合同、报表被迫上传到在线转换站           | 文件全程在本机解析与导出            |

**核心价值**

1. **隐私** — 除非工具明确需要服务端，处理均在浏览器内完成
2. **快速** — 静态站点 + 本地计算，输入即出结果
3. **一致** — 统一布局、输入输出面板、复制/下载与错误处理
4. **可扩展** — 注册表驱动的插件机制；新增工具只需一个目录 + 一行注册

### 适用人群

SynTools 从开发者工具箱起步，但早已不再只面向开发者：

- **开发者** — 编解码、格式化、正则、哈希、JWT、UUID、Cron …
- **文档与创作** — Word / Excel / PowerPoint 编辑器、**PDF 编辑器**（改原文、加批注、整理页面、存可续编工程）、流程图、脑图、Markdown 编辑器、LaTeX 公式编辑器、在线涂鸦画板，以及完整 PDF 工具集
- **设计与图像** — 带图层与 PSD 导出的照片编辑器，图片压缩 / 裁剪 / 水印、GIF 拆帧、批量图片 OCR（PaddleOCR），以及老照片修复（划痕折痕修补、去模糊、去黄校色、2×/4× 超分放大）
- **日常使用** — 计算器、单位换算、BMI、二维码、倒计时、图表生成

---

## 功能特性

- **150+ 工具**：覆盖编码、文本、格式化、加密哈希、时间日期、生成器、网络、文件、图片、音视频、PDF、办公文档、速查表等
- **全局搜索**：`⌘/Ctrl + K`，或在非输入状态下按 `/`
- **最近使用与收藏**：保存在本机 `localStorage`
- **亮色 / 暗色主题**：默认跟随系统，刷新无闪烁
- **国际化就绪**：9 种语言 —— 简体中文 / English / 繁體中文 / 日本語 / Français / Deutsch / Italiano / Español / Português
- **端侧 AI**：批量图片 OCR（PaddleOCR PP-OCRv6）与老照片修复（划痕/折痕修补、去模糊、去黄校色、2×/4× 超分）基于 ONNX Runtime Web 在浏览器内运行；模型自托管、SHA-256 校验、按需下载并缓存到本机 —— 照片不会上传
- **工具懒加载**：应用外壳保持轻量，各工具按需加载
- **静态部署**：支持 GitHub Pages、Vercel、Cloudflare Pages 等任意静态托管
- **桌面应用**：可选 Tauri 打包（macOS / Windows / Linux）
- **可选服务端工具**：IP 归属地（本机 IP、国家、省市、运营商）只出现在 Cloudflare Pages 的 PLUS 构建里；静态与桌面构建的注册表、路由与 sitemap 都不含它

---

## 工具分类

| 分类       | 示例                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 文档与创作 | 文字处理器（.docx）、电子表格（.xlsx、公式与多工作表）、幻灯片（.pptx 与放映）、代码编辑器、流程图（多页）、脑图（多画布）、照片编辑器（图层、蒙版、调整图层、PSD 导出）、Markdown 编辑器、LaTeX 公式编辑器、在线涂鸦画板——详见[文档与创作工具](#文档与创作工具) |
| 编码转换   | Base64、URL 编解码、Unicode、HTML 实体、ASCII 表、base16/32/58、摩斯、凯撒/ROT13/栅栏、转义/反转义、乱码修复                                                                                                                                                     |
| 文本处理   | 正则测试、文本对比、大小写转换、字数统计、拼音、简繁转换                                                                                                                                                                                                         |
| 格式化     | JSON / SQL / HTML / JS / CSS / XML 格式化、CSV↔JSON、代码压缩（CSS/HTML/JS/JSON）                                                                                                                                                                                |
| 加密哈希   | 哈希、HMAC、JWT 解析、密码生成/强度检测、AES、RSA 加解密与签名、密钥格式转换（PEM/DER/JWK/OpenSSH）、PBKDF2、CRC-32/Adler-32/FNV                                                                                                                                 |
| 时间日期   | 时间戳、日历、倒计时、秒表、Cron 解析/生成、时区转换                                                                                                                                                                                                             |
| 生成器     | UUID、二维码、条形码（Code 39/128/EAN-13）、ID 生成（ULID/NanoID/Snowflake/ObjectId）、随机字符串/数字、占位图、CSS 渐变                                                                                                                                         |
| 图片处理   | 压缩、裁剪、合并、水印、GIF 帧、SVG→PNG、Base64、ICO、九宫格切图、证件照、图片转 ASCII、**批量 OCR（PaddleOCR）**、**老照片修复（划痕修补、去模糊、校色、超分）**                                                                                                |
| PDF 工具   | **编辑器（改原文、批注、形状、页面整理）**、合并、拆分、旋转、加密/解密、压缩、文本提取、水印、批注、图文互转、页码、签名                                                                                                                                        |
| 网络       | IP 计算（VLSM）、CIDR、MAC、URL 解析、UA 解析/生成、HTTP 标头/请求、WebSocket 测试、随机端口                                                                                                                                                                     |
| 文件       | ZIP 打包/解压、文件切分/合并、批量重命名                                                                                                                                                                                                                         |
| 音视频     | 视频/音频转码（WebCodecs + Mediabunny）、视频转 GIF、字幕（SRT/WebVTT）转换                                                                                                                                                                                      |
| 速查表     | HTTP 状态码、MIME 类型、Git 命令                                                                                                                                                                                                                                 |
| 其他       | 计算器、单位换算、贷款/个税计算、MBTI、AI 提示词、Mermaid、图表生成 …                                                                                                                                                                                            |

完整列表见首页，或查看 `src/core/registry/index.ts`。

### 文档与创作工具

一组「文档级」编辑器与轻量创作工具，全部本地运行，内容不出本机。

| 工具             | 路由                        | 能力要点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PDF 编辑器       | `/tools/pdf-editor`         | 与 Office 工具共用的功能区：选中对象移动/缩放/改样式、文本框就地改字、高亮/形状/画笔/图章/签名/图片、页面增删重排旋转与从文件插页、页码页眉页脚水印；**保存为 `.pdfproj` 工程（对象仍可编辑）**或导出**扁平 PDF**，另可导出 Word（文本/图片/混合）、PNG/JPEG 与纯文本；草稿自动保存                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 文字处理器       | `/tools/rich-text-editor`   | Word `.docx` 导入导出、双模式 PDF 导出                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 电子表格编辑器   | `/tools/spreadsheet-editor` | Excel `.xlsx` 导入导出、公式、多工作表                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 幻灯片编辑器     | `/tools/slide-editor`       | PowerPoint `.pptx` 导入导出、Konva 画布编辑、放映                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 代码编辑器       | `/tools/code-editor`        | Prism 语法高亮、多语言格式化（Prettier）、10 套主题、行号与自动换行、查找替换（大小写/整词/正则）、行操作与快捷键、缩进引导线、括号配对与跳转、折叠标记、批量替换、样式化导出卡片（窗口样式/留白/圆角/阴影/背景/水印/指定行高亮/行号）、源码 / HTML / PNG / JPG / SVG 导出、复制 Markdown / 富文本 / 图片、压缩分享链接、草稿自动保存                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 流程图编辑器     | `/tools/flowchart-editor`   | 8 大图形库共 84 个图形，另支持图片 / 内置图标 / LaTeX 公式节点；连线支持**折点与正交自动布线**、标签就地编辑；21 个模板（真实缩略图）；**保留泳道的两段式自动布局**；**图形可调参数**（拖拽黄色调整顶点 / 面板滑块：折角、竖线宽、标签高、分栏高等）；**节点旋转 / 水平垂直翻转 / Shift 等比缩放**；**连线起止双标签与标签位置**、**UML 关系预设**（泛化·实现·依赖·聚合·组合）、连线跳线；**容器缩放联动子节点与折叠展开**；文本垂直对齐 / 行高 / 文字自动缩放 / 标签背景 / 超链接；**F1 快捷键帮助**与**全图文字搜索定位**；**标尺与可拉出的持久参考线**、纸张页边界、滚轮模式与画布背景 / 网格样式；大图虚拟化渲染；多选批量编辑、图层树拖拽、主题与格式刷；**多页 + 缩略图总览**（含页面复制）；Mermaid 与 Draw.io（多页）双向导入导出并支持**从 draw.io 直接粘贴**；PNG / JPEG / SVG / PDF / 分页打印 |
| 脑图编辑器       | `/tools/mindmap-editor`     | 键盘优先编辑、折叠分支、主题、**多画布 + 缩略图总览**、PNG/SVG/Markdown 导出                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 照片编辑器       | `/tools/photo-editor`       | 非破坏性图层（编组 / 蒙版 / 调整图层 / 智能对象）、选区裁剪、调色滤镜、历史面板、**PSD 导出**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Markdown 编辑器  | `/tools/markdown-preview`   | 语法高亮编辑、GFM 实时预览、编辑 / 分屏 / 预览三种视图、同步滚动、大纲导航、字数统计、打开与保存 `.md`、单文件 HTML 导出、草稿自动保存                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| LaTeX 公式编辑器 | `/tools/latex-editor`       | 快捷符号与经典公式、KaTeX 预览、PNG / JPG / SVG 导出                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 在线涂鸦画板     | `/tools/doodle-board`       | 画笔 / 荧光笔 / 橡皮（支持压感）、形状与自由多边形、文字、吸管取色、前景与背景色、整体移动与缩放（10–800%）、网格或透明画布、撤销重做、PNG / 透明 PNG / JPG 导出、草稿自动保存                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

共同特性：各编辑器默认把草稿自动存入 `localStorage`；**文档级编辑器**的导出结果保持目标格式可继续编辑（`.docx` / `.xlsx` / `.pptx` / `.pdfproj` / PNG·SVG / PSD）；有多页 / 多画布的编辑器另提供缩略图总览与 `Ctrl/⌘ + PageUp / PageDown` 翻页；流程图与照片编辑器还可导出可续编的工程 JSON。**轻量创作工具**（Markdown 编辑器、LaTeX 公式编辑器、在线涂鸦画板）提供实时预览与快捷排版，导出文本 / PNG / SVG；其中 Markdown 编辑器与在线涂鸦画板同样保留本地草稿，LaTeX 编辑器即时渲染、不留草稿。

工具路由保持稳定：少数历史 id 会沿用旧值，以免破坏既有链接与书签（例如 Markdown 编辑器仍位于 `/tools/markdown-preview`）。

---

## 技术栈

| 层级     | 选型                                  |
| -------- | ------------------------------------- |
| 语言     | TypeScript（strict）                  |
| UI       | React 18                              |
| 构建     | Vite 6                                |
| 路由     | React Router 7                        |
| 样式     | Tailwind CSS 3（`darkMode: 'class'`） |
| 状态     | Zustand                               |
| 国际化   | i18next / react-i18next               |
| 单元测试 | Vitest + Testing Library              |
| E2E      | Playwright                            |
| 包管理   | pnpm 11                               |

架构为**注册表驱动（Registry-Driven）**：侧边栏、首页卡片、搜索索引与路由均由 `src/core/registry/index.ts` 中的单一 `tools` 数组派生。

---

## 环境要求

| 依赖    | 版本                             |
| ------- | -------------------------------- |
| Node.js | ≥ 20（推荐 22.x）                |
| pnpm    | 11.x（由 `packageManager` 锁定） |

如需启用 Corepack：

```bash
corepack enable
```

Docker ≥ 24 仅在需要容器化部署时使用（见下文「部署」章节）。

---

## 快速开始

```bash
pnpm install
pnpm dev
```

打开 [http://localhost:9999](http://localhost:9999)。

### 常用脚本

| 命令                      | 说明                                                     |
| ------------------------- | -------------------------------------------------------- |
| `pnpm dev`                | 启动 Vite 开发服务器                                     |
| `pnpm build`              | 类型检查（`tsc -b`）+ 生产构建                           |
| `pnpm preview`            | 本地预览生产构建产物                                     |
| `pnpm test`               | 运行单元测试（Vitest）                                   |
| `pnpm test:watch`         | Vitest 监听模式                                          |
| `pnpm e2e`                | 运行 Playwright 端到端测试                               |
| `pnpm lint`               | ESLint 检查（零警告策略）                                |
| `pnpm lint:fix`           | ESLint 自动修复                                          |
| `pnpm format`             | Prettier 格式化写入                                      |
| `pnpm format:check`       | Prettier 检查                                            |
| `pnpm typecheck`          | 仅 TypeScript 类型检查                                   |
| `pnpm size`               | 包体积预算检查                                           |
| `pnpm version:sync`       | 以 `package.json` 为准同步 Cargo / Tauri 版本            |
| `pnpm version:check`      | 校验各处版本是否一致（CI 守卫）                          |
| `pnpm ort:sync`           | 同步 ONNX Runtime Web 加载器与分片 WASM 到 `public/ort/` |
| `pnpm ocr:sync`           | 下载并校验 PaddleOCR 模型到 `public/ocr/`                |
| `pnpm photo-restore:sync` | 下载、校验并分片照片修复模型到 `public/photo-restore/`   |

`pnpm dev` 与 `pnpm build` 会自动执行这三个资产同步脚本（`predev` 为可选模式，`prebuild` 为严格模式）。下载源缓存在 `.cache/`；`public/ort`、`public/ocr` 与 `public/photo-restore` 为生成物且已加入 `.gitignore`，因此首次构建需要能访问 Hugging Face（照片修复模型可用 `PHOTO_RESTORE_SOURCE_BASE` 指定镜像；`--only=<model-id>` 只同步单个模型）。

提交前钩子（Husky + lint-staged）会对暂存文件执行 `eslint --fix` 与 `prettier --write`。

**版本号** —— 以 `package.json` 为唯一来源：`pnpm version:sync` 会把版本写入 `src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 与 `src-tauri/tauri.conf.json`；`pnpm version:check` 在版本不一致时报错，并已接入 CI。使用 `pnpm version <patch|minor|major>` 升版本时会通过 npm `version` 生命周期钩子自动同步。

---

## 项目结构

```
syntools/
├── index.html                 # 入口 + 内联主题初始化（防首帧闪烁）
├── vite.config.ts             # Vite + Vitest（@ → src）
├── vercel.json                # SPA 重写 + 安全响应头
├── Dockerfile                 # 两阶段构建：pnpm build + nginx
├── docker-compose.yml         # 自托管容器部署
├── docker/nginx.conf          # SPA 回退、安全响应头、缓存策略
├── .dockerignore              # 隔离宿主机构建产物
├── .github/workflows/         # CI、Cloudflare Pages 部署、GHCR 镜像发布
├── public/
│   ├── ocr/                   # 同步的 PaddleOCR 模型（生成物，已 gitignore）
│   ├── ort/                   # 同步的 ONNX Runtime Web 加载器 + 分片 WASM（生成物）
│   └── photo-restore/         # 同步的照片修复模型，16 MiB 分片（生成物）
├── e2e/                       # Playwright 端到端用例
├── scripts/                   # 体积预算、预渲染（页面 / sitemap / llms.txt）、文案注入、模型同步
├── src-tauri/                 # 可选的 Tauri 桌面外壳
└── src/
    ├── main.tsx
    ├── app/                   # 应用外壳：布局、首页、搜索、路由
    ├── core/                  # 类型、注册表、通用 UI、hooks、PDF 辅助、ONNX 运行时/模型加载（core/ml）
    ├── stores/                # 主题与语言、最近使用、收藏
    └── tools/                 # 每个工具一个目录
        ├── _template/         # 可复制的起步模板
        └── <tool-id>/
            ├── index.ts       # ToolMeta
            ├── *Tool.tsx      # 懒加载 UI
            ├── core.ts        # 纯函数逻辑（ToolResult）
            ├── worker.ts      # 可选：端侧 ML 的模块 Worker
            ├── draft.ts       # 可选：localStorage 草稿（编辑器类）
            └── core.test.ts
```

---

## 新增工具

1. 将 `src/tools/_template` 复制为 `src/tools/<your-id>`。
2. 在 `core.ts` 中实现返回 `ToolResult<T>` 的纯函数（预期错误不要抛异常）：

   ```ts
   type ToolResult<T> = { ok: true; value: T } | { ok: false; error: string };
   ```

3. 在 `index.ts` 填写 `ToolMeta`（`id`、`name`、`description`、`category`、`keywords`、`icon`、懒加载 `component`）。
4. 使用通用组件构建 UI（`IOTextArea`、`CopyButton`、`FileDropZone` 等）。
5. 在 `src/core/registry/index.ts` 追加一行注册。
6. 补充 `core.test.ts`（核心逻辑覆盖率目标 ≥ 80%）。
7. 运行 `pnpm test && pnpm lint`。

注册完成后，`/tools/<id>`、侧边栏分组、首页卡片、⌘K 搜索、预渲染页面、`sitemap.xml` 与 `llms.txt` 都会自动生效。

如果工具需要后端，请设置 `mode: 'server'` 并把它挂在 `PLUS_MODE` 之后，参照 `src/tools/ip-location/` —— 见下文「服务端工具（PLUS 模式）」。此时页面描述会自动改用 `SERVER_TOOL_DESCRIPTION_SUFFIX`，而不是「纯前端处理」那一句。

---

## 隐私与安全

- 客户端工具仅在浏览器内处理输入 —— 文本、办公文档、PDF 与图像皆然，不得将用户内容发送到远端。
- 端侧 AI 工具（OCR 与照片修复）不会上传用户图片：ONNX 模型与运行时全部自托管在 `/ocr/`、`/ort/` 与 `/photo-restore/` 下，仅在首次使用时下载、经 SHA-256 校验后缓存在 Cache Storage。模型下载是它们唯一的网络请求。
- 收藏、最近使用与主题偏好保存在 `localStorage`（`syntools:*` 键），编辑器草稿同样只存本机。
- 生产环境安全响应头（CSP、COOP、Referrer-Policy 等）配置于 `vercel.json`。
- 服务端工具会在数据离开浏览器前明确标注：`ToolMeta.mode = 'server'` 会让页面带上「需服务端」徽章、把 SEO 描述换成明确写出同源接口的那一句，并要求工具必须挂在 `PLUS_MODE` 之后（见下文「服务端工具（PLUS 模式）」）。目前只有「IP 归属地」，它不发送任何文件内容，只请求访客自己的归属地。

---

## 性能预算

| 指标                     | 预算                                                |
| ------------------------ | --------------------------------------------------- |
| 首屏入口资源（gzip）     | ≤ 196 KB（仅外壳 + 工具元数据，各工具文案按需加载） |
| 单个懒加载 chunk（gzip） | ≤ 500 KB（Univer / exceljs 等重依赖 ≤ 2 MB）        |

由 `pnpm size`（`scripts/check-bundle-size.mjs`）强制校验。工具必须通过 `component: () => import(...)` 懒加载，避免进入首屏包；重量级第三方依赖应落在工具自己的异步 chunk 里（例如照片编辑器只在导出 PSD 时才载入 `ag-psd`）。图标优先使用内置 `Icon` 组件，勿引入大型图标库。

**语言资源分两段加载。** 每种语言拆成外壳（`locales/<lang>.ts`：导航、首页、搜索 + `toolsMeta.*`）与工具文案包（`locales/<lang>.tools.ts`：`tools.*` 命名空间，占语言包约 82%）。`zh`/`en` 外壳随首屏发出，其余语言的 `tools.*` 在进入工具页时与工具自身的 chunk 并行拉取。因此首页与无工具的页面不必为 156 个工具的 UI 文案买单，而工具页首帧仍然是完整译文。

### 媒体引擎（WebCodecs + Mediabunny）

音视频工具（`video-convert`、`audio-convert`、`video-to-gif`）用浏览器原生的 **WebCodecs** 做编解码、[Mediabunny](https://mediabunny.dev) 做容器解封装与封装。没有需要下载的 wasm 运行时：第一次转换就能开始，编解码可硬件加速，抽帧时间点精确。

**为什么不再有 ffmpeg.wasm。** 公开发布的 `@ffmpeg/core-mt` 是 GPL 构建（`--enable-gpl --enable-libx264 --enable-libx265`），随包分发就等于给每一个商业构建套上 GPL 的源码开放义务。因此它被移除，而不是留作兜底。代价说清楚：少数老旧编码与容器不再支持，这类文件会明确报错，而不是静默降级。输出格式完全取决于浏览器提供的编码器 —— Chrome 只带 AAC 与 Opus，因此 MP3、FLAC 两个目标会在下拉框里标为不可用，而不是让用户点完才失败。详见 `plan/license-audit.md`。

由于不再需要 `SharedArrayBuffer`，站点**不再做跨域隔离** —— `vercel.json`、`public/_headers` 与 Vite dev/preview 里的 `COOP`/`COEP` 已删除。CSP 仍保留 `'wasm-unsafe-eval'`（站内 wasm 模块，如代码高亮）以及 `worker-src`、`img-src`、`media-src`、`connect-src` 的 `blob:`/`data:`（画布与 object URL 预览）。所有资源仍保持同源。

---

## 端侧 AI（OCR 与照片修复）

两个 AI 工具都通过 **ONNX Runtime Web 1.31.1**（支持 WebGPU 的 `jsep` 构建，可回退 WASM）在独立的模块 Worker 内运行 ONNX 模型，界面保持流畅，图片不离开浏览器。运行时与模型文件自托管并在构建期生成：

- `public/ort/1.31.1/` —— ORT 的 `.mjs` 加载器以及 29.5 MB 的 WASM 二进制，切成两个 16 MiB 分片（Cloudflare Pages 拒绝超过 25 MiB 的单文件），经 SHA-256 校验并缓存于 `syntools-ort-runtime-v1.31.1`。
- `public/ocr/v1/models/` —— PaddleOCR PP-OCRv6 检测、识别与字典文件，提供 `tiny`（约 6 MB）与 `small`（约 31 MB）两档，缓存于 `syntools-ocr-assets-v1`。
- `public/photo-restore/v1/models/` —— 5 个 ONNX 模型（合计约 176 MiB，16 MiB 分片），按分片缓存于 `syntools-photo-restore-assets-v1`。

分片只在功能需要对应模型（或共享运行时）时才下载；照片修复会在首次下载前弹出预检弹窗列出缺失模型与体积，OCR 则在进度区域显示下载进度。运行时不会向 Hugging Face 或 CDN 发起任何请求。

### 图片 OCR（批量）— `/tools/image-ocr`

拖入或粘贴最多 20 张图片（PNG / JPEG / WebP / BMP / AVIF，单张 ≤ 20 MB）。长边超过 4096 px 的图片会先缩小再识别，界面会提示缩小后的尺寸。可选快速的 **v6 tiny**（约 6 MB）或高精度的 **v6 small**（约 31 MB，完整字典）模型；每张图片的结果可继续编辑、复制，并可下载合并文本或单张 TXT。识别在 Web Worker 中运行，Worker 不可用时回退到页面主线程。

### 照片修复 — `/tools/photo-restore`

每次处理一张照片（JPEG / PNG / WebP，≤ 50 MB；导入时自动应用 EXIF 方向；工作长边上限 2048 px；输出上限 16 百万像素）。模型按需下载，首次下载前会显示预检弹窗：

| 模块            | 模型 / 方案                                                  | 首次下载       | 说明                                                                                                                            |
| --------------- | ------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 超分            | Swin2SR lightweight 2× / real-world 4×                       | 6.8 MB / 18 MB | 192 px 分块 + 16 px 重叠，控制峰值内存                                                                                          |
| 划痕 / 折痕修补 | MI-GAN（小区域）/ LaMa（大区域，优先 WebGPU，失败回退 WASM） | 28 MB / 35 MB  | 先用画笔涂抹蒙版（6–96 px，可撤销单笔或清除）再修补；自动模式按选区大小选模型                                                   |
| 自动校色去黄    | 纯 TypeScript 色阶拉伸 + 色偏中和                            | 无             | 即时完成，无需下载                                                                                                              |
| 去模糊          | OpenCV NAFNet（分块，固定 WASM）                             | 88 MB          | 384 px 分块 + 48 px 重叠（不足 384 px 的边缘补齐）；不改变尺寸；低配设备隐藏；该图在 ORT WebGPU 下会输出错乱像素，已固定用 WASM |

画布支持缩放/平移、100% 检查、分屏对比与蒙版涂抹模式；历史记录保留原图外加最多 4 个检查点，支持撤销/重做。导出经 Canvas 重新编码为无损 PNG 或 JPEG（92%），会剥离 EXIF 等元数据。缓存面板会显示各模型是否已缓存，并可清空照片修复与运行时缓存。

**首版已知限制**：一次只处理一张照片，不含自动划痕检测、批量处理与视频；划痕修补、去模糊与超分属于 AI 推测补全，结果可能与原貌不同，请保留原图自行判断。人脸增强（GFPGAN/YuNet）与黑白上色（DDColor）因训练数据条款（FFHQ 为 CC BY-NC-SA 4.0、Places2 衍生数据）不适合商业产品而移除；CodeFormer 因 S-Lab 非商用许可从未内置。详见 `THIRD-PARTY-NOTICES.md`。

默认 E2E 会用真实模型覆盖 Swin2SR、MI-GAN、取消与损坏分片重试；`PHOTO_RESTORE_HEAVY=1 pnpm e2e e2e/photo-restore.spec.ts` 还会运行真实的 LaMa 与 NAFNet 去模糊检查。

---

## 多语言与 SEO（两条语言树）

界面支持 9 种语言，但**只有 en 与 zh 拥有独立 URL**：

| 路径                                        | 语言     | `<html lang>` |
| ------------------------------------------- | -------- | ------------- |
| `/`、`/tools/<id>/`、`/pricing/` …          | 英文     | `en`          |
| `/zh/`、`/zh/tools/<id>/`、`/zh/pricing/` … | 简体中文 | `zh-CN`       |

**为什么必须这么做。** 整站原先只有一条 URL 前缀，`<html lang>`、`title` 与 `description` 全部写死成简体中文 —— 于是 Bing / Google 抓到的唯一结论是「这是一个中文站」，9 种界面语言对搜索引擎等于不存在。给 9 种语言各建 162 条路径（1400 多个页面）换不来同等收益，因此只给两个主要语言建路径，其余 7 种继续靠客户端切换。

- 预渲染（`scripts/prerender.ts`）把两棵树都写入 `dist/`，每条页面带自己的 `title` / `description` / `og:locale` / JSON-LD `inLanguage`
- 每条页面有 `hreflang` 三向互指（`en` / `zh-CN` / `x-default`），`sitemap.xml` 里每条 URL 也带 `xhtml:link` alternates
- 站内链接由 `core/components/LocaleLink.tsx` 与 `useLocalizedPath()` 自动补前缀，漏写一处就等于把用户甩回另一种语言
- `core/seo/meta.ts` 在路由或语言变化时同步 `<html lang>`、`meta description`、`og:locale`、`canonical` 与 hreflang —— 这既是无障碍要求（屏幕阅读器与字体 fallback 依赖 `lang`），也避免 head 与页面内容自相矛盾
- SEO 文案集中在 `core/seo/copy.ts`（运行期）与 `core/seo/sections.ts`（只给预渲染的正文小节），后者不进首屏包
- 旗舰 AI 工具（`photo-restore`、`image-ocr`）在 `core/seo/toolGuides.ts` 中按 SEO 语言手写指南（带关键词的 `seoTitle` / `seoDescription`、功能列表、使用步骤、FAQ）。预渲染把指南写进静态 shell，并输出 `HowTo` + `FAQPage` JSON-LD 以及 `WebApplication` 上的 `featureList` 与 `screenshot`；运行期由 `core/seo/ToolGuide.tsx` 以懒加载 chunk 在工具下方渲染同一份文案，保证可见内容与结构化数据一致。`meta.ts` 在命中指南时换用指南标题与描述
- 这些工具的专属分享图放在 `public/og/<toolId>.png`（用 `pnpm og --only=photo-restore,image-ocr` 生成），预渲染优先于默认卡片
- 语言由路径决定：`/zh/…` 一律中文；无前缀路径按「用户显式选择 → 系统/浏览器检测 → 英文」解析。**不做**按 `navigator.language` 的自动重定向 —— 那种做法对爬虫接近「隐藏内容」，是 Google 明确警告过的 cloaking 模式
- **面向生成式引擎（GEO）**的抓取入口是构建产出的 `dist/llms.txt`（`core/seo/llms.ts`）：遵循 llms.txt 提案的 H1 + blockquote + `## 分节` 结构，每个工具一行「名称 + 一句话说明 + 绝对 URL」，与页面 meta 用同一句文案。它由注册表生成，新工具不可能漏登记 —— 与 `sitemap.xml` 生成而非手写的理由相同。事实列表还写明本地 AI 工具使用的自托管 ONNX 模型（Swin2SR、MI-GAN/LaMa、NAFNet、PaddleOCR）以及模型缓存后可离线使用
- 服务端工具不会继承「纯前端」后缀：`core/seo/copy.ts` 的 `toolDescriptionSuffix(tool.mode, lang)` 会换成说明同源接口的那一句，且 `scripts/prerender.ts` 与运行时 head 同步共用它，预渲染 HTML 与 SPA 不会互相矛盾；`llms.txt` 同样据注册表写出这唯一一次服务端调用，而不是靠开关猜
- 首页带 `WebSite` + `Organization` 的 JSON-LD，工具页带 `WebApplication` + `BreadcrumbList`（有指南的 AI 工具额外输出 `HowTo` + `FAQPage`）；**不加** `SearchAction`，因为 ⌘K 搜索是纯前端面板、没有可指向的 `?q=` URL。`pnpm check:seo` 会校验线上站点，包括 AI 工具的结构化数据、专属 `og:image`、可抓取指南与 `llms.txt` 中的 AI 事实

---

## 部署

构建产物为 `dist/` 下的静态 SPA。`pnpm build` 还会把首页、全部工具页与静态页按 **en / zh 两种语言**预渲染为静态 HTML（共 324 个页面，`scripts/prerender.ts`），并生成带 `hreflang` alternates 的 `sitemap.xml`、`llms.txt`、`robots.txt` 与 `404.html`，让搜索引擎首次抓取即拿到真实内容。

**模型资产** —— OCR 模型、ONNX Runtime Web 文件与照片修复模型会在构建前同步进 `public/`，因此 `dist/` 在 JS 之外还包含约 240 MB 的静态资产。首屏不会加载它们；浏览器只在某个功能需要时按分片拉取并缓存到 Cache Storage。每个文件都切在 16 MiB 以下（静态托管单文件上限为 25 MiB）。自托管与 Docker 构建同源提供这些文件，AI 工具运行时无需任何外部请求。

**Vercel** — `vercel.json` 已配置 `buildCommand`、`outputDirectory`、SPA 重写与安全响应头（`BASE_PATH` 默认为 `/`）。

**Cloudflare Pages** — 用 `pnpm build:cf` 构建：除了构建期注入埋点端点，还会设置 `PLUS_MODE=true`，注册依赖服务端的工具（目前是「IP 归属地」，由 `functions/api/ip-info.ts` 提供），并把 `functions/` 一起部署。普通构建、GitHub Pages 与桌面版保持纯前端，不带这个工具也不带接口。同步的 OCR、运行时与照片修复资产都切成 16 MiB 分片，没有任何文件接近 Pages 单文件 25 MiB 的上限；构建机需要能访问 Hugging Face 来获取这些资产（照片修复模型可用 `PHOTO_RESTORE_SOURCE_BASE` 指定镜像）。

**其他托管** — 托管 `dist/`，将未知路径重写到 `index.html`，并对带 hash 的 `/assets/*` 做长缓存。若部署到 GitHub 项目站子路径，可用 `pnpm build:pages`（设置 `BASE_PATH=/syntools/`）。

```bash
pnpm build
pnpm build:cf   # Cloudflare Pages：埋点端点 + PLUS_MODE（服务端工具）
pnpm preview    # 可选：本地预览
```

### 服务端工具（PLUS 模式）

`PLUS_MODE=true`（由 `pnpm build:cf` 设置）会注册需要后端的工具，并把 `functions/` 与 `dist/` 一起部署。目前只有一个：

| 组成   | 位置                                                                       |
| ------ | -------------------------------------------------------------------------- |
| 工具页 | `src/tools/ip-location/` —— 本机 IP、国家、省份、城市、运营商              |
| 接口   | `functions/api/ip-info.ts` —— 仅 GET，返回调用者自己的 `request.cf` 归属地 |
| 开关   | `src/core/config/plusMode.ts`，读 `import.meta.env.VITE_PLUS_MODE`         |
| 注册   | `src/core/registry/index.ts` 里的 `...(PLUS_MODE ? [ipLocationTool] : [])` |

接口不接受 `?ip=` 参数，因此不可能被当成公共 IP 查询服务；不写日志、不下 Cookie、返回 `cache-control: no-store`，也不调用第三方 IP 库 —— 访客地址不离开 Cloudflare。`pnpm dev` 没有 Functions 运行时，请用 `wrangler pages dev` 或预览部署验证。

开关关闭时（以及 `pnpm build`、`build:pages`、`tauri:build` 等所有其它构建），工具不会出现在注册表、路由、sitemap 与 `llms.txt` 中，既不下载也不发请求。

SEO / GEO 与其它页面一样自动生成：`/tools/ip-location/` 与 `/zh/tools/ip-location/` 会带着自己的标题、描述与 JSON-LD 预渲染；描述后缀取自 `SERVER_TOOL_DESCRIPTION_SUFFIX`，`llms.txt` 也会多出一条说明「唯一一次同源接口调用」的事实。线上校验用 `PLUS_MODE=1 pnpm check:seo`（额外两条检查：页面不得再声称纯前端、`llms.txt` 必须收录该工具）。分享图可选：`PLUS_MODE=true pnpm og --only=ip-location` 生成 `public/og/ip-location.png`（服务端工具的卡片脚注不同）。

### Docker（自托管）

`Dockerfile` 采用两阶段构建：`node:22-alpine` 通过 Corepack 锁定的 pnpm 安装依赖并执行 `pnpm build`，随后把静态产物 `dist/` 复制进 `nginx:alpine`。最终镜像不含 Node.js 与源码。`docker/nginx.conf` 直接托管 324 个预渲染页面，施加与 `vercel.json` 一致的 CSP 与安全响应头，并把未知路径回退到 `index.html` 交给前端路由。由于模型资产在构建时会同步进 `public/`，镜像构建需要能访问 Hugging Face（照片修复模型可在构建环境设置 `PHOTO_RESTORE_SOURCE_BASE`），最终镜像也会随模型体积增大；构建完成后 OCR 与照片修复功能无需任何外发请求即可使用。

#### 使用 GHCR 预构建镜像

`.github/workflows/docker-publish.yml` 会把多架构镜像（`linux/amd64` + `linux/arm64`，Apple Silicon Mac 可原生运行）发布到 `ghcr.io/synvek/syntools`。该工作流**仅手动触发**（`Actions → Publish Docker image to GHCR → Run workflow`），从 `package.json` 读取版本号，每次运行打上 `<version>`（如 `0.18.0`）、`sha-<short>` 与 `latest` 三个标签，并在结束后校验推送镜像的 `/healthz`。

```bash
docker pull ghcr.io/synvek/syntools:latest
docker run -d --name syntools -p 8080:80 ghcr.io/synvek/syntools:latest
# 或固定为构建时从 package.json 读取的版本
docker run -d --name syntools -p 8080:80 ghcr.io/synvek/syntools:0.18.0
```

公开包支持匿名拉取，无需登录；若包仍为私有，需要用具备 `read:packages` 权限的 PAT 登录：

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u <你的用户名> --password-stdin
```

新发布的 GHCR 包默认是私有的，组织 owner 可在 **Packages → syntools → Package settings → Danger Zone → Change visibility → Public** 中改为公开（公开后无法再改回私有）。若要在 Compose 中使用该镜像，把 `docker-compose.yml` 中的 `build:` 块替换为 `image: ghcr.io/synvek/syntools:latest`。

发布镜像使用下表的默认构建参数（`SITE_URL=https://www.syntools.net`、`BASE_PATH=/`、埋点关闭）。如需自定义，可在运行工作流前设置仓库变量 `SITE_URL` / `BASE_PATH` / `VITE_ANALYTICS_ENDPOINT`，或改为本地构建。

#### 本地构建

```bash
docker compose up -d --build
# 也可以直接构建运行
docker build -t syntools:local .
docker run -d --name syntools -p 8080:80 syntools:local
```

打开 [http://localhost:8080](http://localhost:8080)，容器提供 `/healthz` 健康检查端点。

构建期参数（Compose 从 `.env` 或环境变量读取；直接用 `docker build` 时用 `--build-arg NAME=value`）：

| 变量                      | 默认值                     | 说明                                                      |
| ------------------------- | -------------------------- | --------------------------------------------------------- |
| `SITE_URL`                | `https://www.syntools.net` | `sitemap.xml`、`canonical` 与 `hreflang` 使用的站点根地址 |
| `BASE_PATH`               | `/`                        | 子路径部署，如 `/syntools/`                               |
| `VITE_ANALYTICS_ENDPOINT` | 空                         | 可选埋点端点，留空即完全关闭埋点                          |
| `PORT`                    | `8080`                     | Compose 映射到宿主机的端口（容器内固定监听 80）           |

`SITE_URL` 与 `BASE_PATH` 会写入预渲染 HTML，修改后必须重新构建镜像。容器按 `/` 根路径提供服务；若把 `BASE_PATH` 设为子路径，需由前面的反向代理剥离该前缀（页面生成的资源 URL 仍带子路径）。HTTPS 也建议在同一代理上终结。

### 桌面应用（Tauri）

需已安装 [Rust](https://www.rust-lang.org/tools/install) 与各平台系统依赖（见 [Tauri 前置条件](https://v2.tauri.app/start/prerequisites/)）。

```bash
pnpm tauri:dev     # 开发：Vite + 桌面窗口热更新
pnpm tauri:build   # 产物在 src-tauri/target/release/bundle/
```

桌面外壳会打包 `dist/`（包含同步好的 OCR、运行时与照片修复资产），因此安装后的桌面应用可以完全离线使用 OCR 与照片修复；安装包体积也会相应增加模型大小。

CI 会在 **Linux / Windows / macOS** × **x64 / arm64**（共 6 个 runner）上执行 `pnpm tauri:build`，并上传各平台安装包产物。

发布方式：在 Actions 中手动运行 **CI** 工作流即可（Run workflow），**无需填写任何参数** —— 版本号从 `package.json` 读取，缺失时自动创建 `v<version>` 标签，并把各平台安装包汇总为一个草稿 Release。

---

## 参与贡献

1. Fork / clone 并创建功能分支。
2. 遵循工具模板与 TypeScript / ESLint / Prettier 规范。
3. 框架层勿引入工具专用第三方依赖（放到 `src/tools/*`）。
4. 提交 PR 前确保 `pnpm test`、`pnpm lint`、`pnpm typecheck` 通过。

---

<p align="center">
  <sub>为每一位需要快速、私密、本地工具的人而建 —— 从代码片段到办公文档与 PDF。</sub>
</p>
