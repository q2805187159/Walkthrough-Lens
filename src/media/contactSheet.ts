export interface ContactSheetFrame {
  frameNumber: number;
  timestampMs: number;
  width: number;
  height: number;
  image: Blob;
}

export interface ContactSheetOptions {
  cellWidth: number;
  cellHeight: number;
  titleHeight: number;
  gap: number;
  padding: number;
}

export interface ContactSheetCell {
  frameNumber: number;
  timestampMs: number;
  x: number;
  y: number;
  width: number;
  height: number;
  imageX: number;
  imageY: number;
  imageWidth: number;
  imageHeight: number;
}

export interface ContactSheetLayout {
  width: number;
  height: number;
  titleHeight: number;
  cells: ContactSheetCell[];
}

const DEFAULT_OPTIONS: ContactSheetOptions = {
  cellWidth: 640,
  cellHeight: 360,
  titleHeight: 48,
  gap: 16,
  padding: 20,
};

export function calculateContactSheetLayout(
  frames: Pick<ContactSheetFrame, 'frameNumber' | 'timestampMs' | 'width' | 'height'>[],
  columns: 2 | 3,
  options: ContactSheetOptions = DEFAULT_OPTIONS,
): ContactSheetLayout {
  if (frames.length === 0 || frames.length > columns * 2) {
    throw new Error(`[wl:contact-sheet] 当前网格可容纳 1 至 ${columns * 2} 帧`);
  }
  if (frames.some((frame) => frame.width <= 0 || frame.height <= 0)) {
    throw new Error('[wl:contact-sheet] 图片尺寸必须为正数');
  }

  const rows = Math.ceil(frames.length / columns);
  const width =
    options.padding * 2 + columns * options.cellWidth + (columns - 1) * options.gap;
  const height =
    options.padding * 2 +
    rows * (options.titleHeight + options.cellHeight) +
    (rows - 1) * options.gap;
  const cells = frames.map((frame, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = options.padding + column * (options.cellWidth + options.gap);
    const y =
      options.padding + row * (options.titleHeight + options.cellHeight + options.gap);
    const scale = Math.min(
      options.cellWidth / frame.width,
      options.cellHeight / frame.height,
    );
    const imageWidth = Math.round(frame.width * scale);
    const imageHeight = Math.round(frame.height * scale);
    return {
      frameNumber: frame.frameNumber,
      timestampMs: frame.timestampMs,
      x,
      y,
      width: options.cellWidth,
      height: options.titleHeight + options.cellHeight,
      imageX: x + Math.floor((options.cellWidth - imageWidth) / 2),
      imageY:
        y + options.titleHeight + Math.floor((options.cellHeight - imageHeight) / 2),
      imageWidth,
      imageHeight,
    };
  });
  return { width, height, titleHeight: options.titleHeight, cells };
}

function timestampLabel(timestampMs: number): string {
  const totalSeconds = Math.floor(timestampMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function createCanvas(
  width: number,
  height: number,
): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error('[wl:contact-sheet] Canvas 不可用');
}

function toBlob(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> {
  if ('convertToBlob' in canvas)
    return canvas.convertToBlob({ type: 'image/webp', quality: 0.92 });
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('[wl:contact-sheet] 图片编码失败')),
      'image/webp',
      0.92,
    );
  });
}

export async function createContactSheet(
  frames: ContactSheetFrame[],
  columns: 2 | 3,
  options: ContactSheetOptions = DEFAULT_OPTIONS,
): Promise<Blob> {
  const layout = calculateContactSheetLayout(frames, columns, options);
  const canvas = createCanvas(layout.width, layout.height);
  const context = canvas.getContext('2d') as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error('[wl:contact-sheet] 无法创建 2D Canvas 上下文');
  context.fillStyle = '#f4f5f7';
  context.fillRect(0, 0, layout.width, layout.height);

  const bitmaps: ImageBitmap[] = [];
  try {
    for (const [index, frame] of frames.entries()) {
      const bitmap = await createImageBitmap(frame.image);
      bitmaps.push(bitmap);
      const cell = layout.cells[index]!;
      context.fillStyle = '#20242c';
      context.fillRect(cell.x, cell.y, cell.width, layout.titleHeight);
      context.fillStyle = '#ffffff';
      context.font = '600 22px sans-serif';
      context.textBaseline = 'middle';
      context.fillText(
        `IMG_${String(frame.frameNumber).padStart(2, '0')}  ${timestampLabel(frame.timestampMs)}`,
        cell.x + 14,
        cell.y + layout.titleHeight / 2,
      );
      context.fillStyle = '#ffffff';
      context.fillRect(
        cell.x,
        cell.y + layout.titleHeight,
        cell.width,
        cell.height - layout.titleHeight,
      );
      context.drawImage(
        bitmap,
        cell.imageX,
        cell.imageY,
        cell.imageWidth,
        cell.imageHeight,
      );
      context.strokeStyle = '#c8cbd1';
      context.lineWidth = 1;
      context.strokeRect(cell.x, cell.y, cell.width, cell.height);
    }
    return await toBlob(canvas);
  } finally {
    for (const bitmap of bitmaps) bitmap.close();
  }
}

export async function createContactSheets(
  frames: ContactSheetFrame[],
  columns: 2 | 3,
): Promise<Blob[]> {
  const size = columns * 2;
  const sheets: Blob[] = [];
  for (let index = 0; index < frames.length; index += size) {
    sheets.push(await createContactSheet(frames.slice(index, index + size), columns));
  }
  return sheets;
}
