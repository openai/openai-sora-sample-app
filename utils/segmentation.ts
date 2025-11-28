import { dataUrlToFile } from "./image";
import { extractSubject } from "@/services/soraApi";

export interface ForegroundExtractionOptions {
  maxDimension?: number;
  timeoutMs?: number;
  prompt?: string;
}

export interface ForegroundExtractionResult {
  subjectDataUrl: string;
  maskDataUrl: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  usedOriginalTransparency: boolean;
}

export interface CompositionRequest {
  backgroundDataUrl: string;
  subjectDataUrl: string;
  targetWidth: number;
  targetHeight: number;
}

export interface CompositionResult {
  dataUrl: string;
  file: File;
  width: number;
  height: number;
}

const DEFAULT_MAX_DIMENSION = 1536;
const DEFAULT_TIMEOUT_MS = 120000;
const SUBJECT_SCALE_MIN = 0.35;
const SUBJECT_SCALE_MAX = 0.65;
const SUBJECT_SCALE_IDEAL = 0.5;

const canvasToBlob = (canvas: HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Failed to create blob from canvas"));
        return;
      }
      resolve(blob);
    }, type, quality);
  });

const fileToDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Unsupported image data"));
      }
    };
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Unable to load image"));
    img.crossOrigin = "anonymous";
    img.src = src;
  });

const drawScaledCanvas = async (
  file: File,
  maxDimension: number
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number; sourceWidth: number; sourceHeight: number }> => {
  const dataUrl = await fileToDataUrl(file);
  const img = await loadImage(dataUrl);
  const sourceWidth = img.naturalWidth || img.width;
  const sourceHeight = img.naturalHeight || img.height;
  if (!sourceWidth || !sourceHeight) {
    throw new Error("Missing image dimensions");
  }
  const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");
  ctx.drawImage(img, 0, 0, width, height);
  return { canvas, width, height, sourceWidth, sourceHeight };
};

const hasTransparency = (ctx: CanvasRenderingContext2D, width: number, height: number): boolean => {
  const imageData = ctx.getImageData(0, 0, width, height);
  const { data } = imageData;
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] < 250) {
      return true;
    }
  }
  return false;
};

