// background.js — Service Worker

// ─── Cumulative score state ───────────────────────────────────────────────────
// Persisted in storage so it survives service worker restarts

let cumulativeScores = {
  posture:   { sum: 0, count: 0, lastValue: 100 },
  eyeStrain: { sum: 0, count: 0, lastValue: 100 },
  attention: { sum: 0, count: 0, lastValue: 100 }
};

chrome.storage.local.get(['cumulativeScores'], (data) => {
  if (data.cumulativeScores) {
    cumulativeScores = data.cumulativeScores;
    console.log('[FHS BG] Loaded cumulative scores:', cumulativeScores);
  }
});

// ─── Notification state ───────────────────────────────────────────────────────

const notifyCooldowns   = {};
const NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;
const consecutiveLow    = { posture: 0, eyeStrain: 0, attention: 0 };

// ─── Badge helpers ────────────────────────────────────────────────────────────

function badgeColor(score) {
  if (score >= 80) return '#22c55e';
  if (score >= 50) return '#eab308';
  return '#ef4444';
}

async function setBadgeInactive() {
  await chrome.action.setBadgeText({ text: '?' });
  await chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
}

async function setBadgeCalibrating() {
  await chrome.action.setBadgeText({ text: '…' });
  await chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
}

// ─── Notification helpers ─────────────────────────────────────────────────────

function canNotify(type) {
  const now = Date.now();
  if (!notifyCooldowns[type] || now - notifyCooldowns[type] > NOTIFY_COOLDOWN_MS) {
    notifyCooldowns[type] = now;
    return true;
  }
  return false;
}

function notify(id, message) {
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: 'icons/icon48.png',
    title: 'Focus Health Score',
    message
  });
}

function checkNotifications(postureAvg, eyeAvg, attentionAvg, focus) {
  if (postureAvg < 60) {
    consecutiveLow.posture++;
    if (consecutiveLow.posture >= 2 && canNotify('posture')) {
      notify('posture_alert', "Heads up! You've been hunching — sit up straight.");
    }
  } else { consecutiveLow.posture = 0; }

  if (eyeAvg < 60) {
    consecutiveLow.eyeStrain++;
    if (consecutiveLow.eyeStrain >= 2 && canNotify('eyeStrain')) {
      notify('eye_alert', 'Your blink rate is low — look away from the screen for 20 seconds.');
    }
  } else { consecutiveLow.eyeStrain = 0; }

  if (attentionAvg < 40) {
    consecutiveLow.attention++;
    if (consecutiveLow.attention >= 2 && canNotify('attention')) {
      notify('attention_alert', 'You seem distracted — try to focus on the screen.');
    }
  } else { consecutiveLow.attention = 0; }

  if (focus < 50 && canNotify('focus')) {
    notify('focus_alert', 'Your Focus Score is low. Consider taking a 5-minute break.');
  }
}

// ─── Weekly average helpers ───────────────────────────────────────────────────

function calcWeekAverages(history) {
  if (!history || history.length === 0) return { posture: null, eyeStrain: null, focus: null };
  const avg = arr => Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
  return {
    posture:   avg(history.map(e => e.posture)),
    eyeStrain: avg(history.map(e => e.eyeStrain)),
    focus:     avg(history.map(e => e.focus))
  };
}

// ─── Cumulative rolling average ───────────────────────────────────────────────

function updateCumulative(key, newValue) {
  const state = cumulativeScores[key];
  state.lastValue = newValue;
  state.count    += 1;

  // Exponential moving average: 15% new value, 85% existing history
  if (state.count === 1) {
    state.sum = newValue;
  } else {
    state.sum = state.sum * 0.85 + newValue * 0.15;
  }

  console.log('[FHS BG] Updated', key, '| new:', newValue,
              '| cumulative avg:', state.sum.toFixed(1),
              '| samples:', state.count);
}

