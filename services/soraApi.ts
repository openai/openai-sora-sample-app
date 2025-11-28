import type { GeneratedImageSuggestion } from "@/types/generated";

export interface HttpError<T = unknown> extends Error {
  status: number;
  payload: T;
}

const API_BASE = "/api" as const;

const parseJson = async <T = unknown>(response: Response): Promise<T> => {
  const text = await response.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    console.error("Failed to parse JSON", error, { textPreview: text.slice(0, 500) });
    return {} as T;
  }
};

const buildHttpError = <T>(response: Response, payload: T): HttpError<T> => {
  const message =
    (payload as { error?: { message?: string } })?.error?.message
    || (payload as { raw?: string })?.raw
    || response.statusText
    || `Request failed (status ${response.status})`;
  // Emit diagnostic details for debugging failures.
  console.error("[soraApi] HTTP error", {
    status: response.status,
    statusText: response.statusText,
    url: response.url,
    message,
    payload,
  });
  const error = new Error(message) as HttpError<T>;
  error.status = response.status;
  error.payload = payload;
  return error;
};

const ensureOk = async <T = unknown>(response: Response): Promise<void> => {
  if (response.ok) return;
  const payload = await parseJson<T>(response);
  throw buildHttpError(response, payload);
};

const fileToBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const { result } = reader;
    if (typeof result === "string") {
      const base64 = result.split(",")[1] || result;
      resolve(base64);
    } else if (result instanceof ArrayBuffer) {
      const bytes = new Uint8Array(result);
      let binary = "";
      bytes.forEach((b) => {
        binary += String.fromCharCode(b);
      });
      resolve(btoa(binary));
    } else {
      reject(new Error("Unsupported file format"));
    }
  };
  reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
  reader.readAsDataURL(file);
});

const dataUrlToBase64 = (value: string): { data: string; mimeType: string } | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^data:(?<mime>[^;]+);base64,(?<data>.+)$/);
  if (match?.groups?.data) {
    return {
      data: match.groups.data,
      mimeType: match.groups.mime || "image/png",
    };
  }
  return { data: trimmed, mimeType: "image/png" };
};

export const requestVideoTitle = async <T = unknown>(prompt: string): Promise<T> => {
  const response = await fetch(`${API_BASE}/video-title`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  await ensureOk(response);
  return parseJson<T>(response);
};

export interface CreateVideoOptions {
  prompt: string;
  model: string;
  size: string;
  seconds: string | number;
  imageFile?: File | null;
}

export const createVideo = async <T = unknown>({
  prompt,
  model,
  size,
  seconds,
  imageFile,
}: CreateVideoOptions): Promise<T> => {
  let imagePayload: Record<string, string> | null = null;
  if (imageFile) {
    const base64 = await fileToBase64(imageFile);
    imagePayload = {
      data: base64,
      mimeType: imageFile.type || "application/octet-stream",
      name: imageFile.name || "uploaded-image",
    };
  }

  const response = await fetch(`${API_BASE}/generate-video`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, model, size, seconds, image: imagePayload }),
  });
  // Read response body with clone so we can log raw text on failures.
  const responseClone = response.clone();
  const rawText = await responseClone.text().catch(() => "");
  let payload: T | { raw?: string } = {} as T;
  if (rawText) {
    try {
      payload = JSON.parse(rawText) as T;
    } catch {
      payload = { raw: rawText } as unknown as T;
    }
  }
  if (!response.ok) {
    console.error("[soraApi] createVideo failed", {
      status: response.status,
      model,
      size,
      seconds,
      promptLength: prompt?.length ?? 0,
      hasImage: Boolean(imagePayload),
      payload,
      rawText: rawText?.slice(0, 500),
    });
    throw buildHttpError(response, payload as T);
  }
  return payload as T;
};

export interface RemixVideoOptions {
  videoId: string;
  prompt: string;
  model: string;
  size: string;
  seconds: string | number;
}

