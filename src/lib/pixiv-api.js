import { extractAuthFromHtml, extractUserIdFromPhpSessId, normalizeBookmarkWorks } from './pixiv-parser.js';
import { chunkArray } from './rules.js';
import { getSessionAuth, setSessionAuth } from './storage.js';

const PIXIV_BASE = 'https://www.pixiv.net';
const PAGE_LIMIT = 48;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('処理がキャンセルされました。', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('処理がキャンセルされました。', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithRetry(url, options = {}, { signal, maxRetries = 3 } = {}) {
  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      throw new DOMException('処理がキャンセルされました。', 'AbortError');
    }
    const res = await fetch(url, {
      credentials: 'include',
      ...options,
      signal,
    });
    if (res.status === 429 && attempt < maxRetries) {
      attempt += 1;
      const backoffMs = 1500 * (2 ** (attempt - 1));
      await sleep(backoffMs, signal);
      continue;
    }
    return res;
  }
}

async function getPhpSessIdUserId() {
  try {
    if (chrome.cookies?.get) {
      const cookie = await chrome.cookies.get({ url: PIXIV_BASE, name: 'PHPSESSID' });
      return extractUserIdFromPhpSessId(cookie?.value);
    }
    const resp = await chrome.runtime.sendMessage({ type: 'GET_PHPSESSID_USER_ID' });
    return resp?.userId || null;
  } catch {
    return null;
  }
}

/**
 * Resolve logged-in Pixiv userId and CSRF token.
 * @param {{ forceRefresh?: boolean }} options
 */
export async function getAuthContext({ forceRefresh = false } = {}) {
  const session = await getSessionAuth();
  let csrfToken = forceRefresh ? null : session.csrfToken;
  let userId = forceRefresh ? null : session.userId;

  if (!userId) {
    userId = await getPhpSessIdUserId();
  }

  if (!csrfToken || !userId) {
    const res = await fetch(`${PIXIV_BASE}/`, {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'text/html' },
    });
    if (!res.ok) {
      throw new Error(`Pixiv ページの取得に失敗しました (HTTP ${res.status})`);
    }
    const html = await res.text();
    const parsed = extractAuthFromHtml(html);
    csrfToken = csrfToken || parsed.csrfToken;
    userId = userId || parsed.userId;
  }

  if (!userId) {
    throw new Error('Pixiv にログインしていません。ブラウザで pixiv.net にログインしてから再試行してください。');
  }
  if (!csrfToken) {
    throw new Error('CSRF トークンを取得できませんでした。pixiv.net のページを一度開くか再ログインして再試行してください。');
  }

  await setSessionAuth({ csrfToken, userId });
  return { userId, csrfToken };
}

/**
 * Fetch all bookmarks for a scope (`illusts` or `novels`, `show` / `hide` / `all`).
 * Collects every page BEFORE any mutations to avoid pagination drift.
 */
export async function fetchAllBookmarks({
  userId,
  type = 'illusts',
  rest = 'show',
  bookmarkTag = '',
  delayMs = 600,
  onProgress,
  signal,
}) {
  const restModes = rest === 'all' ? ['show', 'hide'] : [rest];
  const allWorks = [];
  const seenBookmarkIds = new Set();

  for (const mode of restModes) {
    let offset = 0;
    let total = null;

    while (true) {
      if (signal?.aborted) {
        throw new DOMException('処理がキャンセルされました。', 'AbortError');
      }
      const url = new URL(`${PIXIV_BASE}/ajax/user/${encodeURIComponent(userId)}/${type}/bookmarks`);
      url.searchParams.set('tag', bookmarkTag);
      url.searchParams.set('offset', String(offset));
      url.searchParams.set('limit', String(PAGE_LIMIT));
      url.searchParams.set('rest', mode);
      url.searchParams.set('lang', 'ja');

      const res = await fetchWithRetry(
        url.toString(),
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
        },
        { signal }
      );

      if (!res.ok) {
        throw new Error(`ブックマーク一覧の取得に失敗しました (HTTP ${res.status})`);
      }

      const json = await res.json();
      if (json.error) {
        throw new Error(json.message || 'Pixiv API エラーが発生しました。');
      }

      const rawWorks = json.body?.works || [];
      total = Number(json.body?.total ?? rawWorks.length);
      const normalized = normalizeBookmarkWorks(rawWorks, type, mode === 'hide');

      for (const work of normalized) {
        const dedupeKey = work.bookmarkId || `${mode}:${work.id}`;
        if (!seenBookmarkIds.has(dedupeKey)) {
          seenBookmarkIds.add(dedupeKey);
          allWorks.push(work);
        }
      }

      onProgress?.({
        phase: 'fetch',
        rest: mode,
        fetchedInMode: Math.min(offset + rawWorks.length, total),
        totalInMode: total,
        totalFetched: allWorks.length,
      });

      offset += rawWorks.length;
      if (rawWorks.length === 0 || offset >= total) {
        break;
      }

      await sleep(delayMs, signal);
    }
  }

  return allWorks;
}

