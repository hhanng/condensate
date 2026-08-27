// --- Blow detection tuning ---------------------------------------------
const BLOW_RMS_THRESHOLD = 0.12; // RMS level (0-1) considered "loud"
const BLOW_SUSTAIN_MS = 400; // how long RMS must stay elevated to count as a blow
const BLOW_SUSTAIN_FRACTION = 0.85; // fraction of samples in the window that must be above threshold
const BLOW_COOLDOWN_MS = 1000; // minimum time between consecutive blow triggers
const METER_MAX_RMS = 0.4; // RMS value that fills the debug meter bar completely
const FLASH_DURATION_MS = 200;

// --- Fog / wipe tuning --------------------------------------------------
// The fog's density varies across the screen (patchy, like real condensation)
// via a static "density map" of overlapping soft blobs. The live mask always
// animates toward that map rather than toward a flat value: slowly for
// ambient post-wipe regrowth, quickly (and uniformly across the whole
// screen) for the steam buildup after a blow.
const FOG_REGROW_RATE = 0.0009; // per-frame pull toward the density map (ambient regrowth after a wipe)
const FOG_BUILDUP_RATE = 0.033; // per-frame pull toward the density map right after a blow (~1.5s to converge)
// The mask canvas only has 8-bit alpha precision, and gets re-quantized
// after every draw call — a per-frame delta this small (rate * a modest
// density value) can round down to zero and never accumulate. Growth steps
// are batched until they're comfortably above that floor, then applied as
// one larger step; the time-averaged rate is unchanged.
const FOG_REGROW_MIN_STEP = 0.06;
const FOG_BUILDUP_MS = 1600; // how long the buildup ramp runs after a blow
const WIPE_RADIUS = 30; // px, radius of the wipe brush around the pinch midpoint — small enough to "write" with
const WIPE_ERASE_STRENGTH = 0.5; // max alpha removed per frame at the brush center
const WIPE_RESIDUAL_STRENGTH = 0.012; // alpha added back per frame at the brush center (kept tiny so wiped areas end up nearly fully clear)

const DENSITY_REFERENCE_AREA = 1280 * 720; // blob count scales relative to this viewport area
const DENSITY_BLOB_COUNT_BASE = 100; // blob count at the reference area — scaled up to match the larger oval so density doesn't thin out
const DENSITY_BLOB_MIN_RADIUS_FRAC = 0.1; // fraction of min(width,height)
const DENSITY_BLOB_MAX_RADIUS_FRAC = 0.32;
const DENSITY_BLOB_MIN_PEAK_ALPHA = 0.35; // per-blob peak alpha; overlaps compound into denser clumps
const DENSITY_BLOB_MAX_PEAK_ALPHA = 0.7;
const DENSITY_BLOB_MIN_ELONGATION = 1; // 1 = circular; higher stretches the blob into a wispy tendril
const DENSITY_BLOB_MAX_ELONGATION = 2.4;

// The fog is confined to a soft-edged horizontal oval in the screen center
// (like a breath cloud), not the whole screen.
const FOG_OVAL_HALF_WIDTH_FRAC = 0.55; // nominal horizontal half-extent, as a fraction of width (blob placement is Gaussian, not clipped, so this is a soft "typical extent" not a hard edge)
const FOG_OVAL_HALF_HEIGHT_FRAC = 0.36; // nominal vertical half-extent, as a fraction of height — smaller, for a horizontal oval
const FOG_OVAL_SPREAD = 0.55; // std deviation of blob placement, as a multiple of the half-extents above — higher spreads wisps further out

// --- Fog look: heavy blur, muted grey (not full black & white), low opacity
const FOG_RENDER_SCALE = 0.45; // internal render resolution vs. viewport; CSS stretches it up
const FOG_BLUR_PX = 90; // out-of-focus blur radius at the oval's core, in on-screen-equivalent px — enough to lose detail while keeping a smoky, translucent quality rather than a flat wash
const FOG_BLUR_EDGE_PX = 30; // lighter blur used near the oval's border, for an "ombre" gradient of blur intensity
const FOG_BLUR_EDGE_GRADIENT_START = 0; // fraction of the oval radius where the edge-blur layer starts mixing in (0 = starts right at the center)
const FOG_MAX_OPACITY = 0.88; // caps how opaque the fog ever gets, even at full density
const FOG_WHITE_TINT_ALPHA = 0.22; // a light white wash for a steam/condensation-like whiteness, without fully desaturating the original color

