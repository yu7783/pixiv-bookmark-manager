import { extractUserIdFromPhpSessId } from './lib/pixiv-parser.js';
import { DEFAULT_SETTINGS, STORAGE_KEYS, normalizeSettings, setSessionAuth } from './lib/storage.js';

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.sync.get([STORAGE_KEYS.SETTINGS, STORAGE_KEYS.TAG_RULES]);
  const toSet = {};
  if (!existing[STORAGE_KEYS.SETTINGS]) {
    toSet[STORAGE_KEYS.SETTINGS] = { ...DEFAULT_SETTINGS };
  } else {
    toSet[STORAGE_KEYS.SETTINGS] = normalizeSettings(existing[STORAGE_KEYS.SETTINGS]);
  }
  if (!Array.isArray(existing[STORAGE_KEYS.TAG_RULES])) {
    toSet[STORAGE_KEYS.TAG_RULES] = [];
  }
  await chrome.storage.sync.set(toSet);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'CSRF_TOKEN_CAPTURED' && typeof message.token === 'string') {
    setSessionAuth({ csrfToken: message.token })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'GET_PHPSESSID_USER_ID') {
    chrome.cookies
      .get({ url: 'https://www.pixiv.net', name: 'PHPSESSID' })
      .then((cookie) => {
        const userId = extractUserIdFromPhpSessId(cookie?.value);
        if (userId) {
          setSessionAuth({ userId }).catch(() => {});
        }
        sendResponse({ userId });
      })
      .catch(() => sendResponse({ userId: null }));
    return true;
  }

  return false;
});
