import { pageTitle, type SeoLang } from '@/core/seo/copy';
import type { ToolGuideId } from '@/core/seo/toolGuideIds';

/**
 * Hand-written SEO / GEO content for the on-device AI tools.
 *
 * Why it exists: their prerendered pages used to carry only a one-line lead and four related
 * links, which is thin for a flagship tool and gives answer engines nothing to quote. Each guide
 * adds a crawlable feature list, numbered how-to steps and a factual FAQ. The same text is
 * rendered by `ToolGuide.tsx` so the visible page and the `HowTo` / `FAQPage` JSON-LD never
 * disagree, and it is included in the prerendered shell for no-JS crawlers.
 *
 * Only the two routed SEO languages (en / zh) have guides; every statement below is checked
 * against the implementation (formats, limits, model names and sizes), because answer engines
 * repeat unverifiable claims back to users.
 */

export interface ToolGuideFaq {
  question: string;
  answer: string;
}

export interface ToolGuide {
  /** `<title>` text without the brand suffix (added by `pageTitle`). */
  seoTitle: string;
  /** Complete meta description including the privacy/free facts (no suffix is appended). */
  seoDescription: string;
  featuresHeading: string;
  features: string[];
  howToHeading: string;
  steps: string[];
  faqHeading: string;
  faq: ToolGuideFaq[];
}