export const remixVideo = async <T = unknown>({
  videoId,
  prompt,
  model,
  size,
  seconds,
}: RemixVideoOptions): Promise<T> => {
  const response = await fetch(`${API_BASE}/remix-video`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ videoId, prompt, model, size, seconds }),
  });
  const payload = await parseJson<T>(response);
  if (!response.ok) {
    console.error("[soraApi] remixVideo failed", {
      status: response.status,
      model,
      size,
      seconds,
      payload,
    });
    throw buildHttpError(response, payload);
  }
  return payload;
};

export interface FetchVideoOptions {
  videoId: string;
}

export const fetchVideo = async <T = unknown>({ videoId }: FetchVideoOptions): Promise<T> => {
  const response = await fetch(`${API_BASE}/videos/${encodeURIComponent(videoId)}`);
  await ensureOk(response);
  return parseJson<T>(response);
};

export interface FetchVideoContentOptions extends FetchVideoOptions {
  variant?: string | null;
}

export const fetchVideoContent = async ({
  videoId,
  variant,
}: FetchVideoContentOptions): Promise<Blob> => {
  const query = variant ? `?variant=${encodeURIComponent(variant)}` : "";
  const response = await fetch(`${API_BASE}/videos/${encodeURIComponent(videoId)}/content${query}`);
  if (!response.ok) {
    const responseClone = response.clone();
    const rawText = await responseClone.text().catch(() => "");
    let payload: unknown = {};
    if (rawText && rawText.trim()) {
      try {
        payload = JSON.parse(rawText);
      } catch {
        payload = { raw: rawText };
      }
    } else {
      payload = { raw: "(empty body)" };
    }
    console.error("[soraApi] fetchVideoContent failed", {
      status: response.status,
      statusText: response.statusText,
      url: response.url,
      videoId,
      variant,
      payload,
      rawText: rawText?.slice(0, 500) || "(empty)",
    });
    throw buildHttpError(response, payload);
  }
  return response.blob();
};

export interface GenerateImagesRequest {
  prompt: string;
  size?: string;
  count?: number;
  model?: string;
}

export interface GenerateImagesResponse {
  images: GeneratedImageSuggestion[];
}

export const generateImages = async ({
  prompt,
  size,
  count,
  model,
}: GenerateImagesRequest): Promise<GeneratedImageSuggestion[]> => {
  const response = await fetch(`${API_BASE}/generate-images`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, size, count, model }),
  });
  const payload = await parseJson<GenerateImagesResponse>(response);
  if (!response.ok) {
    console.error("[soraApi] generateImages failed", {
      status: response.status,
      size,
      count,
      payload,
    });
    throw buildHttpError(response, payload);
  }
  return Array.isArray(payload.images) ? payload.images : [];
};

export interface SuggestPromptRequest {
  prompt?: string;
  seconds?: string | number;
  model?: string;
  size?: string;
}

export interface SuggestPromptResponse {
  prompt: string;
}

