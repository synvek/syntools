import type { ToolMeta } from '@/core/types';

export const imageOcrTool: ToolMeta = {
  id: 'image-ocr',
  name: '图片 OCR（批量）',
  description: '批量识别图片中的文字，支持编辑、复制与下载（PaddleOCR 本地推理）',
  category: 'image',
  keywords: [
    'ocr',
    '图片',
    '识别',
    '文字',
    '提取',
    '批量',
    '中文',
    'paddleocr',
    'image',
    'text',
    'recognize',
    'extract',
    'batch',
  ],
  icon: 'image',
  component: () => import('./ImageOcrTool'),
  weight: 25,
  relatedIds: ['pdf-extract-text', 'pdf-to-image', 'image-crop'],
};
