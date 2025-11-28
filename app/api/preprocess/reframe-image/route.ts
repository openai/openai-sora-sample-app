import { NextResponse } from "next/server";
import OpenAI from "openai";
import { describeError, isRecord, resolveErrorStatus } from "@/lib/sora";

export type AllowedSize = "1280x720" | "720x1280" | "1792x1024" | "1024x1792";
type ImageSize = OpenAI.Images.ImageGenerateParams["size"];

const ALLOWED_SIZES = new Set<AllowedSize>([
  "1280x720",
  "720x1280",
  "1792x1024",
  "1024x1792",
]);

interface ReframeImagePayload {
  prompt?: unknown;
  targetSize?: unknown;
  image?: unknown;
  strategy?: unknown;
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

export const mapTargetToImageSize = (target: AllowedSize): ImageSize => {
  switch (target) {
    case "720x1280":
      return "1024x1536";
    case "1792x1024":
      return "1536x1024";
    case "1024x1792":
      return "1024x1536";
    case "1280x720":
    default:
      return "1536x1024";
  }
};

export const formatRatioLabel = (size: AllowedSize): string => {
  const [wRaw, hRaw] = size.split("x");
  const width = Number(wRaw);
  const height = Number(hRaw);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return size;
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = Math.max(1, gcd(width, height));
  const ratioW = Math.max(1, Math.round(width / divisor));
  const ratioH = Math.max(1, Math.round(height / divisor));
  return `${ratioW}:${ratioH} (${size})`;
};

export const buildInstruction = (prompt: string, targetSize: AllowedSize, strategy?: string): string => {
  const targetLabel = formatRatioLabel(targetSize);
  const trimmedPrompt = prompt.length > 1000 ? `${prompt.slice(0, 1000)}...` : prompt;
  const strategyNote =
    strategy === "outpaint"
      ? "Use gentle outpainting to extend the environment; never crop or zoom the subject."
      : "Extend the environment naturally without stretching, mirroring, or repeating artifacts.";
  return [
    `Reframe this image to a ${targetLabel} canvas.`,
    "Keep the main subject fully intact—do not alter body/face/hair or change pose, clothing, or expressions.",
    "Preserve original composition cues (camera angle, lighting, perspective, color tone).",
    strategyNote,
    "Avoid inventing extra subjects or props; only extend scene context and background detail.",
    "No smearing, ghosting, duplicated limbs, or plastic/over-smoothed textures.",
    `Context from video prompt: ${trimmedPrompt}`,
  ].join(" ");
};

const coerceImageData = (value: unknown) => {
  if (!isRecord(value)) return null;
  const data = readString(value.data);
  if (!data) return null;
  return {
    data,
    mimeType: readString(value.mimeType) || "image/png",
    name: readString(value.name) || "uploaded-image",
  };
};

export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    const message = "OPENAI_API_KEY is not configured";
    return NextResponse.json({ error: { message } }, { status: 500 });
  }

  let rawPayload: ReframeImagePayload;
  try {
    rawPayload = (await request.json()) as ReframeImagePayload;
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

  const imageData = coerceImageData(rawPayload.image);
  if (!imageData?.data) {
    return NextResponse.json(
      { error: { message: "Image data is required" } },
      { status: 400 }
    );
  }

  const targetSize = coerceTargetSize(rawPayload.targetSize);
  const imageGenSize = mapTargetToImageSize(targetSize);
  const [widthStr, heightStr] = targetSize.split("x", 2);
  const targetWidth = Number(widthStr);
  const targetHeight = Number(heightStr);
  const strategy = readString(rawPayload.strategy) || undefined;
  const instruction = buildInstruction(prompt, targetSize, strategy);

  const client = new OpenAI({
    apiKey,
    organization: process.env.OPENAI_ORG_ID?.trim() || undefined,
    project: process.env.OPENAI_PROJECT_ID?.trim() || undefined,
  });

  try {
    const startedAt = Date.now();
    console.log("[reframe-image] request", {
      targetSize,
      imageGenSize,
      promptLength: prompt.length,
      hasImage: Boolean(imageData?.data),
      mimeType: imageData?.mimeType,
      strategy,
    });
    const dataUrl = `data:${imageData.mimeType};base64,${imageData.data}`;
    const response = await client.responses.create({
      model: "gpt-4.1",
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: instruction,
            },
            {
              type: "input_image",
              image_url: dataUrl,
            },
          ],
        },
      ],
      tools: [
        {
          type: "image_generation",
          input_fidelity: "high",
          size: imageGenSize,
          quality: "high",
        },
      ],
    });

    const timingMs = Date.now() - startedAt;
    const outputs = Array.isArray(response.output) ? response.output : [];
    const outputTypes = outputs
      .map((entry) => (isRecord(entry) && typeof entry.type === "string" ? entry.type : "unknown"))
      .filter(Boolean);
    console.log("[reframe-image] response summary", {
      outputCount: outputs.length,
      outputTypes,
      requestId: (response as { id?: string }).id,
      timingMs,
    });

    const extractBase64 = (entry: unknown): string | null => {
      if (!isRecord(entry)) return null;
      if (typeof entry.base64 === "string" && entry.base64.trim()) return entry.base64.trim();
      if (typeof entry.result === "string" && entry.result.trim()) return entry.result.trim();
      if (isRecord(entry.image) && typeof entry.image.base64 === "string" && entry.image.base64.trim()) {
        return entry.image.base64.trim();
      }
      if (Array.isArray(entry.outputs)) {
        for (const candidate of entry.outputs) {
          const nested = extractBase64(candidate);
          if (nested) return nested;
        }
      }
      if (Array.isArray(entry.output_images)) {
        for (const candidate of entry.output_images) {
          const nested = extractBase64(candidate);
          if (nested) return nested;
        }
      }
      return null;
    };

    const base64Result =
      outputs
        .map((entry) => extractBase64(entry))
        .find((value): value is string => Boolean(value && value.trim()))
      || null;
    const url = base64Result ? `data:image/png;base64,${base64Result}` : null;

    if (!url) {
      console.error("[reframe-image] missing image in response", {
        output: response.output,
        outputTypes,
      });
      return NextResponse.json(
        { error: { message: "No reframed image returned" } },
        { status: 502 }
      );
    }

    return NextResponse.json({
      url,
      width: targetWidth,
      height: targetHeight,
      description: `AI reframed image (${targetSize})`,
      timingMs,
    });
  } catch (error) {
    console.error("[reframe-image] error", error);
    const message = describeError(error, "Failed to reframe image");
    const status = resolveErrorStatus(error);
    return NextResponse.json({ error: { message } }, { status });
  }
}