function recalculate() {
  const postureAvg   = cumulativeScores.posture.sum;
  const eyeAvg       = cumulativeScores.eyeStrain.sum;
  const attentionAvg = cumulativeScores.attention.sum;

  const focus = Math.round(
    postureAvg   * 0.34 +
    eyeAvg       * 0.33 +
    attentionAvg * 0.33
  );

  console.log('[FHS BG] Cumulative focus score:', focus,
              '| posture:', postureAvg.toFixed(1),
              '| eye:', eyeAvg.toFixed(1),
              '| attention:', attentionAvg.toFixed(1));

  // Persist scores and badge
  chrome.storage.local.set({
    postureScore:     Math.round(postureAvg),
    eyeStrainScore:   Math.round(eyeAvg),
    attentionScore:   Math.round(attentionAvg),
    focusScore:       focus,
    lastUpdated:      Date.now(),
    cumulativeScores
  });

  const color = badgeColor(focus);
  chrome.action.setBadgeText({ text: String(focus) });
  chrome.action.setBadgeBackgroundColor({ color });

  checkNotifications(postureAvg, eyeAvg, attentionAvg, focus);

  // Append to 7-day history for the weekly avg bars
  chrome.storage.local.get(['weekHistory'], (data) => {
    const history = data.weekHistory || [];
    history.push({
      timestamp: Date.now(),
      posture:   Math.round(postureAvg),
      eyeStrain: Math.round(eyeAvg),
      attention: Math.round(attentionAvg),
      focus
    });
    const cutoff  = Date.now() - (7 * 24 * 60 * 60 * 1000);
    const trimmed = history.filter(e => e.timestamp > cutoff);
    const weekAverages = calcWeekAverages(trimmed);
    chrome.storage.local.set({ weekHistory: trimmed, weekAverages });
  });
}

// ─── Message listener ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  console.log('[FHS BG] Message:', msg.type, msg.score ?? '');

  if (msg.type === 'UPDATE_POSTURE') {
    updateCumulative('posture', msg.score);
    recalculate();
    return false;
  }

  if (msg.type === 'UPDATE_EYE_STRAIN') {
    updateCumulative('eyeStrain', msg.score);
    recalculate();
    return false;
  }

  if (msg.type === 'UPDATE_ATTENTION') {
    updateCumulative('attention', msg.score);
    recalculate();
    return false;
  }

  if (msg.type === 'SIDEPANEL_OPENED') {
    chrome.storage.local.set({ sidePanelOpen: true });
    setBadgeCalibrating();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'SIDEPANEL_CLOSED') {
    chrome.storage.local.set({ sidePanelOpen: false });
    setBadgeInactive();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'MEDIAPIPE_READY') {
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'OPEN_CAMERA_PERMISSION_PAGE') {
    const url = chrome.runtime.getURL('camera-permission/camera-permission.html');
    console.log('[FHS BG] Opening camera permission tab:', url);
    chrome.tabs.create({ url }, (tab) => {
      if (chrome.runtime.lastError) {
        console.error('[FHS BG] Tab create failed:', chrome.runtime.lastError.message);
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        console.log('[FHS BG] Tab opened, id:', tab.id);
        sendResponse({ ok: true, tabId: tab.id });
      }
    });
    return true; // async callback needs open channel
  }

  if (msg.type === 'LOG_BREAK') {
    chrome.storage.local.set({ lastBreak: Date.now() })
      .then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'RESET_SESSION') {
    cumulativeScores = {
      posture:   { sum: 100, count: 1, lastValue: 100 },
      eyeStrain: { sum: 100, count: 1, lastValue: 100 },
      attention: { sum: 100, count: 1, lastValue: 100 }
    };
    chrome.storage.local.set({
      postureScore: 100, eyeStrainScore: 100, attentionScore: 100,
      focusScore: 100, sessionStart: Date.now(), cumulativeScores
    }).then(() => {
      chrome.action.setBadgeText({ text: '100' });
      chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
      sendResponse({ ok: true });
    });
    return true;
  }
});

// ─── Install / startup ────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async (details) => {
  const existing = await chrome.storage.local.get('sessionStart');
  if (!existing.sessionStart) {
    await chrome.storage.local.set({
      postureScore: 100, eyeStrainScore: 100, attentionScore: 100,
      focusScore: 100, sessionStart: Date.now(),
      sidePanelOpen: false, hasOnboarded: false,
      cumulativeScores
    });
  }

  await setBadgeInactive();

  if (details.reason === 'install') {
    try {
      const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
      if (windows.length > 0) {
        await chrome.sidePanel.open({ windowId: windows[0].id });
      }
    } catch (err) {
      console.log('Auto-open side panel skipped:', err.message);
    }
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.local.set({ sidePanelOpen: false });
  await setBadgeInactive();
});
