# condensate

A digital fogged mirror. Your live, mirrored webcam feed fills the screen
like a bathroom mirror — perfectly clear at first. Blow into your mic and a
smoky, translucent haze spreads across the glass (color intact, not a
grayscale filter), like breathing on a cold window in winter. Pinch your
thumb and index finger together and drag a small brush over the glass to
wipe/"write" clear patches, revealing your reflection as clearly as a
regular camera; the fog slowly creeps back in afterward. A shutter button at
the bottom lets you snap a photo (with a 3-second countdown) and download
it.

## Stack

- Plain HTML/CSS/JS, no build step
- [MediaPipe Tasks Vision](https://developers.google.com/mediapipe/solutions/vision/hand_landmarker) (`HandLandmarker`) for hand/pinch tracking, running in a Web Worker (`hand-worker.js`) so its per-frame inference can't block rendering
- Web Audio API (`AnalyserNode`) for mic-based blow detection

## Status

Core loop is implemented:

- Your mirrored webcam feed fills the screen at the highest resolution the
  camera offers (requests 1920x1080, falls back gracefully otherwise) —
  perfectly clear until the first blow, no auto-fog on load
- The fog is a heavily blurred render of the video feed, lightly washed with
  white for a steam/condensation-like whiteness — without fully desaturating
  the original color into a grayscale filter
- The fog occupies a smoky, borderless region in the screen center (like a
  breath cloud), not the whole screen and not a discernible geometric shape:
  a "density map" of overlapping soft blobs — stretched and rotated into
  wispy, smoke-like tendrils, and scattered with a Gaussian (not uniform)
  distribution so density thins out organically in every direction rather
  than stopping at a hard edge — determines how foggy each part gets, so
  some patches end up denser than others, like real uneven condensation
- Blur intensity itself ramps ("ombre") from heavier at the oval's core to
  lighter near its border, rather than one uniform blur radius faded only by
  opacity — a second, lightly-blurred pass is blended in toward the edge
- Blowing into the mic (sustained elevated RMS) fogs up that oval region
  together, ramping in over ~1.5s (no flash) rather than snapping instantly
- Pinching thumb + index finger together and dragging over the screen wipes
  a small, precise circular hole through the blur — small enough to "write"
  with — punching through to reveal the sharp video as clearly as possible
  (only a faint residual trace remains under sustained wiping)
- Fog slowly regrows over wiped areas over time, ambiently drifting back
  toward the same patchy density pattern (so regrowth is uneven too)
- Hand tracking uses tightened confidence thresholds and exponential
  smoothing on the pinch position to cut down on jitter, for steadier
  tracking and more precise "writing". Detection itself runs in a Web
  Worker (`hand-worker.js`), fed transferable `ImageBitmap`s downscaled
  (aspect-preserved, `HAND_DETECT_MAX_DIMENSION`) from the video each
  frame, so its ~10-15ms per-call inference cost never blocks the main
  thread's rendering — `HandTracker.detect()` returns the latest available
  result immediately and the next one arrives asynchronously. The debug
  landmark overlay also skips drawing entirely (not just visually) while
  the debug panel is hidden
- A shutter button at the bottom center starts a 3-second countdown (shown
  full-screen), then snaps exactly what's on screen — mirrored video plus
  whatever fog/clarity is currently showing — and downloads it as a PNG
- A compact debug panel (mic RMS meter, mic/webcam/hand status, live pinch
  distance readout) sits tucked in the bottom-left corner, with a
  "Hide debug" toggle

Tune detection/effect feel via the constants at the top of `script.js`
(`BLOW_RMS_THRESHOLD`, `BLOW_SUSTAIN_MS`, `WIPE_RADIUS`, `WIPE_ERASE_STRENGTH`,
`WIPE_RESIDUAL_STRENGTH`, `FOG_REGROW_RATE`, `FOG_REGROW_MIN_STEP`,
`FOG_BUILDUP_RATE`, `FOG_BUILDUP_MS`, `DENSITY_BLOB_COUNT_BASE`,
`DENSITY_BLOB_MIN/MAX_ELONGATION`, `FOG_OVAL_HALF_WIDTH_FRAC`,
`FOG_OVAL_HALF_HEIGHT_FRAC`, `FOG_OVAL_SPREAD`, `PINCH_DISTANCE_THRESHOLD_PX`,
`FOG_BLUR_PX`, `FOG_BLUR_EDGE_PX`, `FOG_BLUR_EDGE_GRADIENT_START`,
`FOG_MAX_OPACITY`, `FOG_WHITE_TINT_ALPHA`, `HAND_DETECT_MAX_DIMENSION`,
`HAND_MIN_DETECTION_CONFIDENCE`,
`HAND_MIN_TRACKING_CONFIDENCE`, `HAND_SMOOTHING_FACTOR`, `FOG_RENDER_SCALE`,
`CAPTURE_COUNTDOWN_SECONDS`, etc).

The fog layer renders at a reduced internal resolution (`FOG_RENDER_SCALE`,
default 0.45x) and lets CSS stretch it back up — since the layer is always
blurred, this cuts the cost of the blur/bloom passes substantially with no
visible quality loss, and keeps the effect smooth at high viewport/camera
resolutions.

## Running locally

Webcam and mic access require HTTPS or `localhost`, so open this over a
local static server rather than as a `file://` URL.

```bash
npx serve .
```

or

```bash
python3 -m http.server 8000
```

Then open the printed local URL (e.g. `http://localhost:3000` or
`http://localhost:8000`) in a browser and grant camera/mic permissions
when prompted.

## Files

- `index.html` — page structure: full-screen mirror video, fog canvas, hand-tracking debug overlay, corner debug panel
- `style.css` — full-bleed layout and styling
- `script.js` — mic/webcam init, blow detection, fog rendering, the pinch-wipe interaction, and the main-thread side of hand tracking (sends frames to the worker, applies results)
- `hand-worker.js` — runs `HandLandmarker` in a Web Worker; loads `vendor/mediapipe-vision-bundle.js` via `importScripts()` (see the file's own comment for why it's a vendored CommonJS build rather than the CDN's ESM one)
- `vendor/mediapipe-vision-bundle.js` — a local copy of `@mediapipe/tasks-vision`'s CommonJS bundle, pinned to the same version used elsewhere (0.10.14)
