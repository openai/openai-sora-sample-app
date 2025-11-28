# Subject separation + AI background composition for aspect-ratio fixes

Goal: when an uploaded image does not match the target video aspect, keep the foreground subject as-is, generate a fresh background at the target ratio with OpenAI Image Generation, and composite them into a final frame for Sora.

## Flow / UX
- Add another option to the “Image handling” chooser: `Subject cutout + AI background`.
- On select and submit:
  1) Detect aspect mismatch (same tolerance as other plan).
  2) Run subject extraction to obtain an alpha mask from the uploaded image.
  3) Generate a background at the target ratio guided by the video prompt.
  4) Composite subject onto background with gentle feathering/shadow; preview the result.
- If subject extraction fails, warn and fall back to the `AI reframe` option (or crop if that is unavailable).

## Foreground extraction
- Client-side to avoid server CPU: integrate a lightweight segmentation lib (e.g., `@imgly/background-removal` WASM) loaded lazily when the mode is selected.
- Expose a helper `extractForeground(imageFile): Promise<{ subjectCanvas, maskCanvas }>` in `utils/image` (or a new `utils/segmentation.ts`), returning a PNG data URL with transparency.
- Handle timeouts (e.g., 8–10s) and oversized files by downscaling to a max dimension (e.g., 1536px) before segmentation to keep latency reasonable.

## Background generation (API)
- New route: `app/api/preprocess/generate-background/route.ts`
  - Payload: `{ prompt: string, targetSize: "1280x720" | "720x1280" | "1792x1024" | "1024x1792", styleHint?: string, baseImage?: { data, mimeType, name }, mask?: { data, mimeType, name } }`.
  - Preferred path: use Images API edit/inpainting with `image` + `mask` (mask transparent where background should be generated, opaque over the subject to preserve it). Build the base image by placing the segmented subject onto a transparent target-ratio canvas so the model fills the empty regions around it.
  - Call `client.images.generate` with `model: "gpt-image-1"`, `size` mapped from target, `quality: "high"`, `input_fidelity: "high"`, `prompt` derived from user prompt plus guidance such as “extend the scene naturally, coherent perspective, no extra subjects, keep lighting consistent”.
  - Fallback path (if mask/edit fails): background-only generation without mask, same parameters as above, and composite client-side.
  - Returns `{ url: dataUrl, width, height, description }`.
  - Error handling same as other API routes.

## Composition
- Add a `composeSubjectOnBackground` helper (canvas-based) that:
  - Accepts `{ backgroundDataUrl, subjectDataUrl, targetWidth, targetHeight }`.
  - Scales subject to occupy a configurable region (e.g., 35–65% of the shorter side) and centers it unless prompt suggests otherwise (keep simple: center by default).
  - Feathers the mask edges slightly and adds a soft shadow to reduce cutout artifacts.
  - Outputs a PNG data URL and `File` for Sora.
- Cache composites keyed by `(image hash + targetSize + prompt hash + mode)` to avoid recomputation on re-submit.

## Frontend wiring (App.tsx / useVideoForm)
- Extend `useVideoForm` to:
  - Store the original image dimensions and provide a way to set a “prepared” image file (instead of always cropping).
  - Maintain the selected image handling mode (persisted in localStorage).
- Submission flow when `Subject cutout + AI background` is active:
  1) If aspects match, skip to existing crop.
  2) Generate background via `/api/preprocess/generate-background`.
  3) Run subject extraction on the original file (downscaled if needed).
  4) Composite → get data URL → convert to `File` (`dataUrlToFile`).
  5) Use the composite file in `createVideo`.
  6) Update the UI thumbnail to the composite and show “Composite preview” badge.
- Surface progress states (e.g., “Extracting subject…”, “Generating background…”, “Compositing…”) near the submit button.

## Edge cases / fallbacks
- Segmentation fails or times out → fall back to `AI reframe` (or crop) with a visible notice.
- Background API error → fallback path as above.
- If the uploaded image already includes transparency, skip segmentation and reuse alpha directly.
- Ensure Remix submissions remain unchanged.

## Testing
- Manual scenarios:
  - Portrait person photo → 16:9 video: verify the person stays intact, background fills width, Sora accepts.
  - Busy background where segmentation may leak → confirm feathering/shadow hides minor artifacts.
  - Induce background API failure → confirm fallback path and user message.
  - Re-submit identical request → confirm cache prevents duplicate preprocessing.
- Keep helpers pure for ease of unit tests if a harness is added later (aspect tolerance, scaling math, placement ratios).
