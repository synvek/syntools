import type { ToolMeta } from '@/core/types';

export const photoRestoreTool: ToolMeta = {
  id: 'photo-restore',
  name: '照片修复',
  description: '浏览器本地修复老照片：划痕折痕修补、去模糊、去黄校色与超分放大，不上传照片',
  category: 'image',
  keywords: [
    '照片修复',
    '老照片',
    '划痕',
    '去模糊',
    '超分',
    '放大',
    '去黄',
    'photo restore',
    'deblur',
    'upscale',
    'inpaint',
    'swin2sr',
  ],
  icon: 'magicWand',
  component: () => import('./PhotoRestoreTool'),
  weight: 24,
  relatedIds: ['photo-editor', 'image-adjust', 'image-compress', 'image-crop'],
};
