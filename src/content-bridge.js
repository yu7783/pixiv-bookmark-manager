(() => {
  const CHANNEL = 'pixiv-bm-ext';
  const SETTINGS_KEY = 'settings';

  const DEFAULT_SETTINGS = {
    autoPrivateIllust: false,
    autoPrivateNovel: false,
    autoDefaultTags: [],
    requestDelayMs: 600,
    batchSize: 20,
  };

  function postToMain(type, payload) {
    window.postMessage({ source: CHANNEL, direction: 'to-main', type, payload }, window.location.origin);
  }

  async function syncSettingsToMain() {
    try {
      const data = await chrome.storage.sync.get(SETTINGS_KEY);
      const settings = { ...DEFAULT_SETTINGS, ...(data?.[SETTINGS_KEY] || {}) };
      postToMain('SETTINGS_UPDATE', settings);
    } catch {
      postToMain('SETTINGS_UPDATE', DEFAULT_SETTINGS);
    }
  }

  function showToast(text) {
    const parent = document.body || document.documentElement;
    if (!parent) return;

    const existing = document.getElementById('pixiv-bm-ext-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'pixiv-bm-ext-toast';
    toast.textContent = text;
    Object.assign(toast.style, {
      position: 'fixed',
      right: '20px',
      bottom: '20px',
      zIndex: '2147483647',
      background: 'rgba(17, 24, 39, 0.92)',
      color: '#ffffff',
      padding: '10px 16px',
      borderRadius: '10px',
      borderLeft: '4px solid #0096FA',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.25)',
      fontSize: '13px',
      fontWeight: '600',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Kaku Gothic ProN", sans-serif',
      pointerEvents: 'none',
      opacity: '0',
      transform: 'translateY(8px)',
      transition: 'opacity 180ms ease, transform 180ms ease',
    });

    parent.appendChild(toast);
    requestAnimationFrame(() => {
      toast.style.opacity = '1';
      toast.style.transform = 'translateY(0)';
    });

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      setTimeout(() => toast.remove(), 220);
    }, 2500);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== CHANNEL || msg.direction !== 'to-bridge') return;

    if (msg.type === 'SETTINGS_REQUEST') {
      syncSettingsToMain();
    } else if (msg.type === 'CSRF_TOKEN_CAPTURED' && typeof msg.payload?.token === 'string') {
      chrome.runtime.sendMessage({
        type: 'CSRF_TOKEN_CAPTURED',
        token: msg.payload.token,
      }).catch(() => {});
    } else if (msg.type === 'AUTO_PRIVATE_APPLIED') {
      const kindLabel = msg.payload?.kind === 'novels' ? '小説' : '作品';
      const tags = Array.isArray(msg.payload?.addedTags) ? msg.payload.addedTags : [];
      const suffix = tags.length > 0 ? ` (タグ: ${tags.join(', ')})` : '';
      showToast(`${kindLabel}を非公開でブックマークしました${suffix}`);
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' && changes[SETTINGS_KEY]) {
      const settings = { ...DEFAULT_SETTINGS, ...(changes[SETTINGS_KEY].newValue || {}) };
      postToMain('SETTINGS_UPDATE', settings);
    }
  });

  syncSettingsToMain();
})();
