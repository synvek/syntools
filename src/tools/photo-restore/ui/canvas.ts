import {
  fitWorkingSize,
  PHOTO_MAX_INPUT_SIDE,
  PhotoError,
  validateSourceDimensions,
  type RgbaImage,
} from '../core';

export interface DecodedPhoto {
  image: RgbaImage;
  sourceWidth: number;
  sourceHeight: number;
  downscaled: boolean;
}

/** Paint an RGBA buffer into a canvas of the same pixel size. */
export function imageToCanvas(image: RgbaImage): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (!context) throw new PhotoError('ENCODE_FAILED');
  context.putImageData(
    new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
    0,
    0,
  );
  return canvas;
}

/** Decode a file (honoring EXIF orientation) and cap the long side to the working size. */
export async function decodePhotoFile(file: File): Promise<DecodedPhoto> {
  let bitmap: ImageBitmap;
  try {
    // `createImageBitmap` applies EXIF orientation by default ("from-image").
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PhotoError('DECODE_FAILED');
  }
  try {
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    validateSourceDimensions(sourceWidth, sourceHeight);
    const fitted = fitWorkingSize(sourceWidth, sourceHeight, PHOTO_MAX_INPUT_SIDE);
    const canvas = document.createElement('canvas');
    canvas.width = fitted.width;
    canvas.height = fitted.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new PhotoError('DECODE_FAILED');
    context.drawImage(bitmap, 0, 0, fitted.width, fitted.height);
    const pixels = context.getImageData(0, 0, fitted.width, fitted.height);
    return {
      image: {
        width: fitted.width,
        height: fitted.height,
        data: new Uint8ClampedArray(pixels.data),
      },
      sourceWidth,
      sourceHeight,
      downscaled: fitted.downscaled,
    };
  } finally {
    bitmap.close();
  }
}