export const suggestVideoPrompt = async (
  params: SuggestPromptRequest,
): Promise<string> => {
  const response = await fetch(`${API_BASE}/suggest-prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const payload = await parseJson<SuggestPromptResponse>(response);
  if (!response.ok) {
    console.error("[soraApi] suggestVideoPrompt failed", {
      status: response.status,
      params,
      payload,
    });
    throw buildHttpError(response, payload);
  }
  return typeof payload.prompt === "string" ? payload.prompt.trim() : "";
};

export interface ReframeImageRequest {
  file: File;
  prompt: string;
  targetSize: string;
}

export interface ReframeImageResponse {
  url: string;
  width?: number;
  height?: number;
  description?: string;
  timingMs?: number;
}

export const reframeImage = async ({
  file,
  prompt,
  targetSize,
}: ReframeImageRequest): Promise<ReframeImageResponse> => {
  const base64 = await fileToBase64(file);
  const response = await fetch(`${API_BASE}/preprocess/reframe-image`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      targetSize,
      image: {
        data: base64,
        mimeType: file.type || "application/octet-stream",
        name: file.name || "uploaded-image",
      },
    }),
  });
  const responseClone = response.clone();
  const rawText = await responseClone.text().catch(() => "");
  let payload: ReframeImageResponse | { raw?: string } = {} as ReframeImageResponse;
  if (rawText) {
    try {
      payload = JSON.parse(rawText) as ReframeImageResponse;
    } catch {
      payload = { raw: rawText };
    }
  } else {
    payload = { raw: "(empty body)" } as unknown as ReframeImageResponse;
  }
  if (!response.ok) {
    const rawTextSnippet =
      rawText && rawText.trim() ? rawText.slice(0, 500) : "(empty)";
    console.error("[soraApi] reframeImage failed", {
      status: response.status,
      statusText: response.statusText,
      targetSize,
      promptLength: prompt?.length ?? 0,
      rawText: rawTextSnippet,
      payload,
      headers: Object.fromEntries(response.headers.entries()),
    });
    throw buildHttpError(response, (payload as ReframeImageResponse) || { raw: rawText });
  }
  return payload as ReframeImageResponse;
};

export type BackgroundTargetSize = "1280x720" | "720x1280" | "1792x1024" | "1024x1792";

export interface GenerateBackgroundRequest {
  prompt: string;
  targetSize: BackgroundTargetSize;
  styleHint?: string;
  baseImageDataUrl?: string | null;
  maskDataUrl?: string | null;
  baseImageFile?: File | null;
  maskFile?: File | null;
  compositionMode?: "background-only" | "composite";
}

export interface GenerateBackgroundResponse {
  url?: string;
  compositeUrl?: string;
  width?: number;
  height?: number;
  description?: string;
}

export interface ExtractSubjectRequest {
  prompt?: string;
  imageDataUrl?: string | null;
  imageFile?: File | null;
  width?: number;
  height?: number;
}

export interface ExtractSubjectResponse {
  url: string;
  width?: number;
  height?: number;
  description?: string;
}

const buildPayloadImage = async (
  file: File | null | undefined,
  dataUrl: string | null | undefined,
  fallbackName: string
) => {
  const normalizedFromDataUrl = dataUrl ? dataUrlToBase64(dataUrl) : null;
  if (normalizedFromDataUrl) {
    return {
      data: normalizedFromDataUrl.data,
      mimeType: normalizedFromDataUrl.mimeType,
      name: fallbackName,
    };
  }
  if (!file) return null;
  const base64 = await fileToBase64(file);
  return {
    data: base64,
    mimeType: file.type || "application/octet-stream",
    name: file.name || fallbackName,
  };
};

export const generateBackground = async ({
  prompt,
  targetSize,
  styleHint,
  baseImageDataUrl,
  maskDataUrl,
  baseImageFile,
  maskFile,
  compositionMode,
}: GenerateBackgroundRequest): Promise<GenerateBackgroundResponse> => {
  const [baseImage, mask] = await Promise.all([
    buildPayloadImage(baseImageFile, baseImageDataUrl, "base-image.png"),
    buildPayloadImage(maskFile, maskDataUrl, "mask.png"),
  ]);

  const response = await fetch(`${API_BASE}/preprocess/generate-background`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      targetSize,
      styleHint,
      baseImage,
      mask,
      compositionMode,
    }),
  });

  const payload = await parseJson<GenerateBackgroundResponse>(response);
  if (!response.ok) {
    console.error("[soraApi] generateBackground failed", {
      status: response.status,
      targetSize,
      hasBaseImage: Boolean(baseImage),
      hasMask: Boolean(mask),
      payload,
    });
    throw buildHttpError(response, payload);
  }
  return payload;
};

export const extractSubject = async ({
  prompt,
  imageDataUrl,
  imageFile,
  width,
  height,
}: ExtractSubjectRequest): Promise<ExtractSubjectResponse> => {
  const image = await buildPayloadImage(imageFile, imageDataUrl, "subject.png");

  const response = await fetch(`${API_BASE}/preprocess/extract-subject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      image,
      width,
      height,
    }),
  });

  const payload = await parseJson<ExtractSubjectResponse>(response);
  if (!response.ok) {
    console.error("[soraApi] extractSubject failed", {
      status: response.status,
      payload,
    });
    throw buildHttpError(response, payload);
  }
  return payload;
};

export { ensureOk };
