// popup.js — ES module

// ─── Score helpers ────────────────────────────────────────────────────────────

function scoreColor(s) {
  if (s >= 80) return '#22c55e';
  if (s >= 50) return '#eab308';
  return '#ef4444';
}

function scoreClass(s) {
  if (s >= 80) return 'score-green';
  if (s >= 50) return 'score-yellow';
  return 'score-red';
}

function scoreLabel(s) {
  if (s >= 80) return 'In the zone';
  if (s >= 50) return 'Starting to slip';
  return 'Take a break';
}

function attentionColor(s) {
  if (s >= 70) return '#22c55e';
  if (s >= 40) return '#eab308';
  return '#ef4444';
}

function scoreExplanation(p, e, a, hasData) {
  if (!hasData) return '';
  const min = Math.min(p, e, a);
  if (min >= 80) return 'All signals look great — keep it up!';
  if (p === min) return 'Your posture is dragging your score down — try sitting up.';
  if (e === min) return "You haven't blinked much recently — look away from the screen.";
  return 'You seem distracted — try to focus on the screen.';
}

// ─── Ring progress ────────────────────────────────────────────────────────────

const CIRCUMFERENCE = 2 * Math.PI * 50;

function setRing(score) {
  const ring = document.getElementById('ring-progress');
  const offset = CIRCUMFERENCE - (score / 100) * CIRCUMFERENCE;
  ring.style.strokeDashoffset = offset;
  ring.style.stroke = scoreColor(score);
}

// ─── Sub-score update ─────────────────────────────────────────────────────────

function setSubScore(id, dotId, score, paused = false) {
  const el  = document.getElementById(id);
  const dot = document.getElementById(dotId);
  if (paused) {
    el.textContent       = '⏸';
    el.className         = 'sub-val sub-paused';
    dot.style.background = '#475569';
  } else {
    el.textContent       = score === null ? '--' : String(Math.round(score));
    el.className         = 'sub-val ' + (score !== null ? scoreClass(score) : '');
    dot.style.background = score !== null ? scoreColor(score) : '#475569';
  }
}

// ─── Session timer ────────────────────────────────────────────────────────────

let sessionInterval = null;

function startSessionTimer(sessionStart) {
  const el = document.getElementById('session-timer');
  if (sessionInterval) clearInterval(sessionInterval);

  function tick() {
    const elapsed = Math.floor((Date.now() - sessionStart) / 1000);
    const h = Math.floor(elapsed / 3600);
    const m = Math.floor((elapsed % 3600) / 60);
    const s = elapsed % 60;
    el.textContent = h > 0
      ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
      : `${m}:${String(s).padStart(2,'0')}`;
  }
  tick();
  sessionInterval = setInterval(tick, 1000);
}

// ─── Dashboard button state ───────────────────────────────────────────────────

function updateDashboardButton(sidePanelOpen) {
  const btn = document.getElementById('btn-dashboard');
  if (sidePanelOpen) {
    btn.textContent = 'Dashboard Active ✓';
    btn.classList.remove('btn-dash-pulse');
    btn.classList.add('btn-dash-active');
  } else {
    btn.textContent = 'Open Dashboard';
    btn.classList.add('btn-dash-pulse');
    btn.classList.remove('btn-dash-active');
  }
}

// ─── Sparkline (Chart.js) ─────────────────────────────────────────────────────

let sparkChart = null;

function initSparkline() {
  const ctx = document.getElementById('sparkline').getContext('2d');
  sparkChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [{
        data: [],
        borderColor: '#6366f1',
        backgroundColor: 'rgba(99,102,241,0.12)',
        borderWidth: 2,
        pointRadius: 0,
        fill: true,
        tension: 0.4
      }]
    },
    options: {
      responsive: false,
      animation: { duration: 300 },
      scales: {
        x: { display: false },
        y: { display: false, min: 0, max: 100 }
      },
      plugins: { legend: { display: false }, tooltip: { enabled: false } }
    }
  });
}

function updateSparkline(history) {
  if (!sparkChart) return;
  const last30 = history.slice(-60);
  sparkChart.data.labels = last30.map(() => '');
  sparkChart.data.datasets[0].data = last30.map(h => h.focusScore);
  const latest = last30.length ? last30[last30.length - 1].focusScore : 100;
  sparkChart.data.datasets[0].borderColor = scoreColor(latest);
  sparkChart.data.datasets[0].backgroundColor = scoreColor(latest) + '1a';
  sparkChart.update('none');
}

// ─── Render ───────────────────────────────────────────────────────────────────