// --- Hand tracking / pinch gesture ---------------------------------------
// Detection itself runs in hand-worker.js (a Web Worker), so its ~10-15ms
// per-frame inference can't block fog rendering or the rest of the UI.
const HAND_MIN_DETECTION_CONFIDENCE = 0.6; // stricter than the 0.5 default, for steadier/less jittery tracking
const HAND_MIN_PRESENCE_CONFIDENCE = 0.6;
const HAND_MIN_TRACKING_CONFIDENCE = 0.6;
const HAND_SMOOTHING_FACTOR = 0.45; // exponential smoothing on the pinch midpoint (lower = smoother, more lag)
const HAND_DETECT_MAX_DIMENSION = 480; // frame fed to the hand model is downscaled to this on its longest edge (aspect-preserved, so landmark accuracy is unaffected) — the camera itself still captures at full resolution for the mirror and photo capture
const THUMB_TIP_LANDMARK = 4;
const INDEX_FINGERTIP_LANDMARK = 8;
const PINCH_DISTANCE_THRESHOLD_PX = 42; // in video pixel space, tune via the pinch readout in the debug panel

// --- Photo capture ---------------------------------------------------------
const CAPTURE_COUNTDOWN_SECONDS = 3;
// -------------------------------------------------------------------------

const Webcam = {
  stream: null,
  videoEl: null,

  async init() {
    this.videoEl = document.getElementById("mirror-video");
    setStatus("webcam-status", "webcam: requesting...", null);

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, facingMode: "user" },
      });
      this.videoEl.srcObject = this.stream;
      setStatus("webcam-status", "webcam: live", "ok");
      return true;
    } catch (err) {
      setStatus("webcam-status", "webcam: denied", "error");
      console.error("Webcam permission error:", err);
      return false;
    }
  },
};

const Mic = {
  stream: null,
  audioContext: null,
  analyser: null,
  dataArray: null,

  async init() {
    setStatus("mic-status", "mic: requesting...", null);

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const source = this.audioContext.createMediaStreamSource(this.stream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 1024;
      this.dataArray = new Uint8Array(this.analyser.fftSize);
      source.connect(this.analyser);
      setStatus("mic-status", "mic: live", "ok");
      return true;
    } catch (err) {
      setStatus("mic-status", "mic: denied", "error");
      console.error("Mic permission error:", err);
      return false;
    }
  },

  getRms() {
    this.analyser.getByteTimeDomainData(this.dataArray);
    let sumSquares = 0;
    for (let i = 0; i < this.dataArray.length; i++) {
      const normalized = (this.dataArray[i] - 128) / 128;
      sumSquares += normalized * normalized;
    }
    return Math.sqrt(sumSquares / this.dataArray.length);
  },
};

const BlowDetector = {
  samples: [], // { t, rms }
  lastTriggerAt: -Infinity,

  // Returns true the instant a sustained blow is detected.
  update(rms, now) {
    this.samples.push({ t: now, rms });
    const cutoff = now - BLOW_SUSTAIN_MS;
    while (this.samples.length && this.samples[0].t < cutoff) {
      this.samples.shift();
    }

    const windowFull = this.samples.length > 0 && this.samples[0].t <= cutoff + 20;
    const inCooldown = now - this.lastTriggerAt < BLOW_COOLDOWN_MS;
    if (!windowFull || inCooldown) return false;

    const aboveCount = this.samples.reduce((count, s) => count + (s.rms >= BLOW_RMS_THRESHOLD ? 1 : 0), 0);
    const fraction = aboveCount / this.samples.length;

    if (fraction >= BLOW_SUSTAIN_FRACTION) {
      this.lastTriggerAt = now;
      return true;
    }
    return false;
  },
};

const VolumeMeter = {
  fillEl: null,
  valueEl: null,
  thresholdEl: null,

  init() {
    this.fillEl = document.getElementById("volume-meter-fill");
    this.valueEl = document.getElementById("volume-meter-value");
    this.thresholdEl = document.getElementById("volume-meter-threshold");
    this.thresholdEl.style.left = `${Math.min(100, (BLOW_RMS_THRESHOLD / METER_MAX_RMS) * 100)}%`;
  },

  update(rms) {
    const pct = Math.min(100, (rms / METER_MAX_RMS) * 100);
    this.fillEl.style.width = `${pct}%`;
    this.fillEl.classList.toggle("hot", rms >= BLOW_RMS_THRESHOLD);
    this.valueEl.textContent = rms.toFixed(3);
  },
};