export const TOOL_GUIDES: Record<ToolGuideId, Record<SeoLang, ToolGuide>> = {
  'photo-restore': {
    en: {
      seoTitle: 'Old Photo Restore & Deblur',
      seoDescription:
        'Restore old photos in your browser: deblur, repair scratches, colorize black-and-white prints, upscale 2×/4× and enhance faces. Free, no uploads.',
      featuresHeading: 'What Photo Restore can do',
      features: [
        'Scratch and crease repair: paint over the damage and MI-GAN or LaMa fills the area locally.',
        'Deblurring: tiled NAFNet reduces motion blur and defocus without changing the image size.',
        'Black-and-white colorization: DDColor predicts Lab chroma while keeping the original luminance and detail.',
        'Super-resolution: Swin2SR upscales 2× or 4× in tiles, keeping the alpha channel.',
        'Face enhancement: YuNet detects faces and GFPGAN restores each selected face with an adjustable blend strength.',
        'Auto color and cast correction: a pure local levels stretch and cast neutralisation, instant and with no model download.',
        'Private and offline-capable: ONNX models run in your browser with ONNX Runtime Web; the photo is never uploaded and cached models work offline.',
      ],
      howToHeading: 'How to restore an old photo',
      steps: [
        'Open Photo Restore and drop or choose a JPEG, PNG or WebP photo (up to 50 MB); EXIF orientation is applied automatically.',
        'Apply the modules you need — scratch repair, deblur, colorization, upscale or face enhancement. Every step is added to the history so you can undo or redo it.',
        'Compare the original and the result with the split view, then export a lossless PNG or JPEG; export strips EXIF metadata.',
      ],
      faqHeading: 'Frequently asked questions',
      faq: [
        {
          question: 'Are my photos uploaded to a server?',
          answer:
            'No. Restoration runs entirely in your browser with self-hosted ONNX models. The site Content-Security-Policy allows same-origin requests only, and model downloads are the only network requests the tool makes.',
        },
        {
          question: 'Is the photo restoration tool free?',
          answer:
            'Yes. Every module is free, with no account and no watermark. The first use of a module downloads its model once, and the browser caches it for later visits.',
        },
        {
          question: 'How long does deblurring take?',
          answer:
            'The NAFNet deblurring model is about 88 MB and is processed in 384 px tiles on the CPU, so a run can take a few seconds per tile. Cached models do not need to be downloaded again; lighter modules such as auto color correction and 2× upscaling are much faster.',
        },
        {
          question: 'Can it sharpen blurry photos and colorize black-and-white photos?',
          answer:
            'Yes. The Deblur panel runs NAFNet tile by tile to reduce motion blur and defocus, and the Colorization panel offers DDColor for near-grayscale photos (it can be forced on color photos). Both are AI estimates, so compare with the original and adjust the strength.',
        },
        {
          question: 'Which image formats and sizes are supported?',
          answer:
            'JPEG, PNG and WebP up to 50 MB per photo. The working copy is capped at 2048 px on the long side and output at 16 megapixels; one photo is processed at a time.',
        },
        {
          question: 'Does Photo Restore work offline?',
          answer:
            'After the first download, yes: models are stored in browser Cache Storage, so further repairs work without a network connection. A desktop build is also available for fully offline use.',
        },
      ],
    },
    zh: {
      seoTitle: '老照片修复与去模糊',
      seoDescription:
        '浏览器本地老照片修复：去模糊、划痕折痕修补、黑白上色、2×/4× 超分、人脸增强与自动校色，免费、照片不上传。',
      featuresHeading: '照片修复能做哪些事',
      features: [
        '划痕 / 折痕修补：涂抹受损区域后，由 MI-GAN 或 LaMa 在本地补全。',
        '去模糊：NAFNet 分块处理，改善手抖模糊与失焦模糊，不改变图片尺寸。',
        '黑白上色：DDColor 只预测 Lab 色度，保留原始亮度与细节。',
        '超分放大：Swin2SR 2× / 4× 分块超分辨率，保留透明通道。',
        '人脸增强：YuNet 检测人脸，GFPGAN 逐张恢复所选人脸，并可调整融合强度。',
        '自动校色去黄：纯本地色阶拉伸与色偏中和，即时完成，无需下载模型。',
        '隐私优先、可离线：ONNX 模型通过 ONNX Runtime Web 在浏览器内运行，照片不会上传；模型缓存后断网也能继续修复。',
      ],
      howToHeading: '老照片修复步骤',
      steps: [
        '打开「照片修复」，拖入或选择一张 JPEG、PNG 或 WebP 照片（单张 ≤ 50 MB），导入时按 EXIF 自动摆正。',
        '按需使用各模块：划痕修补、去模糊、黑白上色、超分放大或人脸增强；每一步都会记入历史，可随时撤销或重做。',
        '用分屏对比查看原图与修复效果，再导出无损 PNG 或 JPEG；导出会剥离 EXIF 等元数据。',
      ],
      faqHeading: '常见问题',
      faq: [
        {
          question: '照片会上传到服务器吗？',
          answer:
            '不会。所有修复都在浏览器本地通过自托管 ONNX 模型完成，站点 CSP 只允许同源请求，工具唯一的网络请求是按需下载模型分片。',
        },
        {
          question: '照片修复工具收费吗？',
          answer:
            '完全免费，无需注册，也不加水印。首次使用某个模块会下载一次对应模型，之后由浏览器缓存复用。',
        },
        {
          question: '去模糊需要多久？',
          answer:
            'NAFNet 去模糊模型约 88 MB，在浏览器 Worker 中按 384 像素分块在 CPU 上处理，每块可能需要数秒。模型缓存后无需重复下载；自动校色、2× 超分等轻量功能要快得多。',
        },
        {
          question: '能把模糊照片变清晰，或给黑白照片上色吗？',
          answer:
            '可以。去模糊面板用 NAFNet 分块改善手抖与失焦模糊；上色面板对接近灰度的照片启用 DDColor（彩色照片也可手动勾选强制运行）。两者都是 AI 推测结果，建议保留原图，用分屏对比并调整强度后取舍。',
        },
        {
          question: '支持哪些格式和尺寸？',
          answer:
            '支持 JPEG、PNG、WebP，单张上限 50 MB；工作副本长边最多 2048 px，输出最多 1600 万像素，一次处理一张照片。',
        },
        {
          question: '断网还能用吗？',
          answer:
            '可以。模型首次下载后缓存在浏览器 Cache Storage 中，之后离线也能继续修复；也可以下载桌面版完全离线使用。',
        },
      ],
    },
  },
  'image-ocr': {
    en: {
      seoTitle: 'Batch Image OCR with PaddleOCR',
      seoDescription:
        'Extract text from up to 20 images at once with local PaddleOCR (Chinese and English). Edit, copy or download TXT. Free, no uploads.',
      featuresHeading: 'What Image OCR can do',
      features: [
        'Batch recognition: add up to 20 images per run by drag-and-drop, file picker or paste (PNG, JPEG, WebP, BMP, AVIF, ≤ 20 MB each).',
        'Two PaddleOCR PP-OCRv6 tiers: tiny (~6 MB) for speed and small (~31 MB, full dictionary) for higher accuracy.',
        'Editable results: fix the recognized text per image, copy it, or download merged text or per-image TXT files.',
        'Large images are scaled down to a 4096 px long side before recognition, and the reduction is shown in the UI.',
        'Runs in a Web Worker (with a main-thread fallback) using self-hosted ONNX models; images are never uploaded.',
      ],
      howToHeading: 'How to extract text from images',
      steps: [
        'Open Image OCR and add up to 20 images by drag-and-drop, file picker or clipboard paste.',
        'Choose the fast v6 tiny model or the high-accuracy v6 small model, then start recognition; the first run downloads the model once.',
        "Review and edit each image's text, then copy it or download merged text or per-image TXT files.",
      ],
      faqHeading: 'Frequently asked questions',
      faq: [
        {
          question: 'Are the images uploaded to a server?',
          answer:
            'No. OCR runs entirely in your browser with self-hosted PaddleOCR ONNX models. Images never leave the device, and the only network requests are model downloads.',
        },
        {
          question: 'Does it recognize Chinese and English text?',
          answer:
            'Yes. It uses PaddleOCR PP-OCRv6 detection and recognition models; the v6 small tier includes the full dictionary for mixed Chinese and English text, while v6 tiny is faster with slightly lower accuracy.',
        },
        {
          question: 'Is there a limit on the number or size of images?',
          answer:
            'Up to 20 images per batch, each up to 20 MB in PNG, JPEG, WebP, BMP or AVIF format. Images larger than 4096 px on the long side are scaled down before recognition.',
        },
        {
          question: 'Can I edit or export the recognized text?',
          answer:
            'Yes. Each image result can be edited in place and copied individually, and the whole batch can be downloaded as merged text or one TXT file per image.',
        },
        {
          question: 'Does Image OCR work offline?',
          answer:
            'Yes. The model is downloaded once and cached in browser Cache Storage, so further recognition works without a network connection.',
        },
      ],
    },
    zh: {
      seoTitle: '批量图片 OCR 文字提取',
      seoDescription:
        '浏览器本地批量 OCR：一次识别最多 20 张图片中的中英文文字（PaddleOCR），结果可编辑、复制并导出 TXT，免费、图片不上传。',
      featuresHeading: '图片 OCR 能做哪些事',
      features: [
        '批量识别：一次通过拖入、选择文件或粘贴添加最多 20 张图片（PNG、JPEG、WebP、BMP、AVIF，单张 ≤ 20 MB）。',
        '两档 PaddleOCR PP-OCRv6 模型：tiny（约 6 MB）速度更快，small（约 31 MB，完整字典）识别更准。',
        '结果可编辑：逐张修改识别出的文字，可单独复制，也能下载合并文本或按图片拆分的 TXT。',
        '长边超过 4096 px 的大图会先缩小再识别，界面会提示缩小后的尺寸。',
        '在 Web Worker 中运行（不可用时回退主线程），模型自托管，图片不会上传。',
      ],
      howToHeading: '批量 OCR 使用步骤',
      steps: [
        '打开「图片 OCR（批量）」，通过拖入、选择文件或粘贴添加最多 20 张图片。',
        '选择快速的 v6 tiny 或高精度的 v6 small 模型并开始识别；首次使用会下载一次模型。',
        '检查并编辑每张图片的文字，然后复制结果，或下载合并文本 / 单张 TXT。',
      ],
      faqHeading: '常见问题',
      faq: [
        {
          question: '图片会上传到服务器吗？',
          answer:
            '不会。OCR 在浏览器内通过自托管 PaddleOCR ONNX 模型完成，图片不离开本机，唯一的网络请求是按需下载模型。',
        },
        {
          question: '支持中文和英文识别吗？',
          answer:
            '支持。使用 PaddleOCR PP-OCRv6 检测与识别模型，v6 small 含完整字典，适合中英混排；v6 tiny 速度更快，精度略低。',
        },
        {
          question: '一次能处理多少张图片、有大图限制吗？',
          answer:
            '每批最多 20 张，单张不超过 20 MB，支持 PNG、JPEG、WebP、BMP、AVIF；长边超过 4096 px 的图片会先缩小再识别。',
        },
        {
          question: '识别结果可以修改和导出吗？',
          answer:
            '可以。每张图片的识别结果可直接编辑并单独复制，整批结果可下载为合并文本或逐张 TXT 文件。',
        },
        {
          question: '断网还能用吗？',
          answer: '可以。模型首次下载后会缓存到浏览器 Cache Storage，之后离线也能继续识别。',
        },
      ],
    },
  },
};

/** Guide for one tool in one SEO language, or null when the tool has none. */
export function getToolGuide(id: string, lang: SeoLang): ToolGuide | null {
  if (!(id in TOOL_GUIDES)) return null;
  return TOOL_GUIDES[id as ToolGuideId][lang] ?? null;
}

/** SEO title and meta description for a guided tool (used by prerender and runtime head sync). */
export function toolGuideSeo(
  id: string,
  lang: SeoLang,
): { title: string; description: string } | null {
  const guide = getToolGuide(id, lang);
  if (!guide) return null;
  return {
    title: pageTitle(guide.seoTitle, lang),
    description: guide.seoDescription,
  };
}
