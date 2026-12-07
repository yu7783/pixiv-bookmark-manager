/**
 * Decode common HTML entities found inside attribute strings.
 * @param {string} str
 * @returns {string}
 */
function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Recursively search an object (and JSON-encoded string blobs like serverSerializedPreloadedState)
 * for Pixiv CSRF token and user ID.
 * @param {unknown} root
 * @returns {{ token: string | null, userId: string | null }}
 */
export function findAuthInObject(root) {
  let token = null;
  let userId = null;
  const visited = new Set();

  function walk(node, depth = 0) {
    if (!node || depth > 12) return;
    if (typeof node === 'string') {
      if (node.startsWith('{') && node.length > 20 && (node.includes('"token"') || node.includes('"userData"'))) {
        try {
          walk(JSON.parse(node), depth + 1);
        } catch {
          // ignore non-JSON strings
        }
      }
      return;
    }
    if (typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1);
        if (token && userId) return;
      }
      return;
    }

    if (!token) {
      if (typeof node.token === 'string' && /^[a-f0-9]{16,128}$/i.test(node.token)) {
        token = node.token;
      } else if (typeof node.csrfToken === 'string' && /^[a-f0-9]{16,128}$/i.test(node.csrfToken)) {
        token = node.csrfToken;
      }
    }

    if (!userId) {
      if (node.userData && typeof node.userData === 'object' && node.userData.id) {
        userId = String(node.userData.id);
      } else if (typeof node.userId === 'string' && /^\d+$/.test(node.userId)) {
        userId = node.userId;
      }
    }

    for (const key of Object.keys(node)) {
      walk(node[key], depth + 1);
      if (token && userId) return;
    }
  }

  walk(root, 0);
  return { token, userId };
}

/**
 * Extract CSRF token and User ID from Pixiv HTML markup.
 * Supports modern Next.js `__NEXT_DATA__` as well as legacy `meta#meta-global-data`.
 * @param {string} html
 * @returns {{ csrfToken: string | null, userId: string | null }}
 */
export function extractAuthFromHtml(html) {
  const source = String(html || '');
  let csrfToken = null;
  let userId = null;

  // 1. Modern Next.js __NEXT_DATA__
  const nextMatch = source.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextMatch?.[1]) {
    try {
      const parsed = JSON.parse(nextMatch[1]);
      const found = findAuthInObject(parsed);
      csrfToken = found.token || csrfToken;
      userId = found.userId || userId;
    } catch {
      // fall through
    }
  }

  // 2. Legacy meta#meta-global-data
  if (!csrfToken || !userId) {
    const metaMatch = source.match(/<meta[^>]*id=["']meta-global-data["'][^>]*content=(?:"([^"]*)"|'([^']*)')/i)
      || source.match(/<meta[^>]*content=(?:"([^"]*)"|'([^']*)')[^>]*id=["']meta-global-data["']/i);
    const rawContent = metaMatch?.[1] ?? metaMatch?.[2];
    if (rawContent) {
      try {
        const parsed = JSON.parse(decodeHtmlEntities(rawContent));
        const found = findAuthInObject(parsed);
        csrfToken = csrfToken || found.token;
        userId = userId || found.userId;
      } catch {
        // fall through
      }
    }
  }

  // 3. Fallback regex scan
  if (!csrfToken) {
    const tokenMatch = source.match(/"(?:token|csrfToken)"\s*:\s*"([a-f0-9]{16,128})"/i);
    if (tokenMatch?.[1]) {
      csrfToken = tokenMatch[1];
    }
  }
  if (!userId) {
    const userMatch = source.match(/"userData"\s*:\s*\{[^}]*"id"\s*:\s*"?(\d+)"?/);
    if (userMatch?.[1]) {
      userId = userMatch[1];
    }
  }

  return { csrfToken, userId };
}

/**
 * Extract numeric Pixiv user ID from PHPSESSID cookie value (`12345678_...`).
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function extractUserIdFromPhpSessId(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d+)_/);
  return match?.[1] || null;
}

/**
 * Normalize Pixiv bookmark API items (`body.works`) into a uniform structure.
 * @param {Array<Record<string, any>>} works
 * @param {'illusts'|'novels'} type
 * @param {boolean} isPrivate
 */
export function normalizeBookmarkWorks(works, type, isPrivate) {
  if (!Array.isArray(works)) return [];
  return works.map((item) => {
    const id = String(item?.id ?? '');
    const bookmarkId = item?.bookmarkData?.id ? String(item.bookmarkData.id) : null;
    const bookmarkTags = Array.isArray(item?.bookmarkData?.tags)
      ? item.bookmarkData.tags.map((t) => String(t))
      : [];
    const tags = Array.isArray(item?.tags) ? item.tags.map((t) => String(t)) : [];
    const url = type === 'novels'
      ? `https://www.pixiv.net/novel/show.php?id=${encodeURIComponent(id)}`
      : `https://www.pixiv.net/artworks/${encodeURIComponent(id)}`;
    const itemIsPrivate = typeof item?.bookmarkData?.private === 'boolean'
      ? item.bookmarkData.private
      : Boolean(isPrivate);

    return {
      id,
      bookmarkId,
      title: String(item?.title ?? '(無題)'),
      userId: String(item?.userId ?? ''),
      userName: String(item?.userName ?? ''),
      tags,
      bookmarkTags,
      isPrivate: itemIsPrivate,
      type,
      url,
      isMasked: Boolean(item?.isMasked) || item?.isBookmarkable === false && !bookmarkId,
    };
  });
}