// Fog is rendered as a heavily blurred, muted-grey, low-opacity render of
// the current video frame drawn fresh every tick, masked by a separate,
// mutable alpha canvas covering the full-screen mirror. Nothing is shown
// until the first blow. The mask never targets a flat value — it always
// animates toward a static "density map" of overlapping soft blobs (patchy,
// like real condensation): slowly for ambient post-wipe regrowth, quickly
// and uniformly across the whole screen right after a blow. Pinch-wiping
// erases the mask locally (with a small residual add-back so a smudge
// remains, revealing the sharp <video> element underneath) independent of
// that regrowth process.
const FogSystem = {
  active: false,
  width: 0,
  height: 0,
  canvas: null,
  ctx: null,
  maskCanvas: null,
  maskCtx: null,
  densityMap: null,
  edgeCanvas: null,
  edgeCtx: null,
  ovalCx: 0,
  ovalCy: 0,
  ovalHalfWidth: 0,
  ovalHalfHeight: 0,
  buildupUntil: -Infinity,
  _regrowAccumulator: 0,

  init() {
    this.canvas = document.getElementById("fog-canvas");
    this.ctx = this.canvas.getContext("2d");
    this.maskCanvas = document.createElement("canvas");
    this.maskCtx = this.maskCanvas.getContext("2d");
    this.edgeCanvas = document.createElement("canvas");
    this.edgeCtx = this.edgeCanvas.getContext("2d");

    this.resize();
    // Nothing shows until the first blow — no auto-fog on load.
  },

  resize() {
    // Rendered at a reduced internal resolution and stretched up via CSS:
    // the layer is always blurred, so full device resolution (or even 1x
    // CSS-pixel resolution) is wasted work for a `filter: blur()` pass this
    // large. Blur radii and the wipe radius are scaled to match so the
    // on-screen result looks the same size either way.
    this.width = Math.round(window.innerWidth * FOG_RENDER_SCALE);
    this.height = Math.round(window.innerHeight * FOG_RENDER_SCALE);

    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.maskCanvas.width = this.width;
    this.maskCanvas.height = this.height;
    this.edgeCanvas.width = this.width;
    this.edgeCanvas.height = this.height;

    this._generateDensityMap();

    if (this.active) {
      this.maskCtx.globalCompositeOperation = "source-over";
      this.maskCtx.globalAlpha = 1;
      this.maskCtx.drawImage(this.densityMap, 0, 0, this.width, this.height);
    }
  },

  // A static field of overlapping soft blobs of varying size/position/peak
  // opacity, confined to a soft-edged horizontal oval in the center (like a
  // breath cloud) rather than the whole screen. Overlaps compound (plain
  // source-over), so some patches end up much denser than others, like real
  // uneven condensation.
  _generateDensityMap() {
    const map = document.createElement("canvas");
    map.width = this.width;
    map.height = this.height;
    const mctx = map.getContext("2d");
    const minDim = Math.min(this.width, this.height);

    const cx = this.width / 2;
    const cy = this.height / 2;
    const ovalHalfWidth = this.width * FOG_OVAL_HALF_WIDTH_FRAC;
    const ovalHalfHeight = this.height * FOG_OVAL_HALF_HEIGHT_FRAC;
    // Stashed for reuse in render() (the blur-intensity "ombre" gradient
    // shares this same oval shape).
    this.ovalCx = cx;
    this.ovalCy = cy;
    this.ovalHalfWidth = ovalHalfWidth;
    this.ovalHalfHeight = ovalHalfHeight;

    // Scaled against the actual viewport area, not this.width/height — those
    // are already shrunk by FOG_RENDER_SCALE for render-cost reasons, and
    // using them here would silently starve the blob count.
    const viewportArea = window.innerWidth * window.innerHeight;
    const blobCount = Math.round((DENSITY_BLOB_COUNT_BASE * viewportArea) / DENSITY_REFERENCE_AREA);

    // Gaussian-distributed placement — denser near the center, naturally
    // thinning out with occasional wisps reaching further, rather than a
    // uniform scatter cut off by a hard clip. This is what actually gives
    // the fog an irregular, borderless silhouette: no matter how organic
    // each blob looks, a uniform-random scatter clipped by a perfect
    // ellipse still reads as "a shape" from a distance.
    for (let i = 0; i < blobCount; i++) {
      const radius =
        (DENSITY_BLOB_MIN_RADIUS_FRAC + Math.random() * (DENSITY_BLOB_MAX_RADIUS_FRAC - DENSITY_BLOB_MIN_RADIUS_FRAC)) *
        minDim;
      const x = cx + gaussianRandom() * ovalHalfWidth * FOG_OVAL_SPREAD;
      const y = cy + gaussianRandom() * ovalHalfHeight * FOG_OVAL_SPREAD;
      const peak =
        DENSITY_BLOB_MIN_PEAK_ALPHA + Math.random() * (DENSITY_BLOB_MAX_PEAK_ALPHA - DENSITY_BLOB_MIN_PEAK_ALPHA);
      // Stretched and rotated into a wispy tendril, like smoke, rather than
      // a plain circular puff.
      const elongation =
        DENSITY_BLOB_MIN_ELONGATION + Math.random() * (DENSITY_BLOB_MAX_ELONGATION - DENSITY_BLOB_MIN_ELONGATION);
      const angle = Math.random() * Math.PI * 2;

      const gradient = mctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      gradient.addColorStop(0, `rgba(255,255,255,${peak})`);
      gradient.addColorStop(1, "rgba(255,255,255,0)");

      mctx.save();
      mctx.globalCompositeOperation = "source-over";
      mctx.translate(x, y);
      mctx.rotate(angle);
      mctx.scale(elongation, 1);
      mctx.fillStyle = gradient;
      mctx.beginPath();
      mctx.arc(0, 0, radius, 0, Math.PI * 2);
      mctx.fill();
      mctx.restore();
    }

    this.densityMap = map;
  },

  // Draws the video onto this.ctx using object-fit: cover math (matching the
  // <video> element's own on-screen sizing) and mirrors it to match the
  // element's CSS scaleX(-1). Assumes a filter/composite mode is already set.
  _drawVideoCover(video) {
    drawVideoCover(this.ctx, video, this.width, this.height);
  },

  // Called on every real blow: the whole screen fogs up together (not just
  // part of it), ramping in over FOG_BUILDUP_MS rather than snapping. The
  // very first call also flips on rendering.
  triggerFullFog() {
    this.active = true;
    this.buildupUntil = performance.now() + FOG_BUILDUP_MS;
  },

  // Pulls the mask toward the density map, uniformly across the whole
  // screen: slowly by default (ambient regrowth after a wipe), quickly for a
  // while right after a blow (steam building up). Since the target itself is
  // patchy, both come out uneven for free. Growth is batched (see
  // FOG_REGROW_MIN_STEP) rather than applied every single frame, so slow
  // steps don't get lost to the mask canvas's 8-bit alpha precision.
  regrow(now) {
    if (!this.active) return;
    const rate = now < this.buildupUntil ? FOG_BUILDUP_RATE : FOG_REGROW_RATE;
    this._regrowAccumulator += rate;
    if (this._regrowAccumulator < FOG_REGROW_MIN_STEP) return;

    const step = Math.min(1, this._regrowAccumulator);
    this._regrowAccumulator = 0;
    this.maskCtx.globalCompositeOperation = "source-over";
    this.maskCtx.globalAlpha = step;
    this.maskCtx.drawImage(this.densityMap, 0, 0, this.width, this.height);
    this.maskCtx.globalAlpha = 1;
  },

  wipeAt(xNorm, yNorm) {
    if (!this.active) return;
    const x = xNorm * this.width;
    const y = yNorm * this.height;
    const radius = WIPE_RADIUS * FOG_RENDER_SCALE;

    this.maskCtx.globalCompositeOperation = "destination-out";
    this.maskCtx.fillStyle = this._radialGradient(x, y, radius, WIPE_ERASE_STRENGTH);
    this.maskCtx.beginPath();
    this.maskCtx.arc(x, y, radius, 0, Math.PI * 2);
    this.maskCtx.fill();

    this.maskCtx.globalCompositeOperation = "source-over";
    this.maskCtx.fillStyle = this._radialGradient(x, y, radius, WIPE_RESIDUAL_STRENGTH);
    this.maskCtx.beginPath();
    this.maskCtx.arc(x, y, radius, 0, Math.PI * 2);
    this.maskCtx.fill();
  },

  _radialGradient(x, y, radius, centerAlpha) {
    const g = this.maskCtx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0, `rgba(255,255,255,${centerAlpha})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    return g;
  },

  render() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    if (!this.active) return;

    const video = Webcam.videoEl;
    if (!video || video.readyState < 2 || !video.videoWidth) return;

    // Heavily blurred core pass — strong enough that detail is lost, not
    // just softened. Color is left untouched, no desaturation/tint.
    ctx.save();
    ctx.filter = `blur(${FOG_BLUR_PX * FOG_RENDER_SCALE}px)`;
    this._drawVideoCover(video);
    ctx.restore();

    // A second, much more lightly-blurred pass, confined to a mask that
    // ramps from transparent at the oval's center to opaque at its border —
    // composited on top, this softens the heavy blur into a genuine "ombre"
    // gradient of blur intensity toward the edge, rather than just an
    // opacity fade of a single uniform blur.
    this.edgeCtx.clearRect(0, 0, this.width, this.height);
    this.edgeCtx.save();
    this.edgeCtx.filter = `blur(${FOG_BLUR_EDGE_PX * FOG_RENDER_SCALE}px)`;
    drawVideoCover(this.edgeCtx, video, this.width, this.height);
    this.edgeCtx.restore();

    this.edgeCtx.save();
    this.edgeCtx.globalCompositeOperation = "destination-in";
    this.edgeCtx.translate(this.ovalCx, this.ovalCy);
    this.edgeCtx.scale(1, this.ovalHalfHeight / this.ovalHalfWidth);
    const edgeGradient = this.edgeCtx.createRadialGradient(
      0, 0, this.ovalHalfWidth * FOG_BLUR_EDGE_GRADIENT_START,
      0, 0, this.ovalHalfWidth
    );
    edgeGradient.addColorStop(0, "rgba(255,255,255,0)");
    edgeGradient.addColorStop(1, "rgba(255,255,255,1)");
    this.edgeCtx.fillStyle = edgeGradient;
    this.edgeCtx.fillRect(-100000, -100000, 200000, 200000);
    this.edgeCtx.restore();

    ctx.drawImage(this.edgeCanvas, 0, 0, this.width, this.height);

    // A light white wash for a steam-like whiteness, short of fully
    // desaturating the original color.
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = `rgba(255,255,255,${FOG_WHITE_TINT_ALPHA})`;
    ctx.fillRect(0, 0, this.width, this.height);

    // Cap overall opacity so the fog stays light even at full density.
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = `rgba(255,255,255,${FOG_MAX_OPACITY})`;
    ctx.fillRect(0, 0, this.width, this.height);

    // Mask by the wipe/regrow alpha to reveal the sharp video beneath.
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(this.maskCanvas, 0, 0, this.width, this.height);
    ctx.globalCompositeOperation = "source-over";
  },
};

// Maps a normalized point in the *video's own frame* to a normalized,
// mirrored point on screen, accounting for the object-fit: cover crop the
// video undergoes when its aspect ratio doesn't match the viewport's.
function mapVideoToScreen(nx, ny, videoW, videoH) {
  const viewW = window.innerWidth;
  const viewH = window.innerHeight;
  if (!videoW || !videoH || !viewW || !viewH) return null;

  const scale = Math.max(viewW / videoW, viewH / videoH);
  const dispW = videoW * scale;
  const dispH = videoH * scale;
  const offsetX = (viewW - dispW) / 2;
  const offsetY = (viewH - dispH) / 2;
  const screenX = offsetX + nx * dispW;
  const screenY = offsetY + ny * dispH;
  const mirroredX = viewW - screenX;

  return { x: clamp01(mirroredX / viewW), y: clamp01(screenY / viewH) };
}

// Draws `video` onto `ctx` filling a targetW x targetH rect using
// object-fit: cover math, mirrored to match the <video> element's own CSS
// scaleX(-1). Assumes any filter/composite mode the caller wants is already
// set, and that the caller wraps this in its own ctx.save()/restore().
function drawVideoCover(ctx, video, targetW, targetH) {
  const videoW = video.videoWidth;
  const videoH = video.videoHeight;
  const scale = Math.max(targetW / videoW, targetH / videoH);
  const dispW = videoW * scale;
  const dispH = videoH * scale;
  const offsetX = (targetW - dispW) / 2;
  const offsetY = (targetH - dispH) / 2;

  ctx.translate(targetW, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, offsetX, offsetY, dispW, dispH);
}

const HandTracker = {
  worker: null,
  workerReady: false,
  busy: false,
  requestCounter: 0,
  _pendingVideoSize: null,
  lastVideoTime: -1,
  overlayCanvas: null,
  overlayCtx: null,
  dpr: 1,
  width: 0,
  height: 0,
  _lastResult: null,
  _smoothedMidpoint: null,

  async init() {
    try {
      // Classic worker, not "type: module" — see the comment at the top of
      // hand-worker.js for why.
      this.worker = new Worker("hand-worker.js?v=33");

      const ready = new Promise((resolve) => {
        const onFirstMessage = (event) => {
          const msg = event.data;
          if (msg.type === "ready") {
            this.worker.removeEventListener("message", onFirstMessage);
            resolve(true);
          } else if (msg.type === "error") {
            this.worker.removeEventListener("message", onFirstMessage);
            console.error("HandLandmarker worker error:", msg.message);
            resolve(false);
          }
        };
        this.worker.addEventListener("message", onFirstMessage);
      });

      this.worker.postMessage({
        type: "init",
        options: {
          minHandDetectionConfidence: HAND_MIN_DETECTION_CONFIDENCE,
          minHandPresenceConfidence: HAND_MIN_PRESENCE_CONFIDENCE,
          minTrackingConfidence: HAND_MIN_TRACKING_CONFIDENCE,
          thumbLandmarkIndex: THUMB_TIP_LANDMARK,
          indexLandmarkIndex: INDEX_FINGERTIP_LANDMARK,
        },
      });

      if (!(await ready)) {
        setStatus("hand-status", "hand: failed", "error");
        return false;
      }

      this.worker.addEventListener("message", (event) => this._handleWorkerMessage(event.data));

      this.overlayCanvas = document.getElementById("hand-debug-canvas");
      this.overlayCtx = this.overlayCanvas.getContext("2d");
      this.resize();
      this.workerReady = true;
      setStatus("hand-status", "hand: ready", "ok");
      return true;
    } catch (err) {
      setStatus("hand-status", "hand: failed", "error");
      console.error("HandLandmarker init error:", err);
      return false;
    }
  },

  resize() {
    if (!this.overlayCanvas) return;
    this.dpr = window.devicePixelRatio || 1;
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.overlayCanvas.width = this.width * this.dpr;
    this.overlayCanvas.height = this.height * this.dpr;
    this.overlayCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  },

  // Kicks off an async detection request on the worker (if one isn't
  // already in flight) and returns the most recently available result
  // immediately. Detection now runs off the main thread, so a fresh result
  // arrives ~1 frame later via _handleWorkerMessage rather than blocking
  // this call — trading a small amount of latency for zero main-thread
  // stalls.
  detect(videoEl, nowMs) {
    if (!this.workerReady || videoEl.readyState < 2 || !videoEl.videoWidth) return this._lastResult;

    if (!this.busy && videoEl.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = videoEl.currentTime;
      this._requestDetection(videoEl, nowMs);
    }

    return this._lastResult;
  },

  async _requestDetection(videoEl, timestamp) {
    this.busy = true;
    const videoW = videoEl.videoWidth;
    const videoH = videoEl.videoHeight;
    try {
      // Downscaled (aspect-preserved) before transfer — landmarks come back
      // normalized either way, so this costs no accuracy, only trims the
      // bitmap handed to the worker. The camera itself keeps capturing at
      // full resolution for the mirror and photo capture.
      const scale = Math.min(1, HAND_DETECT_MAX_DIMENSION / Math.max(videoW, videoH));
      const w = Math.max(1, Math.round(videoW * scale));
      const h = Math.max(1, Math.round(videoH * scale));
      const bitmap = await createImageBitmap(videoEl, { resizeWidth: w, resizeHeight: h, resizeQuality: "low" });

      this._pendingVideoSize = { videoW, videoH };
      this.worker.postMessage({ type: "detect", imageBitmap: bitmap, timestamp, requestId: ++this.requestCounter }, [
        bitmap,
      ]);
    } catch (err) {
      this.busy = false;
      console.error("Hand detection request failed:", err);
    }
  },

  _handleWorkerMessage(msg) {
    if (msg.type === "error") {
      this.busy = false;
      console.error("HandLandmarker worker error:", msg.message);
      return;
    }
    if (msg.type !== "result") return;
    this.busy = false;

    const { thumb, index } = msg;
    if (!thumb || !index) {
      this._lastResult = null;
      this._smoothedMidpoint = null; // don't smooth across a tracking gap
      this._clearOverlay();
      setStatus("hand-status", "hand: no hand", null);
      setPinchDisplay(null, false);
      return;
    }

    const { videoW, videoH } = this._pendingVideoSize;

    const dxPx = (thumb.x - index.x) * videoW;
    const dyPx = (thumb.y - index.y) * videoH;
    const distancePx = Math.hypot(dxPx, dyPx);
    const pinching = distancePx <= PINCH_DISTANCE_THRESHOLD_PX;

    const midpointVideo = { x: (thumb.x + index.x) / 2, y: (thumb.y + index.y) / 2 };
    const midpointScreen = mapVideoToScreen(midpointVideo.x, midpointVideo.y, videoW, videoH);
    const smoothedMidpoint = this._smooth(midpointScreen);

    // Skip the overlay draw entirely (not just visually) when the debug
    // panel is hidden — it's otherwise wasted work every frame.
    if (!document.body.classList.contains("debug-hidden")) {
      this._drawOverlay(thumb, index, midpointVideo, videoW, videoH, pinching);
    }
    setStatus("hand-status", "hand: tracking", "ok");
    setPinchDisplay(distancePx, pinching);

    this._lastResult = smoothedMidpoint ? { pinching, midpointScreen: smoothedMidpoint } : null;
  },

  // Exponential smoothing on the pinch midpoint to damp per-frame landmark
  // jitter, so fine "writing" motions with the wipe brush stay steady.
  _smooth(point) {
    if (!point) return point;
    if (!this._smoothedMidpoint) {
      this._smoothedMidpoint = point;
      return point;
    }
    this._smoothedMidpoint = {
      x: this._smoothedMidpoint.x + (point.x - this._smoothedMidpoint.x) * HAND_SMOOTHING_FACTOR,
      y: this._smoothedMidpoint.y + (point.y - this._smoothedMidpoint.y) * HAND_SMOOTHING_FACTOR,
    };
    return this._smoothedMidpoint;
  },

  _drawOverlay(thumb, index, midpointVideo, videoW, videoH, pinching) {
    const ctx = this.overlayCtx;
    ctx.clearRect(0, 0, this.width, this.height);

    const thumbScreen = mapVideoToScreen(thumb.x, thumb.y, videoW, videoH);
    const indexScreen = mapVideoToScreen(index.x, index.y, videoW, videoH);
    const midScreen = mapVideoToScreen(midpointVideo.x, midpointVideo.y, videoW, videoH);
    if (!thumbScreen || !indexScreen || !midScreen) return;

    const tx = thumbScreen.x * this.width;
    const ty = thumbScreen.y * this.height;
    const ix = indexScreen.x * this.width;
    const iy = indexScreen.y * this.height;
    const mx = midScreen.x * this.width;
    const my = midScreen.y * this.height;

    ctx.strokeStyle = pinching ? "rgba(78,201,176,0.7)" : "rgba(79,193,255,0.4)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(ix, iy);
    ctx.stroke();

    ctx.fillStyle = "rgba(79,193,255,0.8)";
    for (const [x, y] of [[tx, ty], [ix, iy]]) {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = pinching ? "rgba(78,201,176,0.9)" : "rgba(255,255,255,0.5)";
    ctx.beginPath();
    ctx.arc(mx, my, pinching ? 9 : 6, 0, Math.PI * 2);
    ctx.fill();
  },

  _clearOverlay() {
    if (this.overlayCtx) this.overlayCtx.clearRect(0, 0, this.width, this.height);
  },
};

const DebugToggle = {
  init() {
    const btn = document.getElementById("toggle-debug");
    btn.addEventListener("click", () => {
      const hidden = document.body.classList.toggle("debug-hidden");
      btn.textContent = hidden ? "Show debug" : "Hide debug";
    });
  },
};

// Captures a snapshot of exactly what's on screen (mirrored video + whatever
// fog/clarity is currently showing) after a short countdown, and hands it to
// the browser as a PNG download.
const CaptureSystem = {
  button: null,
  countdownEl: null,
  counting: false,

  init() {
    this.button = document.getElementById("capture-button");
    this.countdownEl = document.getElementById("countdown-overlay");
    this.button.addEventListener("click", () => this.startCountdown());
  },

  startCountdown() {
    if (this.counting) return;
    this.counting = true;
    this.button.disabled = true;

    let remaining = CAPTURE_COUNTDOWN_SECONDS;
    this.countdownEl.textContent = remaining;
    this.countdownEl.classList.add("active");

    const tick = () => {
      remaining -= 1;
      if (remaining > 0) {
        this.countdownEl.textContent = remaining;
        setTimeout(tick, 1000);
      } else {
        this.countdownEl.classList.remove("active");
        this.counting = false;
        this.button.disabled = false;
        this.capture();
      }
    };
    setTimeout(tick, 1000);
  },

  capture() {
    const video = Webcam.videoEl;
    if (!video || !video.videoWidth) return;

    flashScreen();

    // Match the sharpness of what's actually on screen: the video's own
    // display resolution, not the (deliberately reduced) fog canvas size.
    const dpr = window.devicePixelRatio || 1;
    const outWidth = Math.round(window.innerWidth * dpr);
    const outHeight = Math.round(window.innerHeight * dpr);

    const out = document.createElement("canvas");
    out.width = outWidth;
    out.height = outHeight;
    const octx = out.getContext("2d");

    octx.save();
    drawVideoCover(octx, video, outWidth, outHeight);
    octx.restore();

    // Layer the current fog/clarity state exactly as displayed, stretched
    // up from its reduced internal render resolution.
    octx.drawImage(FogSystem.canvas, 0, 0, outWidth, outHeight);

    out.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `condensate-${Date.now()}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, "image/png");
  },
};

