// sidepanel.js

console.log('[FHS] Pose available:', typeof Pose);

// ─── Constants ────────────────────────────────────────────────────────────────

const REPORT_INTERVAL_MS = 30 * 1000;

// Pose landmark indices
const NOSE           = 0;
const LEFT_EYE_LM    = 2;
const RIGHT_EYE_LM   = 5;
const LEFT_EAR_LM    = 7;
const RIGHT_EAR_LM   = 8;
const LEFT_SHOULDER  = 11;
const RIGHT_SHOULDER = 12;

// ─── Cumulative EMA state ─────────────────────────────────────────────────────
const EMA_ALPHA         = 0.05;
let cumulativePosture   = 100;
let cumulativeEyeStrain = 100;
let cumulativeAttention = 100;
let focusHistory        = [];

// ─── State ────────────────────────────────────────────────────────────────────

let paused           = false;
let cameraActive     = false;
let lastPostureScore = 100;
let lastEyeScore     = 100;
let sessionStartTime = Date.now();
let lastBreakTime    = Date.now();
let poseInstance     = null;

// ─── Gaze / screen-attention state ───────────────────────────────────────────

let gazeHistory     = [];
const GAZE_WINDOW_MS = 10000;

// ─── Blink detection state ────────────────────────────────────────────────────

let blinkCount           = 0;
let blinkWindowStart     = Date.now();
let eyeState             = 'open';
let brightnessSamples    = [];
let brightnessCalibrated = false;
let BLINK_THRESHOLD      = null;

// ─── DOM helpers ──────────────────────────────────────────────────────────────

function setEl(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
  else console.warn('[FHS] Element not found:', id);
}

function setElColor(id, color) {
  const el = document.getElementById(id);
  if (el) el.style.color = color;
}

function setBar(id, value) {
  const el = document.getElementById(id);
  if (el) el.style.width = value + '%';
  else console.warn('[FHS] Bar not found:', id);
}

function setBarColor(id, color) {
  const el = document.getElementById(id);
  if (el) el.style.background = color;
}

// ─── Score color ──────────────────────────────────────────────────────────────

function scoreColor(s) {
  if (s >= 80) return '#22c55e';
  if (s >= 50) return '#eab308';
  return '#ef4444';
}

// ─── Sticky header ────────────────────────────────────────────────────────────

const stickyHeader = document.getElementById('sticky-header');
const stickyDot    = document.getElementById('sticky-dot');
const stickyLabel  = document.getElementById('sticky-label');

function setHeaderActive() {
  stickyHeader.className  = 'sticky-header';
  stickyDot.className     = 'sticky-dot active';
  stickyLabel.textContent = '📷 Camera Active — Tracking your focus';
}
function setHeaderPaused() {
  stickyHeader.className  = 'sticky-header paused';
  stickyDot.className     = 'sticky-dot paused';
  stickyLabel.textContent = '⏸ Tracking Paused';
}
function setHeaderError() {
  stickyHeader.className  = 'sticky-header error';
  stickyDot.className     = 'sticky-dot error';
  stickyLabel.textContent = '⚠️ Camera Unavailable';
}

// ─── Pixel-based blink detection ─────────────────────────────────────────────