/**
 * Fetch user's bookmark tag list with counts.
 */
export async function fetchBookmarkTags({ userId, type = 'illusts' }) {
  const url = `${PIXIV_BASE}/ajax/user/${encodeURIComponent(userId)}/${type}/bookmark/tags?lang=ja`;
  const res = await fetchWithRetry(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  if (!res.ok) {
    throw new Error(`ブックマークタグ一覧の取得に失敗しました (HTTP ${res.status})`);
  }
  const json = await res.json();
  if (json.error) {
    throw new Error(json.message || 'タグ一覧の取得エラー');
  }
  const publicTags = Array.isArray(json.body?.public) ? json.body.public : [];
  const privateTags = Array.isArray(json.body?.private) ? json.body.private : [];
  const tagMap = new Map();
  for (const entry of [...publicTags, ...privateTags]) {
    const tag = String(entry?.tag ?? '');
    if (!tag || tag === '未分類') continue;
    tagMap.set(tag, (tagMap.get(tag) || 0) + Number(entry?.cnt || 0));
  }
  return [...tagMap.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'ja'));
}

async function postPixivBookmarkAction(path, body, csrfToken, signal) {
  const res = await fetchWithRetry(
    `${PIXIV_BASE}${path}`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify(body),
    },
    { signal }
  );

  let json = null;
  try {
    json = await res.json();
  } catch {
    // ignore non-json
  }

  if (!res.ok || json?.error) {
    const msg = json?.message || `HTTP ${res.status}`;
    const err = new Error(`Pixiv API エラー (${path}): ${msg}`);
    err.status = res.status;
    throw err;
  }
  return json?.body ?? {};
}

/**
 * Bulk change bookmark privacy (`private` or `public`).
 */
export async function bulkEditRestrict({
  type = 'illusts',
  bookmarkIds,
  restrict,
  csrfToken,
  batchSize = 20,
  delayMs = 600,
  onProgress,
  signal,
}) {
  const bookmarkRestrict = restrict === 'private' ? 'private' : 'public';
  const chunks = chunkArray(bookmarkIds, batchSize);
  let processed = 0;

  for (let i = 0; i < chunks.length; i++) {
    const ids = chunks[i];
    await postPixivBookmarkAction(
      `/ajax/${type}/bookmarks/edit_restrict`,
      { bookmarkIds: ids, bookmarkRestrict },
      csrfToken,
      signal
    );
    processed += ids.length;
    onProgress?.({
      batchIndex: i + 1,
      totalBatches: chunks.length,
      processed,
      total: bookmarkIds.length,
    });
    if (i < chunks.length - 1) {
      await sleep(delayMs, signal);
    }
  }

  return { processed };
}

/**
 * Bulk add bookmark tags to bookmarks.
 */
export async function bulkAddTags({
  type = 'illusts',
  bookmarkIds,
  tags,
  csrfToken,
  batchSize = 20,
  delayMs = 600,
  onProgress,
  signal,
}) {
  const chunks = chunkArray(bookmarkIds, batchSize);
  let processed = 0;

  for (let i = 0; i < chunks.length; i++) {
    const ids = chunks[i];
    await postPixivBookmarkAction(
      `/ajax/${type}/bookmarks/add_tags`,
      { bookmarkIds: ids, tags },
      csrfToken,
      signal
    );
    processed += ids.length;
    onProgress?.({
      batchIndex: i + 1,
      totalBatches: chunks.length,
      processed,
      total: bookmarkIds.length,
    });
    if (i < chunks.length - 1) {
      await sleep(delayMs, signal);
    }
  }

  return { processed };
}

/**
 * Bulk remove bookmark tags from bookmarks.
 */
export async function bulkRemoveTags({
  type = 'illusts',
  bookmarkIds,
  removeTags,
  csrfToken,
  batchSize = 20,
  delayMs = 600,
  onProgress,
  signal,
}) {
  const chunks = chunkArray(bookmarkIds, batchSize);
  let processed = 0;

  for (let i = 0; i < chunks.length; i++) {
    const ids = chunks[i];
    await postPixivBookmarkAction(
      `/ajax/${type}/bookmarks/remove_tags`,
      { bookmarkIds: ids, removeTags },
      csrfToken,
      signal
    );
    processed += ids.length;
    onProgress?.({
      batchIndex: i + 1,
      totalBatches: chunks.length,
      processed,
      total: bookmarkIds.length,
    });
    if (i < chunks.length - 1) {
      await sleep(delayMs, signal);
    }
  }

  return { processed };
}