function triggerFogEvent(rms) {
  console.log(`[condensate] blow detected (rms=${rms.toFixed(3)})`);
  FogSystem.triggerFullFog();
}

let flashTimeoutId = null;
function flashScreen() {
  const flashEl = document.getElementById("blow-flash");
  flashEl.classList.add("active");
  clearTimeout(flashTimeoutId);
  flashTimeoutId = setTimeout(() => flashEl.classList.remove("active"), FLASH_DURATION_MS);
}

function setPinchDisplay(distancePx, pinching) {
  const el = document.getElementById("pinch-value");
  if (distancePx == null) {
    el.textContent = "–";
    el.classList.remove("active");
    return;
  }
  el.textContent = `${distancePx.toFixed(0)}px${pinching ? " ●" : ""}`;
  el.classList.toggle("active", pinching);
}

function clamp01(v) {
  return Math.min(1, Math.max(0, v));
}

// Standard-normal random value via the Box-Muller transform, used to
// scatter fog blobs so they thin out organically instead of stopping at a
// hard boundary.
function gaussianRandom() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function setStatus(elementId, label, state) {
  const el = document.getElementById(elementId);
  el.textContent = label;
  el.classList.remove("ok", "error");
  if (state) el.classList.add(state);
}

function handleResize() {
  FogSystem.resize();
  HandTracker.resize();
}

function mainLoop(nowMs) {
  if (Mic.analyser) {
    const rms = Mic.getRms();
    VolumeMeter.update(rms);
    if (BlowDetector.update(rms, performance.now())) {
      triggerFogEvent(rms);
    }
  }

  let pinchResult = null;
  if (Webcam.videoEl && Webcam.videoEl.readyState >= 2) {
    pinchResult = HandTracker.detect(Webcam.videoEl, nowMs);
  }

  FogSystem.regrow(nowMs);
  if (pinchResult && pinchResult.pinching) {
    FogSystem.wipeAt(pinchResult.midpointScreen.x, pinchResult.midpointScreen.y);
  }
  FogSystem.render();

  requestAnimationFrame(mainLoop);
}

async function init() {
  VolumeMeter.init();
  FogSystem.init();
  DebugToggle.init();
  CaptureSystem.init();

  await Promise.all([Webcam.init(), Mic.init(), HandTracker.init()]);

  window.addEventListener("resize", handleResize);
  requestAnimationFrame(mainLoop);
}

init();
