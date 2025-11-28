# Reframe uploaded images with OpenAI Image Generation (image-to-image)

Goal: when an uploaded image ratio differs from the selected Sora video size, automatically produce a target-ratio image via `gpt-image-1` image-to-image/outpainting and pass that to Sora instead of cropping away content.

## Flow / UX
- Add an “Image handling” chooser in the VideoForm (near the image upload CTA) with at least:
  - `Crop to fit` (current behavior, default).
  - `AI reframe (expand to fit)` (new).
- When an image is present, compute `sourceAspect = original width/height` (store from the uncropped file) and `targetAspect = parseSize(size)`.
  - If the aspects match within a tolerance (e.g., 1%), skip preprocessing and reuse current crop.
  - If mismatch and the AI option is selected, show a “Preparing image…” inline spinner before the Sora request.
- Show the generated reframe preview in the prompt area thumbnail so the user sees what will be sent.
- If AI processing fails, surface a toast/message and fall back to `Crop to fit` (do not block video generation).

## Backend additions
- New route: `app/api/preprocess/reframe-image/route.ts`
  - Payload: `{ image: { data: base64, mimeType, name }, prompt: string, targetSize: "1280x720" | "720x1280" | "1792x1024" | "1024x1792", strategy?: "outpaint" }`
  - Validate presence of `image.data` and `prompt`; enforce allowed sizes; reuse OPENAI_API_KEY/ORG/PROJECT headers.
- Use Responses API with `tools: [{ type: "image_generation", input_fidelity: "high", size: mappedSize, quality: "high" }]` and `model: "gpt-4.1"`, sending the upload as `input_image` (data URL) plus an `input_text` instruction. Map target size to the nearest *allowed* Images size (allowed: 1024x1024, 1024x1536, 1536x1024, auto), e.g., 1280x720/1792x1024 → 1536x1024, 720x1280/1024x1792 → 1024x1536; then resize the result down to the exact target size client-side to satisfy Sora.
    - Extract the generated base64 from the `image_generation_call` output entry.
    - `prompt`: derive from video prompt plus guardrail text, e.g., `Reframe this image to a {targetRatioLabel} canvas. Keep the main subject centered and extend the background naturally.` No need for masks; rely on outpainting.
    - `n: 1`, `quality: "high"`.
  - Response: `{ url: dataUrl, width, height, description, timingMs }` where `dataUrl` is `data:image/png;base64,...`.
  - Error handling mirrors other API routes (`describeError`, `resolveErrorStatus`).

## Frontend changes
- State:
  - Extend `useVideoForm` to expose the original image dimensions (read before cropping) and to allow storing a “preprocessed” File separate from the cropped default.
  - Add a new enum for image handling mode in `useVideoForm` and persist in localStorage (key `sora.imageMode`).
- Service:
  - Add `reframeImage` to `services/soraApi.ts` that posts to `/api/preprocess/reframe-image`, accepts `{ file, prompt, targetSize }`, and returns the `dataUrl`.
- Submission pipeline (App.tsx):
  - Before `createVideo`, when `imageFile` is set and mode is `AI reframe`, call `reframeImage` with the *original* file and the current prompt/size.
  - Convert returned `dataUrl` to `File` (reuse `dataUrlToFile`) and pass that file to `createVideo`.
  - Update preview thumbnail to the reframed output.
  - Cache by `(image filename + lastModified + targetSize + prompt snippet)` in memory to avoid re-calls when resubmitting; reset when the form is cleared.
- UI:
  - Add radio/select for the image handling mode with short helper text and a “why” tooltip about aspect-ratio mismatch.
  - Show a small badge “AI reframed to 1280x720” on the thumbnail when active.
  - Keep Remix flow unchanged (remix still blocks image overrides as today).

## Edge cases / fallbacks
- If the uploaded image is already smaller than the target size, allow upscaling; note in the helper text that some detail may be hallucinated.
- If the Image Generation API returns no data or errors, log, notify, and revert to the cropped image.
- If prompt is empty (should not happen because submit is disabled), skip AI step.
- Respect model/size sanitization already present (`sanitizeSizeForModel`).

## Testing
- Unit-like: add a small helper test for aspect-ratio tolerance logic and target-size mapping (if test harness exists); otherwise, keep functions pure and easily testable.
- Manual:
  - Upload 1:1 image, select 16:9 video, choose AI reframe → confirm preview shows widened background and Sora accepts the request.
  - Force API failure (e.g., disable key) → confirm fallback to crop and user warning.
  - Re-submit same prompt/image/size twice → verify cache avoids second preprocess call.
  - Portrait/landscape both directions to ensure correct size mapping (`1280x720` vs `720x1280`).
