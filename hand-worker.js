// Classic (non-module) worker, deliberately, loading MediaPipe's CommonJS
// bundle via importScripts() rather than the ESM bundle. The ESM build's
// internal WASM loader itself calls importScripts(), which module scripts
// are never allowed to do — whether reached via a static import in a
// `type: "module"` worker or a dynamic import() in a classic one, the
// target is still evaluated as a module and hits the same restriction.
//
// The CJS bundle (vendor/mediapipe-vision-bundle.js — a local copy of
// @mediapipe/tasks-vision's vision_bundle.cjs) is a plain classic script
// given a minimal exports/module shim, so its internal importScripts()
// calls work fine once loaded this way. It's vendored locally rather than
// pulled from the CDN because jsDelivr serves .cjs with a MIME type
// (application/node) that importScripts() refuses to execute under strict
// MIME checking; renaming the same file to .js and serving it ourselves
// sidesteps that.
self.exports = {};
self.module = { exports: self.exports };
importScripts("vendor/mediapipe-vision-bundle.js");
const { FilesetResolver, HandLandmarker } = self.exports;

const MEDIAPIPE_WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

let landmarker = null;
let thumbLandmarkIndex = 4;
let indexLandmarkIndex = 8;

function createLandmarker(delegate, vision, options) {
  return HandLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: options.minHandDetectionConfidence,
    minHandPresenceConfidence: options.minHandPresenceConfidence,
    minTrackingConfidence: options.minTrackingConfidence,
  });
}

async function init(options) {
  thumbLandmarkIndex = options.thumbLandmarkIndex;
  indexLandmarkIndex = options.indexLandmarkIndex;

  try {
    const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
    try {
      landmarker = await createLandmarker("GPU", vision, options);
    } catch (gpuErr) {
      // Some browsers/contexts can't give a worker a GPU-backed WebGL
      // context — fall back to CPU rather than failing outright.
      landmarker = await createLandmarker("CPU", vision, options);
    }
    postMessage({ type: "ready" });
  } catch (err) {
    postMessage({ type: "error", message: String((err && err.message) || err) });
  }
}

function detect(imageBitmap, timestamp, requestId) {
  if (!landmarker) {
    imageBitmap.close();
    return;
  }
  try {
    const result = landmarker.detectForVideo(imageBitmap, timestamp);
    const hand = result.landmarks && result.landmarks.length > 0 ? result.landmarks[0] : null;
    const thumb = hand ? hand[thumbLandmarkIndex] : null;
    const index = hand ? hand[indexLandmarkIndex] : null;
    postMessage({
      type: "result",
      requestId,
      thumb: thumb ? { x: thumb.x, y: thumb.y } : null,
      index: index ? { x: index.x, y: index.y } : null,
    });
  } catch (err) {
    postMessage({ type: "error", message: String((err && err.message) || err) });
  } finally {
    imageBitmap.close();
  }
}

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "init") {
    init(msg.options);
  } else if (msg.type === "detect") {
    detect(msg.imageBitmap, msg.timestamp, msg.requestId);
  }
};
