# SynTools

**English** | [简体中文](./README.zh-CN.md)

**A privacy-first, browser-local toolkit for everyone — developers, office users, and anyone handling documents.**

SynTools is a unified collection of everyday utilities — office documents (Word / Excel / PowerPoint), PDF processing, image & photo editing, encoding, formatting, hashing, generators, and more — that run entirely in your browser. No install, no account, and by default **your data never leaves the device**.

You can access online: www.syntools.net

**Desktop app (optional)** — installers for macOS (Apple Silicon / Intel), Windows (x64 / ARM64) and Linux (deb / rpm / AppImage) are on the [releases page](https://github.com/synvek/syntools/releases/latest). The desktop build runs the same UI fully offline, with no browser memory ceiling and direct local file access.

---

## Why SynTools?

| Pain point                                         | How SynTools helps                                  |
| -------------------------------------------------- | --------------------------------------------------- |
| Tools scattered across many ad-heavy sites         | One consistent UI and a single search entry         |
| Uploading sensitive text to third-party servers    | Pure client-side computation (default)              |
| Re-finding the same utilities every day            | Favorites, recent history, and ⌘K search            |
| Editing a `.docx` / `.xlsx` / `.pptx` needs Office | Browser-based editors — no install, no license      |
| PDF and image tasks behind sign-up or paywalls     | Full PDF and photo toolsets, free and local         |
| Contracts or reports uploaded to online converters | Files are parsed and exported on-device, end to end |

**Core values**

1. **Privacy** — processing stays in the browser unless a tool explicitly needs a server
2. **Speed** — static site + local compute; results appear as you type
3. **Consistency** — shared layout, IO panels, copy/download, and error handling
4. **Extensibility** — registry-driven plugins; add a tool with one directory + one registration line

### Who is it for?

SynTools started as a developer toolbox, but it is no longer developer-only:

- **Developers** — encoding, formatters, regex, hashes, JWT, UUIDs, cron, …
- **Documents & creative work** — Word / Excel / PowerPoint editors, a full **PDF editor** (fix text, annotate, manage pages, save an editable project), flowcharts, mind maps, Markdown editor, LaTeX formulas, whiteboard
- **Design & media** — photo editor with layers and PSD export, image compress / crop / watermark, GIF frames, batch image OCR with PaddleOCR, and old-photo restoration (scratch/crease repair, deblurring, color cast correction, 2×/4× upscaling)
- **Everyday tasks** — calculators, unit & length converters, BMI, QR codes, countdowns, charts

---

## Features

- **150+ tools** across encoding, text, formatting, crypto, datetime, generators, network, file, image, media, PDF, office documents, cheatsheets, and more
- **Global search** — `⌘/Ctrl + K` or `/` (when not typing in an input)
- **Recent & favorites** — stored in `localStorage` on your machine
- **Light / dark theme** — system preference by default, no flash on load
- **i18n-ready** — 9 locales: 简体中文 / English / 繁體中文 / 日本語 / Français / Deutsch / Italiano / Español / Português
- **On-device AI** — batch image OCR (PaddleOCR PP-OCRv6) and old-photo restoration (scratch/crease repair, deblurring, color correction, 2×/4× upscaling) run in the browser with ONNX Runtime Web; models are self-hosted, SHA-256 verified, downloaded on demand and cached locally — photos are never uploaded
- **Lazy-loaded tools** — the app shell stays small; each tool loads on demand
- **Static deploy** — works on GitHub Pages, Vercel, Cloudflare Pages, or any static host
- **Desktop app** — optional Tauri packaging for macOS / Windows / Linux
- **Optional server-backed tool** — IP location (own IP, country, province, city, carrier) exists only in the Cloudflare Pages PLUS build; static and desktop builds keep it out of the registry, the router and the sitemap

---

## Tool categories

| Category             | Examples                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Documents & Creative | Word processor (.docx), spreadsheets (.xlsx, formulas & multi-sheet), slides (.pptx & slideshow), code editor, flowcharts (multi-page), mind maps (multi-canvas), photo editor (layers, masks, adjustment layers, PSD export), Markdown editor, LaTeX formula editor, whiteboard — see [Documents & Creative tools](#documents--creative-tools) |
| Encoding             | Base64, URL codec, Unicode, HTML entities, ASCII table, base16/32/58, Morse, Caesar/ROT13/rail fence, escape/unescape, garbled-text rescue                                                                                                                                                                                                      |
| Text                 | Regex tester, text diff, case convert, counter, pinyin, zh convert                                                                                                                                                                                                                                                                              |
| Formatting           | JSON / SQL / HTML / JS / CSS / XML formatters, CSV↔JSON, code minifier (CSS/HTML/JS/JSON)                                                                                                                                                                                                                                                       |
| Crypto               | Hash, HMAC, JWT parser, password generator/strength, AES, RSA encrypt + sign, key format converter (PEM/DER/JWK/OpenSSH), PBKDF2, CRC-32/Adler-32/FNV                                                                                                                                                                                           |
| Date & time          | Timestamp, calendar, countdown, stopwatch, cron parse/generate, time zone converter                                                                                                                                                                                                                                                             |
| Generators           | UUID, QR code, barcode (Code 39/128/EAN-13), ID generator (ULID/NanoID/Snowflake/ObjectId), random string/number, placeholder image, CSS gradient                                                                                                                                                                                               |
| Image                | Compress, crop, merge, watermark, GIF frames, SVG→PNG, Base64, ICO, grid cut, ID photo, image→ASCII, **batch OCR (PaddleOCR)**, **old-photo restoration (scratch repair, deblurring, color correction, upscaling)**                                                                                                                             |
| PDF                  | **Editor** (edit text, annotate, shapes, page operations), merge, split, rotate, encrypt/decrypt, compress, extract text, watermark, annotate, to/from image, page numbers, sign                                                                                                                                                                |
| Network              | IP calculator (VLSM), CIDR, MAC, URL parser, UA parser/generator, HTTP headers/request, WebSocket tester, random port                                                                                                                                                                                                                           |
| File                 | ZIP create/extract, file split/merge, bulk rename                                                                                                                                                                                                                                                                                               |
| Media                | Video / audio transcoding (WebCodecs + Mediabunny), video→GIF, subtitle (SRT/WebVTT) converter                                                                                                                                                                                                                                                  |
| Cheatsheet           | HTTP status codes, MIME types, Git commands                                                                                                                                                                                                                                                                                                     |
| Other                | Calculator, unit converter, loan/tax calculator, MBTI, AI prompts, Mermaid, chart generator, …                                                                                                                                                                                                                                                  |

Browse the full list on the home page or in `src/core/registry/index.ts`.

### Documents & Creative tools

A family of document-class editors plus lightweight authoring tools — everything runs locally, nothing leaves your device.

| Tool                 | Route                       | Highlights                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PDF Editor           | `/tools/pdf-editor`         | Same ribbon as the Office tools: select/move/resize/restyle objects, edit text in place, highlight/shapes/pen/stamp/signature/images, add/delete/reorder/rotate pages and insert pages from another file, page numbers / header / footer / watermark; **save an editable `.pdfproj` project** (objects stay objects) or export a **flattened PDF**, plus Word (text / image / mixed), PNG/JPEG and plain text; autosaved draft                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Word Processor       | `/tools/rich-text-editor`   | Word `.docx` import/export, two PDF export modes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Spreadsheet Editor   | `/tools/spreadsheet-editor` | Excel `.xlsx` import/export, formulas, multi-sheet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Slides Editor        | `/tools/slide-editor`       | PowerPoint `.pptx` import/export, Konva canvas editing, slideshow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Code Editor          | `/tools/code-editor`        | Prism syntax highlighting, per-language formatting (Prettier), 10 themes, find & replace (case / whole word / regex), line ops & shortcuts, indent guides, bracket matching & jump, fold markers, batch replace, styleable export card (window style / padding / radius / shadow / background / watermark / line highlight / line numbers), source / HTML / PNG / JPG / SVG export, copy Markdown / rich text / image, compressed share links, autosaved drafts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Flowchart Editor     | `/tools/flowchart-editor`   | 84 shapes across 8 libraries plus images / built-in icons / LaTeX formula nodes, connectors with **waypoints & orthogonal routing** and in-place labels, 21 templates with real previews, **two-stage auto-layout that keeps swimlanes**, **per-shape adjustable parameters** (amber drag handles / property-panel sliders: fold size, bar width, tab height, dividers…), **node rotation / flip / Shift aspect-locked resize**, **edge source & target labels with placement**, **UML relation presets** (generalization, realization, dependency, aggregation, composition), line jumps, **container resize that scales children plus collapse/expand**, text vertical align / line height / auto-fit / label background / hyperlinks, **F1 shortcut help** and **canvas-wide text search**, **rulers with draggable persistent guides**, paper page boundary, wheel mode and canvas background / grid styles, virtualized rendering for large diagrams, multi-select batch editing, layer tree with drag & drop, themes & format brush, **multi-page with thumbnail overview** (page duplication included), Mermaid & Draw.io (multi-page) import/export with **direct paste from draw.io**, PNG / JPEG / SVG / PDF / paged print |
| Mind Map Editor      | `/tools/mindmap-editor`     | Keyboard-first editing, collapsible branches, themes, **multi-canvas with thumbnail overview**, PNG/SVG/Markdown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Photo Editor         | `/tools/photo-editor`       | Non-destructive layers (groups, masks, adjustment layers, smart objects), selections & crop, adjustments & filters, history panel, **PSD export**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Markdown Editor      | `/tools/markdown-preview`   | Syntax-highlighted editing, GFM live preview, edit / split / preview modes, scroll sync, outline navigation, word count, open & save `.md`, single-file HTML export, autosaved drafts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| LaTeX Formula Editor | `/tools/latex-editor`       | Symbol palette & classic formulas, KaTeX preview, PNG / JPG / SVG export                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Whiteboard           | `/tools/doodle-board`       | Pen / highlighter / eraser with pen pressure, shapes & free polygon, text, eyedropper, foreground & background colors, move and zoom (10–800%), grid or transparent canvas, undo / redo, PNG / transparent PNG / JPG export, autosaved drafts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Common traits: every editor here autosaves drafts to `localStorage` unless noted, and the **document editors** export files that stay editable in their target format (`.docx` / `.xlsx` / `.pptx` / PNG·SVG / PSD); editors with several pages or canvases add a thumbnail overview plus `Ctrl/⌘ + PageUp / PageDown` to browse them, and the flowchart and photo editors can also save a re-editable project JSON. The **lightweight authoring tools** — Markdown editor, LaTeX formula editor and whiteboard — pair live preview with formatting shortcuts and export text / PNG / SVG; the Markdown editor and the whiteboard keep a local draft too, while the LaTeX editor renders on the fly without one.

Tool routes are permanent: a few legacy ids are kept stable so existing links and bookmarks keep working (for example the Markdown editor still lives at `/tools/markdown-preview`).

---

## Tech stack

| Layer           | Choice                               |
| --------------- | ------------------------------------ |
| Language        | TypeScript (strict)                  |
| UI              | React 18                             |
| Build           | Vite 6                               |
| Routing         | React Router 7                       |
| Styling         | Tailwind CSS 3 (`darkMode: 'class'`) |
| State           | Zustand                              |
| i18n            | i18next / react-i18next              |
| Unit tests      | Vitest + Testing Library             |
| E2E             | Playwright                           |
| Package manager | pnpm 11                              |

Architecture is **registry-driven**: sidebar, home cards, search index, and routes are all derived from a single `tools` array in `src/core/registry/index.ts`.

---

## Requirements

| Dependency | Version                            |
| ---------- | ---------------------------------- |
| Node.js    | ≥ 20 (22.x recommended)            |
| pnpm       | 11.x (locked via `packageManager`) |

Enable Corepack if needed:

```bash
corepack enable
```

Docker ≥ 24 is only needed for the container deployment described below.

---

## Quick start

```bash
pnpm install
pnpm dev
```

Open [http://localhost:9999](http://localhost:9999).

### Scripts

| Command                   | Description                                                                  |
| ------------------------- | ---------------------------------------------------------------------------- |
| `pnpm dev`                | Start Vite dev server                                                        |
| `pnpm build`              | Typecheck (`tsc -b`) + production build                                      |
| `pnpm preview`            | Preview the production build locally                                         |
| `pnpm test`               | Run unit tests (Vitest)                                                      |
| `pnpm test:watch`         | Vitest watch mode                                                            |
| `pnpm e2e`                | Run Playwright end-to-end tests                                              |
| `pnpm lint`               | ESLint (zero warnings allowed)                                               |
| `pnpm lint:fix`           | ESLint with auto-fix                                                         |
| `pnpm format`             | Prettier write                                                               |
| `pnpm format:check`       | Prettier check                                                               |
| `pnpm typecheck`          | TypeScript only                                                              |
| `pnpm size`               | Bundle size budget check                                                     |
| `pnpm version:sync`       | Sync Cargo / Tauri versions from `package.json`                              |
| `pnpm version:check`      | Verify versions match `package.json` (CI guard)                              |
| `pnpm ort:sync`           | Sync the ONNX Runtime Web loader and chunked WASM into `public/ort/`         |
| `pnpm ocr:sync`           | Download/verify PaddleOCR models into `public/ocr/`                          |
| `pnpm photo-restore:sync` | Download, verify and chunk photo-restore models into `public/photo-restore/` |

`pnpm dev` and `pnpm build` run the three asset sync scripts automatically (`predev` optional, `prebuild` strict). Downloaded sources are cached under `.cache/`; `public/ort`, `public/ocr` and `public/photo-restore` are generated and gitignored, so the first build needs network access to Hugging Face (photo-restore models can use a mirror via `PHOTO_RESTORE_SOURCE_BASE`; `--only=<model-id>` syncs a single photo model).

Pre-commit hooks (Husky + lint-staged) run `eslint --fix` and `prettier --write` on staged files.

**Versioning** — `package.json` is the single source of truth. `pnpm version:sync` writes that version into `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and `src-tauri/tauri.conf.json`; `pnpm version:check` fails on any drift and runs in CI. Bumping with `pnpm version <patch|minor|major>` triggers the sync automatically via the npm `version` lifecycle hook.

---

## Project structure

```
syntools/
├── index.html                 # Entry + inline theme bootstrap (no FOUC)
├── vite.config.ts             # Vite + Vitest (@ → src)
├── vercel.json                # SPA rewrites + security headers
├── Dockerfile                 # Two-stage build: pnpm build + nginx
├── docker-compose.yml         # Self-hosted container deployment
├── docker/nginx.conf          # SPA fallback, security headers, caching
├── .dockerignore              # Keeps host artifacts out of the build context
├── .github/workflows/         # CI, Cloudflare Pages deploy, GHCR Docker publish
├── public/
│   ├── ocr/                   # Synced PaddleOCR models (generated, gitignored)
│   ├── ort/                   # Synced ONNX Runtime Web loader + chunked WASM (generated)
│   └── photo-restore/         # Synced photo-restore models, 16 MiB chunks (generated)
├── e2e/                       # Playwright end-to-end specs
├── scripts/                   # Bundle budget, prerender (pages, sitemap, llms.txt), locale injection, model sync
├── src-tauri/                 # Optional Tauri desktop shell
└── src/
    ├── main.tsx
    ├── app/                   # Shell: layout, home, search, routes
    ├── core/                  # Types, registry, shared UI, hooks, PDF helpers, ONNX runtime/model loading (core/ml)
    ├── stores/                # Theme & language, recent tools, favorites
    └── tools/                 # One directory per tool
        ├── _template/         # Copy-paste starter
        └── <tool-id>/
            ├── index.ts       # ToolMeta
            ├── *Tool.tsx      # Lazy-loaded UI
            ├── core.ts        # Pure logic (ToolResult)
            ├── worker.ts      # Optional: module worker for on-device ML
            ├── draft.ts       # Optional: localStorage draft (editors)
            └── core.test.ts
```

---

## Adding a tool

1. Copy `src/tools/_template` to `src/tools/<your-id>`.
2. Implement pure functions in `core.ts` that return `ToolResult<T>` (do not throw for expected errors):

   ```ts
   type ToolResult<T> = { ok: true; value: T } | { ok: false; error: string };
   ```

3. Fill in `ToolMeta` in `index.ts` (`id`, `name`, `description`, `category`, `keywords`, `icon`, lazy `component`).
4. Build the UI with shared components (`IOTextArea`, `CopyButton`, `FileDropZone`, …).
5. Register one line in `src/core/registry/index.ts`.
6. Add `core.test.ts` (aim for ≥ 80% coverage on core logic).
7. Run `pnpm test && pnpm lint`.

After registration, `/tools/<id>`, the sidebar group, home cards, ⌘K search, the prerendered page, `sitemap.xml` and `llms.txt` all update automatically.

If the tool needs a backend, set `mode: 'server'`, register it behind `PLUS_MODE`, and follow `src/tools/ip-location/` — see [Server-backed tools](#server-backed-tools-plus-mode). Its meta description then uses `SERVER_TOOL_DESCRIPTION_SUFFIX` instead of the client-only sentence.

---

## Privacy & security

- Client tools process input in the browser only — text, office documents, PDFs, and images alike — they must not send user content to remote endpoints.
- On-device AI tools (OCR and photo restore) never upload user images: the ONNX models and runtime are self-hosted under `/ocr/`, `/ort/` and `/photo-restore/`, downloaded only on first use, verified by SHA-256 and cached in Cache Storage. Model downloads are the only network requests they make.
- Favorites, recent tools, and theme preference live in `localStorage` (`syntools:*` keys); editor drafts stay on-device too.
- Production headers (CSP, COOP, Referrer-Policy, etc.) are configured in `vercel.json`.
- Server-backed tools are labeled before any data leaves the browser: `ToolMeta.mode = 'server'` gives the page a "Needs server" badge, swaps the SEO description for one that names the same-origin endpoint, and requires the tool to be gated behind `PLUS_MODE` (see [Server-backed tools](#server-backed-tools-plus-mode)). Today the only one is IP Location, which sends no file content — just a request for the visitor's own geolocation.

---

## Performance budget

| Metric                       | Budget                                                             |
| ---------------------------- | ------------------------------------------------------------------ |
| First-screen entry (gzip)    | ≤ 196 KB (shell + `toolsMeta` only; per-tool copy loads on demand) |
| Individual lazy chunk (gzip) | ≤ 500 KB (heavy deps such as Univer / exceljs ≤ 2 MB)              |

Enforced by `pnpm size` (`scripts/check-bundle-size.mjs`). Tools must use `component: () => import(...)` so they stay out of the initial bundle — heavy third-party dependencies belong in a tool's own async chunk (for example the photo editor's PSD writer loads `ag-psd` only when you export). Prefer the built-in `Icon` component over icon libraries.

**Locale loading is two-stage.** Each language is split into a shell (`locales/<lang>.ts`: navigation, home, search plus `toolsMeta.*`) and a per-tool copy bundle (`locales/<lang>.tools.ts`: the `tools.*` namespace, ~82% of the locale). `zh`/`en` shells ship with the first screen; every `tools.*` bundle is fetched when a tool page opens, in parallel with that tool's own chunk. The home page and the tool-less shell therefore never pay for the UI copy of 156 tools — and a tool page still renders fully translated on first paint.

### Media engine (WebCodecs + Mediabunny)

Audio/video tools (`video-convert`, `audio-convert`, `video-to-gif`) use the browser-native **WebCodecs** API for codecs and [Mediabunny](https://mediabunny.dev) for container demux/mux. There is no wasm runtime to download: the first conversion starts immediately, decoding and encoding can be hardware-accelerated, and frame access is exact.

**Why there is no ffmpeg.wasm.** The published `@ffmpeg/core-mt` is a GPL build (`--enable-gpl --enable-libx264 --enable-libx265`), so shipping it would put the GPL's source-disclosure obligation on every commercial build. It was removed rather than kept as a fallback. The trade-off is explicit: a few legacy codecs and containers are no longer supported, and those files now fail with a clear message instead of silently degrading. Output formats follow the encoders the browser actually ships — Chrome provides AAC and Opus only, so the MP3 and FLAC targets are shown as unavailable instead of failing after the fact. See `plan/license-audit.md`.

Because no runtime needs `SharedArrayBuffer`, the site is **no longer cross-origin isolated** — `COOP`/`COEP` were dropped from `vercel.json`, `public/_headers` and the Vite dev/preview server. The CSP still allows `'wasm-unsafe-eval'` (in-tree wasm modules such as the syntax highlighter) plus `blob:`/`data:` for `worker-src`, `img-src`, `media-src` and `connect-src` (canvas/object-URL previews). Everything stays same-origin.

---

## On-device AI (OCR and photo restoration)

Both AI tools run ONNX models through **ONNX Runtime Web 1.31.1** (the WebGPU-capable `jsep` build with WASM fallback) inside dedicated module workers, so the UI stays responsive and no image leaves the browser. The runtime and model files are self-hosted and generated at build time:

- `public/ort/1.31.1/` — the ORT `.mjs` loader and the 29.5 MB WASM binary split into two 16 MiB parts (Cloudflare Pages rejects files over 25 MiB), verified by SHA-256 and cached in `syntools-ort-runtime-v1.31.1`.
- `public/ocr/v1/models/` — PaddleOCR PP-OCRv6 detection, recognition and dictionary files for the `tiny` (~6 MB) and `small` (~31 MB) tiers, cached in `syntools-ocr-assets-v1`.
- `public/photo-restore/v1/models/` — five ONNX models (~176 MiB total, 16 MiB parts), cached per chunk in `syntools-photo-restore-assets-v1`.

Chunks are downloaded only when a feature needs its model (or the shared runtime). Photo restoration shows a preflight dialog listing the missing models and their size before the first download; OCR reports download progress in its progress area. No request reaches Hugging Face or a CDN at runtime.

### Image OCR (batch) — `/tools/image-ocr`

Drop or paste up to 20 images (PNG / JPEG / WebP / BMP / AVIF, ≤ 20 MB each). Images larger than 4096 px on the long side are scaled down before recognition and the UI notes the reduction. Choose the fast **v6 tiny** (~6 MB) or high-accuracy **v6 small** (~31 MB, full dictionary) model; results per image stay editable, can be copied, and download as merged text or per-image TXT. Recognition runs in a Web Worker and falls back to the page thread when workers are unavailable.

### Photo restoration — `/tools/photo-restore`

One photo per session (JPEG / PNG / WebP, ≤ 50 MB; EXIF orientation applied on import; working long side capped at 2048 px; output ≤ 16 megapixels). Models are fetched on demand, with a preflight dialog before the first download:

| Module                       | Model / approach                                                               | First-use download | Notes                                                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Super-resolution             | Swin2SR lightweight 2× / real-world 4×                                         | 6.8 MB / 18 MB     | 192 px tiles with 16 px overlap keep peak memory bounded                                                                                                                                      |
| Scratch / crease repair      | MI-GAN (small areas) / LaMa (large areas, WebGPU-preferred with WASM fallback) | 28 MB / 35 MB      | Paint a mask (6–96 px brush, undo stroke, clear), then repair; auto mode picks a model by selection size                                                                                      |
| Auto color / cast correction | Pure TypeScript levels stretch + cast neutralisation                           | none               | Instant, no download                                                                                                                                                                          |
| Deblurring                   | OpenCV NAFNet (tiled, WASM)                                                    | 88 MB              | 384 px tiles with 48 px overlap (shorter tiles edge-padded to 384 px); keeps dimensions; hidden on low-powered devices; pinned to WASM because WebGPU returns corrupted pixels for this graph |

The canvas supports zoom/pan, 100 % inspection, split compare and Paint mask mode; history keeps the original plus up to four checkpoints with undo/redo. Export re-encodes through Canvas as lossless PNG or JPEG (92 %), stripping EXIF and other metadata. A cache panel shows which models are cached and can clear the photo and runtime caches.

**Known limits of the first release:** one photo at a time, no automatic scratch detection, no video; inpainting, deblurring and upscaling are AI guesses that may differ from the original, so keep the source photo. Face enhancement (GFPGAN/YuNet) and black-and-white colorization (DDColor) were removed because their training data (FFHQ CC BY-NC-SA 4.0 and Places2-derived data) is not suitable for a commercial product; CodeFormer was never shipped (non-commercial S-Lab license). See `THIRD-PARTY-NOTICES.md`.

The default E2E suite exercises Swin2SR, MI-GAN, cancellation and corrupt-chunk retry with real models; `PHOTO_RESTORE_HEAVY=1 pnpm e2e e2e/photo-restore.spec.ts` also runs the real LaMa and NAFNet deblurring checks.

---

## Locales and SEO (two language trees)

The UI ships 9 languages, but **only en and zh have their own URLs**:

| Path                                        | Language           | `<html lang>` |
| ------------------------------------------- | ------------------ | ------------- |
| `/`, `/tools/<id>/`, `/pricing/` …          | English            | `en`          |
| `/zh/`, `/zh/tools/<id>/`, `/zh/pricing/` … | Simplified Chinese | `zh-CN`       |

**Why this is necessary.** The site used to have a single URL prefix with `<html lang>`, `title` and `description` hard-coded to Simplified Chinese — so the only conclusion Bing and Google could reach was "this is a Chinese site", and the 9 UI languages simply did not exist for search engines. Giving all 9 languages 162 paths each (1,400+ pages) does not pay for itself, so only the two largest are routed; the other 7 stay client-side.

- Prerendering (`scripts/prerender.ts`) writes both trees into `dist/`, each page carrying its own `title` / `description` / `og:locale` / JSON-LD `inLanguage`
- Every page declares `hreflang` three ways (`en` / `zh-CN` / `x-default`), and `sitemap.xml` repeats the alternates as `xhtml:link` entries
- Internal links get their prefix automatically via `core/components/LocaleLink.tsx` and `useLocalizedPath()` — missing one means throwing the visitor back into the other language
- `core/seo/meta.ts` keeps `<html lang>`, `meta description`, `og:locale`, `canonical` and hreflang in step with the route and language. That is an accessibility requirement first (screen readers and font fallback depend on `lang`) and a consistency one second
- SEO copy lives in `core/seo/copy.ts` (runtime) and `core/seo/sections.ts` (prerender-only body sections); the latter never enters the first-screen bundle
- Flagship AI tools (`photo-restore`, `image-ocr`) get a hand-written guide per SEO language in `core/seo/toolGuides.ts` (keyword-rich `seoTitle` / `seoDescription`, feature list, how-to steps, FAQ). The prerender puts it into the static shell and turns it into `HowTo` + `FAQPage` JSON-LD plus `featureList` and `screenshot` on `WebApplication`; at runtime `core/seo/ToolGuide.tsx` renders the same text as a lazy chunk below the tool so the visible page and structured data never drift apart. `meta.ts` swaps in the guide's title/description when the route has one
- Dedicated share cards for those tools live in `public/og/<toolId>.png` (generated with `pnpm og --only=photo-restore,image-ocr`), and the prerender prefers them over the default card
- Language is decided by the path: `/zh/…` is always Chinese; unprefixed paths resolve as "explicit user choice → OS/browser detection → English". There is deliberately **no** redirect on `navigator.language` — that is close to hiding content from crawlers, the cloaking pattern Google warns about
- **For answer engines (GEO)** the build also emits `dist/llms.txt` (`core/seo/llms.ts`): the H1/blockquote/`## Section` map from the llms.txt proposal, one line per tool with the same one-sentence description the page meta uses. It is generated from the registry, so a new tool cannot be missing from it — the same reason `sitemap.xml` is generated rather than hand-maintained. Facts also state the self-hosted ONNX models behind the on-device AI tools (Swin2SR, MI-GAN/LaMa, NAFNet, PaddleOCR) and that cached models work offline
- Server-backed tools never inherit the client-only description suffix: `toolDescriptionSuffix(tool.mode, lang)` in `core/seo/copy.ts` swaps in a sentence about the same-origin endpoint, and **both** `scripts/prerender.ts` and the runtime head sync use it, so the prerendered HTML and the SPA cannot disagree. `llms.txt` states that one server call as well, derived from the registry rather than from a flag
- The home page carries a `WebSite` + `Organization` JSON-LD graph; each tool page carries `WebApplication` + `BreadcrumbList` (guided AI tools add `HowTo` + `FAQPage`). There is deliberately **no** `SearchAction`, because the ⌘K palette is client-side and has no `?q=` URL to point at. `pnpm check:seo` verifies the live site, including the AI tools' structured data, dedicated `og:image` and crawlable guide, and the `llms.txt` AI facts

---

## Deployment

The build output is a static SPA in `dist/`. `pnpm build` also prerenders the home page, every tool page and the static pages in **both en and zh** (324 pages; `scripts/prerender.ts`), and emits `sitemap.xml` with `hreflang` alternates, `llms.txt`, `robots.txt` and `404.html`, so crawlers get real content on first load.

**Model assets** — the OCR models, ONNX Runtime Web files and photo-restore models are synced into `public/` before the build, so `dist/` contains about 240 MB of static assets alongside the JS. They are never loaded by the first screen; browsers fetch only the chunks a feature needs and cache them in Cache Storage. Every file is chunked below 16 MiB (the static-host limit is 25 MiB). Self-hosted and Docker builds serve them from the same origin, so the AI tools work without any external runtime call.

**Vercel** — `vercel.json` already defines `buildCommand`, `outputDirectory`, SPA rewrites, and security headers (`BASE_PATH` defaults to `/`).

**Cloudflare Pages** — build with `pnpm build:cf`: it injects the analytics endpoint and sets `PLUS_MODE=true`, which registers the server-backed tools (today `IP Location`, served by `functions/api/ip-info.ts`) and deploys `functions/` alongside `dist/`. Plain builds, GitHub Pages and the desktop app stay client-only and ship neither the tool nor the endpoint. The synced OCR, runtime and photo-restore assets are split into 16 MiB parts, so no file approaches Pages' 25 MiB per-file limit; build machines need network access to Hugging Face to fetch them (photo-restore models can use `PHOTO_RESTORE_SOURCE_BASE`).

**Other hosts** — serve `dist/`, rewrite unknown paths to `index.html`, and cache hashed `/assets/*` aggressively. For GitHub project pages under a subpath, build with `pnpm build:pages` (sets `BASE_PATH=/syntools/`).

```bash
pnpm build
pnpm build:cf   # Cloudflare Pages: analytics endpoint + PLUS_MODE (server-backed tools)
pnpm preview    # optional local check
```

### Server-backed tools (PLUS mode)

`PLUS_MODE=true` — set by `pnpm build:cf` — registers tools that need a backend and deploys `functions/` alongside `dist/`. Today that is one tool:

| Piece     | Where                                                                                    |
| --------- | ---------------------------------------------------------------------------------------- |
| Tool page | `src/tools/ip-location/` — own IP, country, province, city, carrier                      |
| Endpoint  | `functions/api/ip-info.ts` — GET only, returns the caller's own `request.cf` geolocation |
| Switch    | `src/core/config/plusMode.ts`, reading `import.meta.env.VITE_PLUS_MODE`                  |
| Gate      | `...(PLUS_MODE ? [ipLocationTool] : [])` in `src/core/registry/index.ts`                 |

The endpoint accepts no `?ip=` parameter, so it can never be used as a public IP lookup; it logs nothing, sets no cookie, answers `cache-control: no-store`, and queries no third-party IP database — the visitor's address never leaves Cloudflare. `pnpm dev` has no Functions runtime; use `wrangler pages dev` (or a preview deployment) to exercise it.

With the switch off — and in every other build (`pnpm build`, `build:pages`, `tauri:build`) — the tool is absent from the registry, the router, the sitemap and `llms.txt`, so nothing is downloaded and no request is made.

SEO and GEO are generated like any other page: `/tools/ip-location/` and `/zh/tools/ip-location/` are prerendered with their own title, description and JSON-LD; the description suffix comes from `SERVER_TOOL_DESCRIPTION_SUFFIX`, and `llms.txt` gains a fact naming the single same-origin call. Verify a live deployment with `PLUS_MODE=1 pnpm check:seo` — it adds two checks (the page must not repeat the client-only promise, and `llms.txt` must list the tool). A dedicated share card is optional: `PLUS_MODE=true pnpm og --only=ip-location` writes `public/og/ip-location.png` (server tools get a different footer line).

### Docker (self-hosted)

`Dockerfile` is a two-stage build: `node:22-alpine` installs dependencies with the Corepack-pinned pnpm and runs `pnpm build`, then the static `dist/` is copied into `nginx:alpine`. The final image contains no Node.js or source files. `docker/nginx.conf` serves the 324 prerendered pages directly, applies the same CSP and security headers as `vercel.json`, and falls back to `index.html` for client-side routes. Because the model assets are synced into `public/` during the build, the image build needs network access to Hugging Face (photo-restore can use `PHOTO_RESTORE_SOURCE_BASE` in the build environment) and the resulting image carries the extra model size; the OCR and photo-restore features then work without outbound requests.

#### Use the published image from GHCR

Prebuilt multi-arch images (`linux/amd64` + `linux/arm64`, so Apple Silicon Macs run them natively) are published to `ghcr.io/synvek/syntools` by `.github/workflows/docker-publish.yml`. The workflow is **manual trigger only** (`Actions → Publish Docker image to GHCR → Run workflow`), reads the version from `package.json`, and tags each run with `<version>` (e.g. `0.18.0`), `sha-<short>` and `latest`. It verifies `/healthz` on the pushed manifest before finishing.

```bash
docker pull ghcr.io/synvek/syntools:latest
docker run -d --name syntools -p 8080:80 ghcr.io/synvek/syntools:latest
# or pin a version read from package.json at build time
docker run -d --name syntools -p 8080:80 ghcr.io/synvek/syntools:0.18.0
```

Public GHCR packages allow anonymous pulls — no login needed. If the package is still private, authenticate with a PAT that has `read:packages`:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u <your-username> --password-stdin
```

A newly published GHCR package is private by default. An org owner can make it public under **Packages → syntools → Package settings → Danger Zone → Change visibility → Public** (once public, it cannot be made private again). To use the published image with Compose, replace the `build:` block in `docker-compose.yml` with `image: ghcr.io/synvek/syntools:latest`.

Published images are built with the default settings below (`SITE_URL=https://www.syntools.net`, `BASE_PATH=/`, analytics off). To customize them, set the `SITE_URL` / `BASE_PATH` / `VITE_ANALYTICS_ENDPOINT` repository variables before running the workflow, or build locally.

#### Build locally

```bash
docker compose up -d --build
# or build and run directly
docker build -t syntools:local .
docker run -d --name syntools -p 8080:80 syntools:local
```

Open [http://localhost:8080](http://localhost:8080); the container exposes `/healthz` for health checks.

Build-time settings (Compose reads them from `.env` or the shell; with plain `docker build` use `--build-arg NAME=value`):

| Variable                  | Default                    | Purpose                                                         |
| ------------------------- | -------------------------- | --------------------------------------------------------------- |
| `SITE_URL`                | `https://www.syntools.net` | Canonical origin for `sitemap.xml`, `canonical` and `hreflang`  |
| `BASE_PATH`               | `/`                        | Sub-path deployment, e.g. `/syntools/`                          |
| `VITE_ANALYTICS_ENDPOINT` | empty                      | Optional analytics endpoint; empty keeps analytics off          |
| `PORT`                    | `8080`                     | Host port published by Compose (container always listens on 80) |

`SITE_URL` and `BASE_PATH` are baked into the prerendered HTML, so changing them requires a rebuild. The container serves the site at `/`; if `BASE_PATH` is set to a sub-path, the reverse proxy in front must strip that prefix from incoming requests. Terminate TLS at that same proxy.

### Desktop (Tauri)

Requires [Rust](https://www.rust-lang.org/tools/install) and platform prerequisites ([Tauri docs](https://v2.tauri.app/start/prerequisites/)).

```bash
pnpm tauri:dev     # Vite + native window with HMR
pnpm tauri:build   # artifacts under src-tauri/target/release/bundle/
```

The desktop shell bundles `dist/` (including the synced OCR, runtime and photo-restore assets), so OCR and photo restoration work completely offline in the installed app; the installers therefore grow by the model size.

CI runs `pnpm tauri:build` on **Linux / Windows / macOS** × **x64 / arm64** (6 runners) and uploads platform bundles as artifacts.

Releases are cut by running the **CI** workflow manually (Actions → CI → Run workflow). There are no inputs: the version is read from `package.json`, the `v<version>` tag is created when missing, and the desktop installers are assembled into a draft GitHub Release.

---

## Contributing

1. Fork / clone and create a feature branch.
2. Follow the tool template and TypeScript/ESLint/Prettier rules.
3. Keep framework code free of tool-specific third-party deps (put them under `src/tools/*`).
4. Ensure `pnpm test`, `pnpm lint`, and `pnpm typecheck` pass before opening a PR.

---

<p align="center">
  <sub>Built for anyone who wants fast, private, local tools — from code snippets to office documents and PDFs — in one place.</sub>
</p>