function render(data) {
  const focus   = data.focusScore      ?? 100;
  const p       = data.postureScore    ?? 100;
  const e       = data.eyeStrainScore  ?? 100;
  const a       = data.attentionScore  ?? null;
  const hist    = data.scoreHistory    ?? [];
  const hasData = hist.length >= 1;
  // cameraActive is null/undefined when side panel was never opened yet
  const camOff  = data.cameraActive === false;

  const scoreEl = document.getElementById('focus-score-value');
  const labelEl = document.getElementById('focus-label');
  const explEl  = document.getElementById('score-explanation');

  scoreEl.textContent = Math.round(focus);
  scoreEl.className   = 'score-number ' + scoreClass(focus);
  labelEl.textContent = hasData ? scoreLabel(focus) : 'Calibrating…';
  labelEl.style.color = hasData ? scoreColor(focus) : '#94a3b8';
  setRing(focus);

  explEl.textContent = scoreExplanation(p, e, a ?? 100, hasData);
  explEl.style.color = '#94a3b8';

  setSubScore('val-posture', 'dot-posture', p, camOff);
  setSubScore('val-eye',     'dot-eye',     e, camOff);

  // Screen Focus card — uses 70/40 attention thresholds
  const sfEl  = document.getElementById('screen-focus-value');
  const sfDot = document.getElementById('dot-screen-focus');
  if (sfEl && sfDot) {
    if (camOff) {
      sfEl.textContent       = '⏸';
      sfEl.className         = 'sub-val sub-paused';
      sfEl.style.color       = '';
      sfDot.style.background = '#475569';
    } else {
      const col = a !== null ? attentionColor(a) : '#475569';
      sfEl.textContent       = a !== null ? String(Math.round(a)) : '--';
      sfEl.className         = 'sub-val';
      sfEl.style.color       = col;
      sfDot.style.background = col;
    }
  }

  if (data.sessionStart) startSessionTimer(data.sessionStart);

  // Update dashboard button state
  updateDashboardButton(!!data.sidePanelOpen);

  try { updateSparkline(hist); } catch (_) { /* Chart not ready */ }
}

// ─── Onboarding ───────────────────────────────────────────────────────────────

function showOnboarding() {
  document.getElementById('main-ui').classList.add('hidden');
  document.getElementById('onboarding').classList.remove('hidden');
}

function goToOnboardStep(step) {
  [1, 2, 3].forEach(n => {
    document.getElementById(`onboard-step-${n}`).classList.toggle('hidden', n !== step);
    document.getElementById(`dot-s${n}`).classList.toggle('active', n === step);
  });
}

async function openDashboardPanel() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch {
    chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }).catch(() => {});
  }
}

function initOnboarding() {
  document.getElementById('onboard-next-1').addEventListener('click', () => goToOnboardStep(2));

  document.getElementById('onboard-next-2').addEventListener('click', async () => {
    await openDashboardPanel();
    goToOnboardStep(3);
  });

  document.getElementById('onboard-finish').addEventListener('click', async () => {
    await chrome.storage.local.set({ hasOnboarded: true });
    document.getElementById('onboarding').classList.add('hidden');
    document.getElementById('main-ui').classList.remove('hidden');
  });
}

// ─── Break countdown ──────────────────────────────────────────────────────────

let breakTimer = null;
let breakEndAt = null;

function startBreak() {
  const BREAK_SECS = 5 * 60;
  breakEndAt = Date.now() + BREAK_SECS * 1000;

  document.getElementById('btn-break').disabled = true;
  document.getElementById('break-bar').classList.remove('hidden');
  chrome.runtime.sendMessage({ type: 'LOG_BREAK' }).catch(() => {});

  if (breakTimer) clearInterval(breakTimer);
  breakTimer = setInterval(() => {
    const remaining = Math.max(0, Math.ceil((breakEndAt - Date.now()) / 1000));
    const m = Math.floor(remaining / 60);
    const s = remaining % 60;
    document.getElementById('break-countdown').textContent = `${m}:${String(s).padStart(2,'0')}`;
    if (remaining === 0) endBreak();
  }, 500);
}

function endBreak() {
  if (breakTimer) { clearInterval(breakTimer); breakTimer = null; }
  document.getElementById('break-bar').classList.add('hidden');
  document.getElementById('btn-break').disabled = false;
}

// ─── Auth UI ──────────────────────────────────────────────────────────────────

function refreshAuthUI(user) {
  const signedOut = document.getElementById('auth-signed-out');
  const signedIn  = document.getElementById('auth-signed-in');
  if (!signedOut || !signedIn) return;

  if (user) {
    signedOut.style.display = 'none';
    signedIn.style.display  = 'block';
    const avatar = document.getElementById('auth-avatar');
    const name   = document.getElementById('auth-name');
    if (avatar && user.picture) avatar.src = user.picture;
    if (name) name.textContent = user.name || user.email;
  } else {
    signedOut.style.display = 'block';
    signedIn.style.display  = 'none';
  }
}

(async () => {
  const user = await window.FHS_AUTH.restoreSession();
  refreshAuthUI(user);

  document.getElementById('btn-google-signin')?.addEventListener('click', async () => {
    try {
      const u = await window.FHS_AUTH.signIn();
      refreshAuthUI(u);
    } catch (e) {
      console.error('[FHS Popup] Sign-in error:', e);
    }
  });

  document.getElementById('btn-signout')?.addEventListener('click', async () => {
    await window.FHS_AUTH.signOut();
    refreshAuthUI(null);
  });
})();

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  try { initSparkline(); } catch (e) { console.warn('Chart.js unavailable:', e); }

  const KEYS = [
    'postureScore', 'eyeStrainScore', 'attentionScore',
    'focusScore', 'sessionStart', 'scoreHistory', 'sidePanelOpen', 'hasOnboarded', 'cameraActive'
  ];

  const data = await chrome.storage.local.get(KEYS);

  // Show onboarding if first run
  if (!data.hasOnboarded) {
    showOnboarding();
    initOnboarding();
  }

  render(data);

  // Live updates while popup is open
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    chrome.storage.local.get(KEYS).then(render);
  });

  // Buttons
  document.getElementById('btn-break').addEventListener('click', startBreak);
  document.getElementById('btn-end-break').addEventListener('click', endBreak);

  document.getElementById('btn-dashboard').addEventListener('click', async () => {
    await openDashboardPanel();
    updateDashboardButton(true);
  });
}

document.addEventListener('DOMContentLoaded', init);
