export const DEFAULT_SETTINGS = Object.freeze({
  autoPrivateIllust: false,
  autoPrivateNovel: false,
  autoDefaultTags: [],
  requestDelayMs: 600,
  batchSize: 20,
});

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'settings',
  TAG_RULES: 'tagRules',
  CSRF_TOKEN: 'csrfToken',
  USER_ID: 'userId',
});

/**
 * Normalize tag list from either string or array.
 * @param {string|string[]} input
 * @returns {string[]}
 */
export function normalizeStringArray(input) {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\n,、]+/)
      : [];
  const seen = new Set();
  const result = [];
  for (const item of raw) {
    const trimmed = String(item ?? '').trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Clamp numeric setting within bounds.
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Merge partial settings with defaults and enforce safe bounds.
 * @param {Partial<typeof DEFAULT_SETTINGS>} raw
 */
export function normalizeSettings(raw = {}) {
  return {
    autoPrivateIllust: Boolean(raw.autoPrivateIllust),
    autoPrivateNovel: Boolean(raw.autoPrivateNovel),
    autoDefaultTags: normalizeStringArray(raw.autoDefaultTags ?? []),
    requestDelayMs: clampInt(raw.requestDelayMs, DEFAULT_SETTINGS.requestDelayMs, 300, 10000),
    batchSize: clampInt(raw.batchSize, DEFAULT_SETTINGS.batchSize, 1, 50),
  };
}

/**
 * Validate and normalize a single auto-tag rule.
 * @param {Record<string, any>} raw
 * @param {number} index
 */
export function normalizeRule(raw = {}, index = 0) {
  const matchMode = raw.matchMode === 'all' ? 'all' : 'any';
  const matchType = ['contains', 'exact', 'regex'].includes(raw.matchType)
    ? raw.matchType
    : 'contains';
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `rule_${Date.now()}_${index}`;
  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `ルール ${index + 1}`,
    enabled: raw.enabled !== false,
    matchMode,
    matchType,
    caseSensitive: Boolean(raw.caseSensitive),
    sourceTags: normalizeStringArray(raw.sourceTags ?? []),
    targetBookmarkTags: normalizeStringArray(raw.targetBookmarkTags ?? []),
    alsoPrivate: Boolean(raw.alsoPrivate),
  };
}

/**
 * Validate and normalize an array of auto-tag rules.
 * @param {unknown} input
 */
export function validateAndNormalizeRules(input) {
  if (!Array.isArray(input)) {
    throw new Error('ルールデータは配列形式である必要があります。');
  }
  return input.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`ルール #${idx + 1} の形式が不正です。`);
    }
    return normalizeRule(item, idx);
  });
}

export async function getSettings() {
  const data = await chrome.storage.sync.get(STORAGE_KEYS.SETTINGS);
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...(data?.[STORAGE_KEYS.SETTINGS] ?? {}) });
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const next = normalizeSettings({ ...current, ...partial });
  await chrome.storage.sync.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function getTagRules() {
  const data = await chrome.storage.sync.get(STORAGE_KEYS.TAG_RULES);
  const raw = data?.[STORAGE_KEYS.TAG_RULES];
  if (!Array.isArray(raw)) return [];
  return raw.map((r, i) => normalizeRule(r, i));
}

export async function saveTagRules(rules) {
  const normalized = validateAndNormalizeRules(rules);
  await chrome.storage.sync.set({ [STORAGE_KEYS.TAG_RULES]: normalized });
  return normalized;
}

export async function getSessionAuth() {
  if (!chrome.storage?.session) return { csrfToken: null, userId: null };
  const data = await chrome.storage.session.get([STORAGE_KEYS.CSRF_TOKEN, STORAGE_KEYS.USER_ID]);
  return {
    csrfToken: data?.[STORAGE_KEYS.CSRF_TOKEN] || null,
    userId: data?.[STORAGE_KEYS.USER_ID] || null,
  };
}

export async function setSessionAuth({ csrfToken, userId }) {
  if (!chrome.storage?.session) return;
  const payload = {};
  if (csrfToken) payload[STORAGE_KEYS.CSRF_TOKEN] = String(csrfToken);
  if (userId) payload[STORAGE_KEYS.USER_ID] = String(userId);
  if (Object.keys(payload).length > 0) {
    await chrome.storage.session.set(payload);
  }
}