function sampleEyeBrightness(poseLandmarks, videoEl) {
  const sampleCanvas = document.getElementById('sample-canvas');
  if (!sampleCanvas || !videoEl || videoEl.videoWidth === 0) return null;

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;

  const leftEye  = poseLandmarks[LEFT_EYE_LM];
  const rightEye = poseLandmarks[RIGHT_EYE_LM];

  if (!leftEye || !rightEye) return null;
  if (leftEye.visibility < 0.5 && rightEye.visibility < 0.5) return null;

  // Use whichever eye has better visibility
  const eye = leftEye.visibility >= rightEye.visibility ? leftEye : rightEye;

  const eyeX = eye.x * vw;
  const eyeY = eye.y * vh;

  // Sample a region ~4% of frame width around the eye center
  const regionSize = Math.floor(vw * 0.04);
  const x = Math.max(0, Math.floor(eyeX - regionSize / 2));
  const y = Math.max(0, Math.floor(eyeY - regionSize / 2));
  const w = Math.min(regionSize, vw - x);
  const h = Math.min(regionSize, vh - y);

  if (w <= 0 || h <= 0) return null;

  sampleCanvas.width  = w;
  sampleCanvas.height = h;
  const ctx = sampleCanvas.getContext('2d');
  ctx.drawImage(videoEl, x, y, w, h, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const pixels    = imageData.data;
  let totalBrightness = 0;
  const pixelCount = pixels.length / 4;

  for (let i = 0; i < pixels.length; i += 4) {
    totalBrightness += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
  }

  return totalBrightness / pixelCount;
}

function processBlink(brightness) {
  if (brightness === null) return;

  console.log('[FHS Blink] brightness:', brightness.toFixed(2),
              '| threshold:', BLINK_THRESHOLD?.toFixed(2),
              '| eyeState:', eyeState);

  // Auto-calibrate on first 30 samples (open-eye brightness baseline)
  if (!brightnessCalibrated) {
    brightnessSamples.push(brightness);
    setEl('blink-rate-value', 'Cal...');
    if (brightnessSamples.length >= 30) {
      const avg = brightnessSamples.reduce((a, b) => a + b, 0) / brightnessSamples.length;
      // Eyes-closed brightness drops ~15-25%; threshold at 82% of open-eye avg
      BLINK_THRESHOLD      = avg * 0.82;
      brightnessCalibrated = true;
      console.log('[FHS Blink] Calibrated! open avg:', avg.toFixed(2),
                  '| blink threshold:', BLINK_THRESHOLD.toFixed(2));
    }
    return;
  }

  // Blink state machine
  if (eyeState === 'open' && brightness < BLINK_THRESHOLD) {
    eyeState = 'closed';
    console.log('[FHS Blink] Eye CLOSED, brightness:', brightness.toFixed(2));
  } else if (eyeState === 'closed' && brightness > BLINK_THRESHOLD) {
    eyeState = 'open';
    blinkCount++;
    console.log('[FHS Blink] BLINK DETECTED! Total:', blinkCount);
  }

  const now       = Date.now();
  const windowSec = Math.max(1, (now - blinkWindowStart) / 1000);

  if (windowSec >= 60) {
    blinkCount       = 0;
    blinkWindowStart = Date.now();
  }

  const bpm = parseFloat(((blinkCount / windowSec) * 60).toFixed(1));
  console.log('[FHS Blink] blinks/min:', bpm, '| window:', windowSec.toFixed(1) + 's');

  let score = 100;
  if      (bpm < 5)  score -= 60;
  else if (bpm < 10) score -= 40;
  else if (bpm < 15) score -= 20;
  score = Math.max(0, Math.min(100, score));

  lastEyeScore = score;

  const blinkCol = bpm >= 15 ? '#22c55e' : bpm >= 10 ? '#eab308' : '#ef4444';
  setEl('blink-rate-value', windowSec < 5 ? '...' : String(bpm));
  setElColor('blink-rate-value', blinkCol);
  setBar('eye-strain-bar', score);
  setBarColor('eye-strain-bar', scoreColor(score));

  chrome.runtime.sendMessage({ type: 'UPDATE_EYE_STRAIN', score }).catch(() => {});
  cumulativeEyeStrain = EMA_ALPHA * score + (1 - EMA_ALPHA) * cumulativeEyeStrain;
  updateOverallScore();
}

// ─── Gaze / screen-attention ─────────────────────────────────────────────────

function processGaze(landmarks) {
  const nose     = landmarks[NOSE];
  const leftEar  = landmarks[LEFT_EAR_LM];
  const rightEar = landmarks[RIGHT_EAR_LM];
  const leftEye  = landmarks[LEFT_EYE_LM];
  const rightEye = landmarks[RIGHT_EYE_LM];

  if (!nose || !leftEar || !rightEar) return;
  if (nose.visibility < 0.5) return;

  // Face symmetry: when looking straight at camera, nose x ≈ midpoint between ears
  const earMidX   = (leftEar.x + rightEar.x) / 2;
  const noseOffset = Math.abs(nose.x - earMidX);

  // Ear visibility ratio: both ears visible = facing screen
  const leftVis    = leftEar.visibility  || 0;
  const rightVis   = rightEar.visibility || 0;
  const earSymmetry = 1 - Math.abs(leftVis - rightVis);

  // Head tilt: nose should be roughly between eye level and ear level
  const eyeMidY  = (leftEye.y + rightEye.y) / 2;
  const earMidY  = (leftEar.y + rightEar.y) / 2;
  const headTilt = Math.abs(nose.y - ((eyeMidY + earMidY) / 2));

  const facingScore = Math.max(0, Math.min(1,
    (1 - noseOffset * 4) * 0.5 +
    earSymmetry * 0.4 +
    (1 - headTilt * 6) * 0.1
  ));

  const isLooking = facingScore > 0.55;

  console.log('[FHS Gaze] noseOffset:', noseOffset.toFixed(3),
              '| earSymmetry:', earSymmetry.toFixed(3),
              '| facingScore:', facingScore.toFixed(3),
              '| isLooking:', isLooking);

  const now = Date.now();
  gazeHistory.push({ timestamp: now, looking: isLooking });
  gazeHistory = gazeHistory.filter(g => now - g.timestamp < GAZE_WINDOW_MS);

  const lookingCount = gazeHistory.filter(g => g.looking).length;
  const gazePercent  = gazeHistory.length > 0
    ? Math.round((lookingCount / gazeHistory.length) * 100)
    : 100;

  console.log('[FHS Gaze] lookingPercent (10s window):', gazePercent + '%');

  const col = gazePercent >= 70 ? '#22c55e' : gazePercent >= 40 ? '#eab308' : '#ef4444';
  setEl('screen-attention-value', gazePercent);
  setElColor('screen-attention-value', col);

  chrome.runtime.sendMessage({ type: 'UPDATE_ATTENTION', score: gazePercent }).catch(() => {});
  cumulativeAttention = EMA_ALPHA * gazePercent + (1 - EMA_ALPHA) * cumulativeAttention;
  updateOverallScore();
}

// ─── updatePostureScore ───────────────────────────────────────────────────────

function updatePostureScore(landmarks) {
  if (!landmarks || landmarks.length < 25) return;

  const nose          = landmarks[NOSE];
  const lEar          = landmarks[LEFT_EAR_LM];
  const rEar          = landmarks[RIGHT_EAR_LM];
  const leftShoulder  = landmarks[LEFT_SHOULDER];
  const rightShoulder = landmarks[RIGHT_SHOULDER];

  if ([nose, lEar, rEar, leftShoulder, rightShoulder].some(lm => !lm || lm.visibility < 0.3)) return;

  let score = 100;
  let postureState = 'Good ✓';

  const shoulderMidX = (leftShoulder.x + rightShoulder.x) / 2;
  const earAvgY      = (lEar.y + rEar.y) / 2;

  if (Math.abs(leftShoulder.y - rightShoulder.y) > 0.05) { score -= 20; postureState = 'Uneven shoulders ⚠'; }
  if (Math.abs(nose.x - shoulderMidX) > 0.08)           { score -= 30; postureState = 'Head forward ⚠'; }
  if (nose.y > earAvgY + 0.1)                            { score -= 25; postureState = 'Head drooping ⚠'; }
  if (score < 50) postureState = 'Poor posture ✗';

  const clamped = Math.max(0, Math.min(100, score));
  lastPostureScore = clamped;

  const col      = scoreColor(clamped);
  const stateCol = clamped >= 80 ? '#22c55e' : clamped >= 50 ? '#eab308' : '#ef4444';

  setEl('posture-score-value', String(Math.round(clamped)));
  setElColor('posture-score-value', col);
  setEl('posture-state-label', postureState);
  setElColor('posture-state-label', stateCol);
  setBar('posture-bar', clamped);
  setBarColor('posture-bar', col);

  chrome.runtime.sendMessage({ type: 'UPDATE_POSTURE', score: clamped }).catch(() => {});
  cumulativePosture = EMA_ALPHA * clamped + (1 - EMA_ALPHA) * cumulativePosture;
  updateOverallScore();
}

// ─── Overall Focus Score (local EMA) ─────────────────────────────────────────

function updateOverallScore() {
  const overall = Math.round((cumulativePosture + cumulativeEyeStrain + cumulativeAttention) / 3);
  setEl('overall-score-value', String(overall));
  setElColor('overall-score-value', scoreColor(overall));

  focusHistory.push(overall);
  if (focusHistory.length > 20) focusHistory.shift();

  if (focusHistory.length >= 10) {
    const prev    = focusHistory[focusHistory.length - 10];
    const diff    = overall - prev;
    const trendEl = document.getElementById('focus-trend');
    if (trendEl) {
      if (diff > 2)       { trendEl.textContent = '↑'; trendEl.style.color = '#22c55e'; }
      else if (diff < -2) { trendEl.textContent = '↓'; trendEl.style.color = '#ef4444'; }
      else                { trendEl.textContent = '→'; trendEl.style.color = '#64748b'; }
    }
  }
}

// ─── Weekly average display ───────────────────────────────────────────────────

function updateWeeklyAverageDisplay() {
  chrome.storage.local.get('weekAverages', data => {
    const avg = data.weekAverages;
    if (!avg) return;
    setEl('posture-weekly-avg',    avg.posture   !== null ? String(avg.posture)   : '--');
    setEl('eye-strain-weekly-avg', avg.eyeStrain !== null ? String(avg.eyeStrain) : '--');
    setBarColor('posture-bar',    scoreColor(avg.posture   ?? 0));
    setBarColor('eye-strain-bar', scoreColor(avg.eyeStrain ?? 0));
  });
}

// ─── drawPoseSkeleton ─────────────────────────────────────────────────────────

function drawPoseSkeleton(landmarks) {
  const canvas = document.getElementById('overlay-canvas');
  const video  = document.getElementById('webcam');
  if (!canvas || !video) return;

  canvas.width  = video.clientWidth;
  canvas.height = video.clientHeight;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const w  = canvas.width;
  const h  = canvas.height;
  const pt = lm => ({ x: lm.x * w, y: lm.y * h });

  const connections = [
    [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
    [11, 23], [12, 24], [23, 24],
  ];

  ctx.strokeStyle = '#22c55e';
  ctx.lineWidth   = 2;
  connections.forEach(([a, b]) => {
    const pA = landmarks[a], pB = landmarks[b];
    if (pA?.visibility > 0.5 && pB?.visibility > 0.5) {
      ctx.beginPath();
      ctx.moveTo(pt(pA).x, pt(pA).y);
      ctx.lineTo(pt(pB).x, pt(pB).y);
      ctx.stroke();
    }
  });

  [0, 2, 5, 7, 8, 11, 12, 23, 24].forEach(i => {
    const lm = landmarks[i];
    if (lm?.visibility > 0.5) {
      ctx.beginPath();
      ctx.arc(pt(lm).x, pt(lm).y, i === 0 ? 5 : 4, 0, 2 * Math.PI);
      ctx.fillStyle = (i === 0) ? '#facc15' : (i === 2 || i === 5) ? '#60a5fa' : '#22c55e';
      ctx.fill();
    }
  });

  const ls = landmarks[LEFT_SHOULDER], rs = landmarks[RIGHT_SHOULDER];
  if (ls?.visibility > 0.5 && rs?.visibility > 0.5) {
    const midX = ((ls.x + rs.x) / 2) * w;
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(midX, 0); ctx.lineTo(midX, h); ctx.stroke();
    ctx.setLineDash([]);
  }
}

// ─── initMediaPipe ────────────────────────────────────────────────────────────

async function initMediaPipe(video) {
  console.log('[FHS] Initializing Pose...');
  poseInstance = new Pose({ locateFile: f => chrome.runtime.getURL(`lib/pose/${f}`) });
  poseInstance.setOptions({
    modelComplexity: 1, smoothLandmarks: true, enableSegmentation: false,
    minDetectionConfidence: 0.5, minTrackingConfidence: 0.5
  });

  poseInstance.onResults(results => {
    if (!results.poseLandmarks || paused) return;
    drawPoseSkeleton(results.poseLandmarks);
    updatePostureScore(results.poseLandmarks);
    processGaze(results.poseLandmarks);
    const brightness = sampleEyeBrightness(results.poseLandmarks, video);
    processBlink(brightness);
  });

  await poseInstance.initialize();
  console.log('[FHS] Pose initialized ✓');

  // Frame loop at 5 fps
  let frameCount = 0;
  setInterval(async () => {
    if (video.readyState >= 2 && !video.paused && !paused) {
      frameCount++;
      if (frameCount % 30 === 0) {
        console.log('[FHS Frame] Frame', frameCount, '| videoWidth:', video.videoWidth);
      }
      try {
        await poseInstance.send({ image: video });
      } catch (err) {
        console.warn('[FHS] Frame error:', err.message);
      }
    }
  }, 200);
}

// ─── Camera state ─────────────────────────────────────────────────────────────

function setCameraFrozen()  { chrome.storage.local.set({ cameraActive: false }).catch(() => {}); }
function setCameraRunning() { chrome.storage.local.set({ cameraActive: true  }).catch(() => {}); }

// ─── Button mode ──────────────────────────────────────────────────────────────

let cameraButtonMode = 'start';

function openPermissionTab() {
  chrome.runtime.sendMessage({ type: 'OPEN_CAMERA_PERMISSION_PAGE' }, res => {
    if (chrome.runtime.lastError) console.error('[FHS] Tab open error:', chrome.runtime.lastError.message);
    else console.log('[FHS] Tab open success:', res);
  });
}

document.addEventListener('click', e => {
  if (e.target.id !== 'btn-start-camera') return;
  if (cameraButtonMode === 'grant') openPermissionTab();
  else startCameraAndMediaPipe();
});

// ─── Camera error UI ──────────────────────────────────────────────────────────

function showCameraError(err) {
  const isDenied = err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError';
  const btn   = document.getElementById('btn-start-camera');
  const errEl = document.getElementById('cam-prompt-error');

  if (isDenied) {
    cameraButtonMode  = 'grant';
    btn.textContent   = 'Grant Camera Access';
    btn.disabled      = false;
    errEl.textContent = 'Camera access required.';
    openPermissionTab();
  } else {
    cameraButtonMode  = 'retry';
    btn.textContent   = 'Try Again';
    btn.disabled      = false;
    errEl.textContent = `Camera error: ${err.message}`;
  }

  errEl.classList.remove('hidden');
  setHeaderError();
  setCameraFrozen();
}

// ─── Camera start ─────────────────────────────────────────────────────────────

const camPrompt     = document.getElementById('cam-prompt');
const cameraSection = document.getElementById('camera-section');
const videoEl       = document.getElementById('webcam');
const btnPause      = document.getElementById('btn-pause');

async function startCameraAndMediaPipe() {
  const btn   = document.getElementById('btn-start-camera');
  const errEl = document.getElementById('cam-prompt-error');
  btn.disabled    = true;
  btn.textContent = 'Starting…';
  errEl.classList.add('hidden');

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: 'user' }, audio: false
    });
  } catch (err) {
    showCameraError(err);
    return;
  }

  await chrome.storage.local.set({ cameraPermissionGranted: true });

  camPrompt.classList.add('hidden');
  cameraSection.classList.remove('hidden');
  videoEl.srcObject = stream;

  await new Promise((resolve, reject) => {
    videoEl.onloadedmetadata = () => videoEl.play().then(resolve).catch(reject);
    videoEl.onerror = reject;
  });

  console.log('[FHS Cam] Video:', videoEl.videoWidth, 'x', videoEl.videoHeight,
              '| readyState:', videoEl.readyState);

  cameraActive = true;
  setHeaderActive();
  setCameraRunning();

  try {
    await initMediaPipe(videoEl);
  } catch (err) {
    console.error('[FHS] MediaPipe load error:', err);
  }

  chrome.runtime.sendMessage({ type: 'MEDIAPIPE_READY' }).catch(() => {});
}

