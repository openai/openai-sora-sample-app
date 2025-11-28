import { NextResponse } from "next/server";
import OpenAI from "openai";
import { File } from "node:buffer";
import { describeError, isRecord, resolveErrorStatus } from "@/lib/sora";

export const runtime = "nodejs";

type AllowedSize = "1024x1024" | "1024x1536" | "1536x1024";
type ImageSize = OpenAI.Images.ImageEditParams["size"];

interface ExtractSubjectPayload {
  prompt?: unknown;
  image?: unknown;
  width?: unknown;
  height?: unknown;
}

interface ImagePayload {
  data: string;
  mimeType: string;
  name: string;
}

const readString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const readNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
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

const toUploadableFile = (image: ImagePayload | null) =>
  image
    ? new File([Buffer.from(image.data, "base64")], image.name, {
        type: image.mimeType || "image/png",
      })
    : null;

const chooseSize = (width: number | null, height: number | null): AllowedSize => {
  if (width && height) {
    if (width >= height) return "1536x1024";
    return "1024x1536";
  }
  return "1024x1024";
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
    return buffer.toString("base64");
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

const buildPrompt = (prompt: string | null): string => {
  const trimmedPrompt = prompt ? (prompt.length > 800 ? `${prompt.slice(0, 800)}...` : prompt) : "";
  const parts = [
    "Return ONLY the main subject with the background fully transparent.",
    "Do not modify pose, face, hair, hands/fingers, clothing, or proportions; no repainting or plastic smoothing.",
    "Preserve fine alpha on hair strands and fingers; no halos or color fringes; keep edges crisp and natural.",
    "Do not add new elements or props; do not duplicate or ghost the subject.",
  ];
  if (trimmedPrompt) {
    parts.push(`Scene context: ${trimmedPrompt}`);
  }
  return parts.join(" ");
};

export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    const message = "OPENAI_API_KEY is not configured";
    return NextResponse.json({ error: { message } }, { status: 500 });
  }

  let rawPayload: ExtractSubjectPayload;
  try {
    rawPayload = (await request.json()) as ExtractSubjectPayload;
  } catch {
    return NextResponse.json(
      { error: { message: "Invalid JSON payload" } },
      { status: 400 }
    );
  }

  const image = sanitizeImagePayload(rawPayload.image);
  if (!image) {
    return NextResponse.json(
      { error: { message: "Image is required" } },
      { status: 400 }
    );
  }

  const imageFile = toUploadableFile(image);
  if (!imageFile) {
    return NextResponse.json(
      { error: { message: "Invalid image payload" } },
      { status: 400 }
    );
  }

  const width = readNumber(rawPayload.width);
  const height = readNumber(rawPayload.height);
  const size: ImageSize = chooseSize(width, height);
  const prompt = buildPrompt(readString(rawPayload.prompt));

  const client = new OpenAI({
    apiKey,
    organization: process.env.OPENAI_ORG_ID?.trim() || undefined,
    project: process.env.OPENAI_PROJECT_ID?.trim() || undefined,
  });

  try {
    const edit = await client.images.edit({
      model: "gpt-image-1",
      prompt,
      size,
      quality: "high",
      input_fidelity: "high",
      background: "transparent",
      n: 1,
      image: imageFile as OpenAI.Images.ImageEditParams["image"],
    });

    const base64 = await resolveBase64FromEntries(edit.data ?? []);
    if (!base64) {
      return NextResponse.json(
        { error: { message: "No generated mask returned" } },
        { status: 502 }
      );
    }

    const [sizeWidth, sizeHeight] = size.split("x", 2).map((value) => Number(value));
    return NextResponse.json({
      url: `data:image/png;base64,${base64}`,
      width: Number.isFinite(sizeWidth) ? sizeWidth : undefined,
      height: Number.isFinite(sizeHeight) ? sizeHeight : undefined,
      description: "AI subject extraction",
    });
  } catch (error) {
    console.error("[extract-subject] error", error);
    const message = describeError(error, "Failed to extract subject");
    const status = resolveErrorStatus(error);
    return NextResponse.json({ error: { message } }, { status });
  }
}
