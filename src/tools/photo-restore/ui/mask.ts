export interface MaskPoint {
  x: number;
  y: number;
}

export interface MaskStroke {
  /** Stroke width in working-image pixels. */
  size: number;
  points: MaskPoint[];
}

export const MASK_COLOR = '#ffffff';

/** Draw a stored stroke onto a mask canvas (white = painted, transparent = untouched). */
export function drawMaskStroke(context: CanvasRenderingContext2D, stroke: MaskStroke): void {
  const points = stroke.points;
  if (points.length === 0) return;
  context.save();
  context.strokeStyle = MASK_COLOR;
  context.fillStyle = MASK_COLOR;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.lineWidth = stroke.size;
  if (points.length === 1) {
    context.beginPath();
    context.arc(points[0].x, points[0].y, Math.max(0.5, stroke.size / 2), 0, Math.PI * 2);
    context.fill();
  } else {
    context.beginPath();
    context.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) {
      context.lineTo(points[i].x, points[i].y);
    }
    context.stroke();
  }
  context.restore();
}

/** Extract the painted mask (0/255, alpha channel) from the mask canvas. */
export function readMaskFromCanvas(canvas: HTMLCanvasElement): Uint8ClampedArray | null {
  const context = canvas.getContext('2d');
  if (!context) return null;
  let pixels: ImageData;
  try {
    pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
  const mask = new Uint8ClampedArray(canvas.width * canvas.height);
  const data = pixels.data;
  for (let i = 0; i < mask.length; i += 1) {
    mask[i] = data[i * 4 + 3];
  }
  return mask;
}

export function createMaskCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
