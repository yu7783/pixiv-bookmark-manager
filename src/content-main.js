(() => {
  if (window.__pixivBmMainHooked) return;
  window.__pixivBmMainHooked = true;

  const CHANNEL = 'pixiv-bm-ext';
  let settings = {
    autoPrivateIllust: false,
    autoPrivateNovel: false,
    autoDefaultTags: [],
  };
  let lastCapturedToken = null;

  function postToBridge(type, payload) {
    window.postMessage({ source: CHANNEL, direction: 'to-bridge', type, payload }, window.location.origin);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== CHANNEL || msg.direction !== 'to-main') return;
    if (msg.type === 'SETTINGS_UPDATE' && msg.payload && typeof msg.payload === 'object') {
      settings = { ...settings, ...msg.payload };
    }
  });

  postToBridge('SETTINGS_REQUEST', null);

  function recordToken(token) {
    if (typeof token === 'string' && token.length >= 16 && token !== lastCapturedToken) {
      lastCapturedToken = token;
      postToBridge('CSRF_TOKEN_CAPTURED', { token });
    }
  }

  function extractTokenFromHeaders(headers) {
    if (!headers) return null;
    if (headers instanceof Headers) {
      return headers.get('x-csrf-token') || headers.get('X-CSRF-Token');
    }
    if (Array.isArray(headers)) {
      for (const [k, v] of headers) {
        if (String(k).toLowerCase() === 'x-csrf-token') return String(v);
      }
      return null;
    }
    if (typeof headers === 'object') {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'x-csrf-token') return String(headers[key]);
      }
    }
    return null;
  }

  function getBookmarkKind(urlString) {
    try {
      const url = new URL(urlString, window.location.origin);
      if (url.origin !== window.location.origin) return null;
      if (url.pathname === '/ajax/illusts/bookmarks/add') return 'illusts';
      if (url.pathname === '/ajax/novels/bookmarks/add') return 'novels';
    } catch {
      // ignore invalid URL
    }
    return null;
  }

  function shouldAutoPrivate(kind) {
    if (kind === 'illusts') return Boolean(settings.autoPrivateIllust);
    if (kind === 'novels') return Boolean(settings.autoPrivateNovel);
    return false;
  }

  function rewriteBookmarkPayload(bodyString, kind) {
    if (typeof bodyString !== 'string' || !shouldAutoPrivate(kind)) return bodyString;
    try {
      const payload = JSON.parse(bodyString);
      if (!payload || typeof payload !== 'object') return bodyString;

      payload.restrict = 1;
      const defaultTags = Array.isArray(settings.autoDefaultTags) ? settings.autoDefaultTags : [];
      const existingTags = Array.isArray(payload.tags) ? payload.tags.map(String) : [];
      const tagSet = new Set(existingTags);
      const addedTags = [];

      for (const t of defaultTags) {
        const clean = String(t || '').trim();
        if (clean && !tagSet.has(clean)) {
          tagSet.add(clean);
          addedTags.push(clean);
        }
      }
      payload.tags = [...tagSet];

      postToBridge('AUTO_PRIVATE_APPLIED', { kind, addedTags });
      return JSON.stringify(payload);
    } catch {
      return bodyString;
    }
  }

  // Hook window.fetch
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function patchedFetch(input, init) {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input?.url || '';
      const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();

      const headerToken = extractTokenFromHeaders(init?.headers)
        || (input instanceof Request ? extractTokenFromHeaders(input.headers) : null);
      if (headerToken) recordToken(headerToken);

      if (method === 'POST') {
        const kind = getBookmarkKind(url);
        if (kind && typeof init?.body === 'string') {
          const rewrittenBody = rewriteBookmarkPayload(init.body, kind);
          if (rewrittenBody !== init.body) {
            const nextInit = { ...init, body: rewrittenBody };
            return originalFetch.call(this, input, nextInit);
          }
        }
      }

      return originalFetch.call(this, input, init);
    };
  }

  // Hook XMLHttpRequest as fallback if Pixiv uses XHR
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...rest) {
    this.__pixivBmMethod = String(method || 'GET').toUpperCase();
    this.__pixivBmUrl = String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.setRequestHeader = function patchedSetRequestHeader(name, value) {
    if (String(name).toLowerCase() === 'x-csrf-token') {
      recordToken(String(value));
    }
    return origSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function patchedSend(body) {
    if (this.__pixivBmMethod === 'POST' && typeof body === 'string') {
      const kind = getBookmarkKind(this.__pixivBmUrl);
      if (kind) {
        const rewritten = rewriteBookmarkPayload(body, kind);
        return origSend.call(this, rewritten);
      }
    }
    return origSend.call(this, body);
  };
})();