const buildMaskFromAlpha = (source: CanvasRenderingContext2D, width: number, height: number): HTMLCanvasElement => {
  const { data } = source.getImageData(0, 0, width, height);
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = width;
  maskCanvas.height = height;
  const maskCtx = maskCanvas.getContext("2d");
  if (!maskCtx) throw new Error("Canvas context unavailable");
  const maskData = maskCtx.createImageData(width, height);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    const opaque = alpha > 6 ? 255 : 0;
    maskData.data[i] = 255;
    maskData.data[i + 1] = 255;
    maskData.data[i + 2] = 255;
    maskData.data[i + 3] = opaque;
  }
  maskCtx.putImageData(maskData, 0, 0);

  const blurCanvas = document.createElement("canvas");
  blurCanvas.width = width;
  blurCanvas.height = height;
  const blurCtx = blurCanvas.getContext("2d");
  if (!blurCtx) throw new Error("Canvas context unavailable");
  blurCtx.putImageData(maskData, 0, 0);
  blurCtx.filter = "blur(1.2px)";
  blurCtx.drawImage(blurCanvas, 0, 0);
  maskCtx.clearRect(0, 0, width, height);
  maskCtx.drawImage(blurCanvas, 0, 0);
  return maskCanvas;
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Segmentation timed out after ${timeoutMs}ms`)), timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });

const runSegmentation = async (
  file: File,
  maxDimension: number,
  timeoutMs: number,
  prompt?: string
): Promise<ForegroundExtractionResult> => {
  const { canvas, width, height, sourceWidth, sourceHeight } = await drawScaledCanvas(
    file,
    Math.max(64, maxDimension)
  );
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");

  const usedOriginalTransparency = hasTransparency(ctx, width, height);
  let subjectCanvas = canvas;

  if (!usedOriginalTransparency) {
    const blob = await canvasToBlob(canvas);
    const scaledFile = new File([blob], file.name || "image.png", {
      type: blob.type || "image/png",
    });
    const segmentationPromise = extractSubject({
      prompt,
      imageFile: scaledFile,
      width,
      height,
    });
    const response = await withTimeout(segmentationPromise, timeoutMs);
    const subjectUrl = response?.url;
    if (!subjectUrl) {
      throw new Error("Subject extraction returned no image");
    }
    const segmentedImage = await loadImage(subjectUrl);
    subjectCanvas = document.createElement("canvas");
    subjectCanvas.width = segmentedImage.naturalWidth || segmentedImage.width;
    subjectCanvas.height = segmentedImage.naturalHeight || segmentedImage.height;
    const subjectCtx = subjectCanvas.getContext("2d");
    if (!subjectCtx) throw new Error("Canvas context unavailable");
    subjectCtx.drawImage(
      segmentedImage,
      0,
      0,
      subjectCanvas.width,
      subjectCanvas.height
    );
  }

  const subjectCtx = subjectCanvas.getContext("2d");
  if (!subjectCtx) throw new Error("Canvas context unavailable");
  const maskCanvas = buildMaskFromAlpha(subjectCtx, subjectCanvas.width, subjectCanvas.height);

  const subjectDataUrl = subjectCanvas.toDataURL("image/png");
  const maskDataUrl = maskCanvas.toDataURL("image/png");

  return {
    subjectDataUrl,
    maskDataUrl,
    width: subjectCanvas.width,
    height: subjectCanvas.height,
    sourceWidth,
    sourceHeight,
    usedOriginalTransparency,
  };
};

export const extractForeground = async (
  file: File,
  options: ForegroundExtractionOptions = {}
): Promise<ForegroundExtractionResult> => {
  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const prompt = options.prompt;
  const fallbackDimension = Math.max(512, Math.round(maxDimension * 0.75));
  const fallbackTimeout = Math.max(timeoutMs + 5000, Math.round(timeoutMs * 1.5));
  const canFallback =
    fallbackDimension < maxDimension || fallbackTimeout > timeoutMs;

  try {
    return await runSegmentation(file, maxDimension, timeoutMs, prompt);
  } catch (error) {
    const message =
      (error as Error | undefined)?.message?.toLowerCase?.() || "";
    const isTimeout = message.includes("timed out") || message.includes("timeout");
    if (!canFallback || !isTimeout) {
      throw error;
    }
    try {
      console.warn(
        `[segmentation] primary extraction failed (${message || "unknown error"}); retrying with ${fallbackDimension}px and ${fallbackTimeout}ms`
      );
      return await runSegmentation(file, fallbackDimension, fallbackTimeout, prompt);
    } catch {
      throw error;
    }
  }
};

const computeSubjectPlacement = (
  subjectWidth: number,
  subjectHeight: number,
  targetWidth: number,
  targetHeight: number
) => {
  const shorterSide = Math.min(targetWidth, targetHeight);
  const subjectShorter = Math.min(subjectWidth, subjectHeight);
  const idealSize = shorterSide * SUBJECT_SCALE_IDEAL;
  const minSize = shorterSide * SUBJECT_SCALE_MIN;
  const maxSize = shorterSide * SUBJECT_SCALE_MAX;
  const idealScale = idealSize / subjectShorter;
  const minScale = minSize / subjectShorter;
  const maxScale = maxSize / subjectShorter;
  const scale = Math.min(Math.max(idealScale, minScale), maxScale);
  const width = subjectWidth * scale;
  const height = subjectHeight * scale;
  const x = (targetWidth - width) / 2;
  const y = (targetHeight - height) / 2;
  return { x, y, width, height, shorterSide };
};

const drawBackgroundCover = (
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  targetWidth: number,
  targetHeight: number
) => {
  const imgAspect = image.width / image.height;
  const targetAspect = targetWidth / targetHeight;
  let drawWidth: number;
  let drawHeight: number;
  if (imgAspect > targetAspect) {
    drawHeight = targetHeight;
    drawWidth = drawHeight * imgAspect;
  } else {
    drawWidth = targetWidth;
    drawHeight = drawWidth / imgAspect;
  }
  const offsetX = (targetWidth - drawWidth) / 2;
  const offsetY = (targetHeight - drawHeight) / 2;
  ctx.drawImage(image, offsetX, offsetY, drawWidth, drawHeight);
};

export const composeSubjectOnBackground = async ({
  backgroundDataUrl,
  subjectDataUrl,
  targetWidth,
  targetHeight,
}: CompositionRequest): Promise<CompositionResult> => {
  if (!backgroundDataUrl || !subjectDataUrl) {
    throw new Error("Missing composite inputs");
  }

  const [bgImage, subjectImage] = await Promise.all([
    loadImage(backgroundDataUrl),
    loadImage(subjectDataUrl),
  ]);

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");

  drawBackgroundCover(ctx, bgImage, targetWidth, targetHeight);

  const placement = computeSubjectPlacement(
    subjectImage.naturalWidth || subjectImage.width,
    subjectImage.naturalHeight || subjectImage.height,
    targetWidth,
    targetHeight
  );

  const featherBlur = Math.max(1.2, placement.shorterSide * 0.012);
  ctx.save();
  ctx.filter = `blur(${featherBlur}px)`;
  ctx.globalAlpha = 0.9;
  ctx.drawImage(subjectImage, placement.x, placement.y, placement.width, placement.height);
  ctx.restore();

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.28)";
  ctx.shadowBlur = Math.max(8, placement.shorterSide * 0.025);
  ctx.shadowOffsetY = Math.max(6, placement.shorterSide * 0.015);
  ctx.drawImage(subjectImage, placement.x, placement.y, placement.width, placement.height);
  ctx.restore();

  ctx.drawImage(subjectImage, placement.x, placement.y, placement.width, placement.height);

  const dataUrl = canvas.toDataURL("image/png");
  const file = await dataUrlToFile(
    dataUrl,
    `composite-${targetWidth}x${targetHeight}.png`
  );

  return {
    dataUrl,
    file,
    width: targetWidth,
    height: targetHeight,
  };
};

export const buildSubjectCanvasForSize = async (
  subjectDataUrl: string,
  targetWidth: number,
  targetHeight: number
): Promise<{ baseImageDataUrl: string; maskDataUrl: string }> => {
  const subjectImage = await loadImage(subjectDataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");

  const placement = computeSubjectPlacement(
    subjectImage.naturalWidth || subjectImage.width,
    subjectImage.naturalHeight || subjectImage.height,
    targetWidth,
    targetHeight
  );

  ctx.drawImage(subjectImage, placement.x, placement.y, placement.width, placement.height);
  const maskCanvas = buildMaskFromAlpha(ctx, targetWidth, targetHeight);
  const baseImageDataUrl = canvas.toDataURL("image/png");
  const maskDataUrl = maskCanvas.toDataURL("image/png");
  return { baseImageDataUrl, maskDataUrl };
};