// ─── Pause / resume ───────────────────────────────────────────────────────────

btnPause.addEventListener('click', () => {
  paused = !paused;
  btnPause.textContent = paused ? '▶ Resume Tracking' : '⏸ Pause Tracking';
  btnPause.classList.toggle('paused', paused);

  if (paused) {
    setHeaderPaused();
    setCameraFrozen();
    const canvas = document.getElementById('overlay-canvas');
    if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  } else {
    setHeaderActive();
    setCameraRunning();
  }
});

// ─── Help bubble toggle ───────────────────────────────────────────────────────

document.getElementById('help-bubble').addEventListener('click', () => {
  document.getElementById('camera-help-overlay').classList.remove('hidden');
});

document.getElementById('help-overlay-close').addEventListener('click', () => {
  document.getElementById('camera-help-overlay').classList.add('hidden');
});

// ─── How This Works toggle ────────────────────────────────────────────────────

document.getElementById('hiw-toggle').addEventListener('click', () => {
  const btn  = document.getElementById('hiw-toggle');
  const body = document.getElementById('hiw-body');
  const open = body.classList.toggle('hidden') === false;
  btn.setAttribute('aria-expanded', String(open));
  btn.querySelector('span').textContent = open ? '▼ How This Works' : '▶ How This Works';
});

