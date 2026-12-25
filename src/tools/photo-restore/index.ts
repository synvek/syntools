import type { ToolMeta } from '@/core/types';

export const photoRestoreTool: ToolMeta = {
  id: 'photo-restore',
  name: '照片修复',
  description:
    '浏览器本地修复老照片：划痕折痕修补、去模糊、去黄校色、黑白上色、超分放大与人脸增强，不上传照片',
  category: 'image',
  keywords: [
    '照片修复',
    '老照片',
    '划痕',
    '去模糊',
    '上色',
    '超分',
    '放大',
    '人脸增强',
    '去黄',
    'photo restore',
    'deblur',
    'upscale',
    'colorize',
    'inpaint',
    'gfpgan',
    'swin2sr',
  ],
  icon: 'magicWand',
  component: () => import('./PhotoRestoreTool'),
  weight: 24,
  relatedIds: ['photo-editor', 'image-adjust', 'image-compress', 'image-crop'],
};
