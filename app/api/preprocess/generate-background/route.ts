import { NextResponse } from "next/server";
import OpenAI from "openai";
import { describeError, isRecord, resolveErrorStatus } from "@/lib/sora";
import { File } from "node:buffer";
import {
  formatRatioLabel,
  mapTargetToImageSize,
  type AllowedSize,
} from "../reframe-image/route";

type ImageSize = OpenAI.Images.ImageEditParams["size"];
type CompositionMode = "background-only" | "composite";

export const runtime = "nodejs";

const ALLOWED_SIZES = new Set<AllowedSize>([
  "1280x720",
  "720x1280",
  "1792x1024",
  "1024x1792",
]);

interface GenerateBackgroundPayload {
  prompt?: unknown;
  targetSize?: unknown;
  styleHint?: unknown;
  baseImage?: unknown;
  mask?: unknown;
  compositionMode?: unknown;
  compose?: unknown;
}

interface ImagePayload {
  data: string;
  mimeType: string;
  name: string;
}

const readString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const coerceTargetSize = (value: unknown): AllowedSize => {
  const candidate = readString(value);
  if (candidate && ALLOWED_SIZES.has(candidate as AllowedSize)) {
    return candidate as AllowedSize;
  }
  return "1280x720";
};

const sanitizeImagePayload = (value: unknown): ImagePayload | null => {
  if (!isRecord(value)) return null;
  const data = readString(value.data);
  if (!data) return null;
  const normalizedData = data.includes("base64,")
    ? data.split("base64,", 2)[1] || ""
    : data;
  if (!normalizedData) return null;
  return {
    data: normalizedData,
    mimeType: readString(value.mimeType) || "image/png",
    name: readString(value.name) || "image.png",
  };
};

const parseSize = (value: AllowedSize): { width: number; height: number } => {
  const [wRaw, hRaw] = value.split("x", 2);
  const width = Number(wRaw);
  const height = Number(hRaw);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1280, height: 720 };
  }
  return { width, height };
};

const buildPrompt = (
  prompt: string,
  targetSize: AllowedSize,
  styleHint: string | null | undefined,
  mode: CompositionMode
): string => {
  const trimmedPrompt = prompt.length > 1200 ? `${prompt.slice(0, 1200)}...` : prompt;
  const targetLabel = formatRatioLabel(targetSize);
  const parts =
    mode === "composite"
      ? [
          `Return a finished ${targetLabel} frame with the provided subject untouched (respect the mask as protected).`,
          "Do not alter the subject silhouette, pose, facial features, clothing, skin, or hair; keep proportions and texture realistic.",
          "Regenerate ONLY the background behind/around the subject; blend edges cleanly with no halos or color bleed.",
          "Match lighting, perspective, depth, and color balance to the subject; avoid plastic or over-smoothed look.",
          "Do NOT add extra people/creatures/props; avoid duplicates or ghosting. Keep hands/fingers/hair natural.",
        ]
      : [
          `Generate ONLY a clean background plate at ${targetLabel}.`,
          "No people, animals, vehicles, props, silhouettes, or foreground subjects—leave the scene free of characters.",
          "Extend environment, perspective, and lighting coherently; natural depth and parallax, no tiled or mirrored artifacts.",
          "Keep textures realistic (avoid plastic/over-smoothed surfaces) and avoid repeating patterns or obvious seams.",
        ];
  if (styleHint) {
    parts.push(`Style hint: ${styleHint}`);
  }
  parts.push(`Context from video prompt: ${trimmedPrompt}`);
  return parts.join(" ");
};

const extractBase64 = (entry: unknown): string | null => {
  if (!isRecord(entry)) return null;
  if (typeof entry.b64_json === "string" && entry.b64_json.trim()) {
    return entry.b64_json.trim();
  }
  if (typeof entry.url === "string" && entry.url.startsWith("data:image")) {
    const [, base64] = entry.url.split("base64,", 2);
    return base64 || null;
  }
  return null;
};

const fetchUrlAsBase64 = async (url: string): Promise<string | null> => {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    return `${buffer.toString("base64")}`;
  } catch {
    return null;
  }
};

const resolveBase64FromEntries = async (entries: unknown[]): Promise<string | null> => {
  for (const entry of entries) {
    const fromDirect = extractBase64(entry);
    if (fromDirect) return fromDirect;
    if (isRecord(entry) && typeof entry.url === "string") {
      const trimmed = entry.url.trim();
      if (trimmed.startsWith("http")) {
        const fetched = await fetchUrlAsBase64(trimmed);
        if (fetched) return fetched;
      }
    }
  }
  return null;
};

const toUploadableFile = (image: ImagePayload | null) =>
  image
    ? new File([Buffer.from(image.data, "base64")], image.name, {
        type: image.mimeType || "image/png",
      })
    : null;