// ─── Fallback reporting interval ─────────────────────────────────────────────

setInterval(() => {
  if (paused || !cameraActive) return;
  chrome.runtime.sendMessage({ type: 'UPDATE_POSTURE',    score: lastPostureScore }).catch(() => {});
  chrome.runtime.sendMessage({ type: 'UPDATE_EYE_STRAIN', score: lastEyeScore    }).catch(() => {});
}, REPORT_INTERVAL_MS);

// ─── Storage change listener ──────────────────────────────────────────────────

window.addEventListener('focus', () => { lastBreakTime = Date.now(); });

chrome.storage.onChanged.addListener(changes => {
  if (changes.lastBreak)    lastBreakTime = changes.lastBreak.newValue;
  if (changes.weekAverages) updateWeeklyAverageDisplay();
  if (changes.cameraPermissionGranted?.newValue === true && !cameraActive) {
    startCameraAndMediaPipe();
  }
});

// ─── Lifecycle ────────────────────────────────────────────────────────────────

chrome.runtime.sendMessage({ type: 'SIDEPANEL_OPENED' }).catch(() => {});

window.addEventListener('beforeunload', () => {
  chrome.runtime.sendMessage({ type: 'SIDEPANEL_CLOSED' }).catch(() => {});
  chrome.storage.local.set({ sidePanelOpen: false });
});

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  const data = await chrome.storage.local.get(['sessionStart', 'cameraPermissionGranted']);
  sessionStartTime = data.sessionStart ?? Date.now();
  await chrome.storage.local.set({ sidePanelOpen: true });

  updateWeeklyAverageDisplay();
  setInterval(updateWeeklyAverageDisplay, 60_000);

  if (data.cameraPermissionGranted) {
    const btn = document.getElementById('btn-start-camera');
    btn.textContent = 'Starting…';
    btn.disabled    = true;
    setTimeout(async () => {
      try {
        await startCameraAndMediaPipe();
      } catch {
        btn.disabled    = false;
        btn.textContent = 'Enable Camera';
      }
    }, 300);
  }
}

document.addEventListener('DOMContentLoaded', init);