const readCompositionMode = (value: unknown, composeFlag: unknown): CompositionMode => {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "composite") return "composite";
    if (normalized === "background-only") return "background-only";
  }
  if (composeFlag === true || composeFlag === "true") {
    return "composite";
  }
  return "background-only";
};

export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    const message = "OPENAI_API_KEY is not configured";
    return NextResponse.json({ error: { message } }, { status: 500 });
  }

  let rawPayload: GenerateBackgroundPayload;
  try {
    rawPayload = (await request.json()) as GenerateBackgroundPayload;
  } catch {
    return NextResponse.json(
      { error: { message: "Invalid JSON payload" } },
      { status: 400 }
    );
  }

  const prompt = readString(rawPayload.prompt);
  if (!prompt) {
    return NextResponse.json(
      { error: { message: "Prompt is required" } },
      { status: 400 }
    );
  }

  const targetSize = coerceTargetSize(rawPayload.targetSize);
  const { width: targetWidth, height: targetHeight } = parseSize(targetSize);
  const styleHint = readString(rawPayload.styleHint);
  const baseImage = sanitizeImagePayload(rawPayload.baseImage);
  const mask = sanitizeImagePayload(rawPayload.mask);
  const size: ImageSize = mapTargetToImageSize(targetSize);
  const requestedMode = readCompositionMode(rawPayload.compositionMode, rawPayload.compose);
  const activeMode: CompositionMode = baseImage ? requestedMode : "background-only";
  const instruction = buildPrompt(prompt, targetSize, styleHint, activeMode);
  const backgroundInstruction =
    activeMode === "background-only"
      ? instruction
      : buildPrompt(prompt, targetSize, styleHint, "background-only");

  const client = new OpenAI({
    apiKey,
    organization: process.env.OPENAI_ORG_ID?.trim() || undefined,
    project: process.env.OPENAI_PROJECT_ID?.trim() || undefined,
  });

  const respondWithImage = ({
    backgroundBase64,
    compositeBase64,
    description,
  }: {
    backgroundBase64?: string | null;
    compositeBase64?: string | null;
    description: string;
  }) => {
    if (!backgroundBase64 && !compositeBase64) {
      return NextResponse.json(
        { error: { message: "No generated image returned" } },
        { status: 502 }
      );
    }
    return NextResponse.json({
      url: backgroundBase64 ? `data:image/png;base64,${backgroundBase64}` : undefined,
      compositeUrl: compositeBase64 ? `data:image/png;base64,${compositeBase64}` : undefined,
      width: targetWidth,
      height: targetHeight,
      description,
    });
  };

  const runFallbackGenerate = async () => {
    const generation = await client.images.generate({
      model: "gpt-image-1",
      prompt: backgroundInstruction,
      size,
      quality: "high",
      n: 1,
    });
    const base64 = await resolveBase64FromEntries(generation.data ?? []);
    return respondWithImage({
      backgroundBase64: base64 || null,
      description: `AI background (${targetSize})`,
    });
  };

  try {
    if (baseImage) {
      const editParams: OpenAI.Images.ImageEditParams & {
        input_fidelity?: "high" | "low" | "auto";
      } = {
        model: "gpt-image-1",
        prompt: instruction,
        size,
        quality: "high",
        background: "auto",
        n: 1,
        image: toUploadableFile(baseImage) as OpenAI.Images.ImageEditParams["image"],
      };
      if (mask) {
        editParams.mask = toUploadableFile(mask) as OpenAI.Images.ImageEditParams["mask"];
      }
      editParams.input_fidelity = "high";

      const edit = await client.images.edit(editParams);
      const base64 = await resolveBase64FromEntries(edit.data ?? []);
      if (base64) {
        return respondWithImage({
          backgroundBase64: activeMode === "background-only" ? base64 : undefined,
          compositeBase64: activeMode === "composite" ? base64 : undefined,
          description: `AI ${activeMode === "composite" ? "composite" : "background"} (${targetSize})`,
        });
      }
      console.warn("[generate-background] Edit returned no image, falling back to prompt-only generation.");
      return runFallbackGenerate();
    }

    return await runFallbackGenerate();
  } catch (error) {
    console.error("[generate-background] error", error);
    const message = describeError(error, "Failed to generate background");
    const status = resolveErrorStatus(error);
    if (!baseImage) {
      return NextResponse.json({ error: { message } }, { status });
    }
    console.warn("[generate-background] edit failed, attempting prompt-only", {
      status,
      message,
    });
    try {
      return await runFallbackGenerate();
    } catch (fallbackError) {
      const fallbackMessage = describeError(fallbackError, message);
      const fallbackStatus = resolveErrorStatus(fallbackError);
      return NextResponse.json(
        { error: { message: fallbackMessage } },
        { status: fallbackStatus }
      );
    }
  }
}
