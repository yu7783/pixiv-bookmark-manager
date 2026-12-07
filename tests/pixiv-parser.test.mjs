import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractAuthFromHtml,
  extractUserIdFromPhpSessId,
  normalizeBookmarkWorks,
} from '../src/lib/pixiv-parser.js';

test('extractAuthFromHtml extracts token and userId from __NEXT_DATA__ with serialized state', () => {
  const serializedState = JSON.stringify({
    api: { token: '0123456789abcdef0123456789abcdef' },
    userData: { id: '98765432', name: 'TestUser' },
  });
  const nextData = JSON.stringify({
    props: {
      pageProps: {
        serverSerializedPreloadedState: serializedState,
      },
    },
  });
  const html = `<!doctype html><html><head><script id="__NEXT_DATA__" type="application/json">${nextData}</script></head></html>`;

  const result = extractAuthFromHtml(html);
  assert.equal(result.csrfToken, '0123456789abcdef0123456789abcdef');
  assert.equal(result.userId, '98765432');
});

test('extractAuthFromHtml supports legacy meta#meta-global-data', () => {
  const html = `<html><head><meta name="global-data" id="meta-global-data" content='{"token":"abcdef0123456789abcdef0123456789","userData":{"id":"12345"}}'></head></html>`;
  const result = extractAuthFromHtml(html);
  assert.equal(result.csrfToken, 'abcdef0123456789abcdef0123456789');
  assert.equal(result.userId, '12345');
});

test('extractUserIdFromPhpSessId parses numeric user ID prefix', () => {
  assert.equal(extractUserIdFromPhpSessId('44556677_abcdef123456'), '44556677');
  assert.equal(extractUserIdFromPhpSessId('invalid_cookie'), null);
  assert.equal(extractUserIdFromPhpSessId(null), null);
});

test('normalizeBookmarkWorks extracts bookmarkId, tags, and handles masked works safely', () => {
  const raw = [
    {
      id: '111222333',
      title: 'テストイラスト',
      userId: '999',
      userName: '絵師A',
      tags: ['オリジナル', '風景'],
      bookmarkData: {
        id: '888777666',
        private: true,
      },
    },
    {
      id: '444555666',
      title: '-----',
      isMasked: true,
      isBookmarkable: false,
      tags: [],
      bookmarkData: null,
    },
  ];

  const normalized = normalizeBookmarkWorks(raw, 'illusts', true);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].bookmarkId, '888777666');
  assert.equal(normalized[0].isPrivate, true);
  assert.equal(normalized[0].url, 'https://www.pixiv.net/artworks/111222333');
  assert.equal(normalized[1].bookmarkId, null);
  assert.equal(normalized[1].isMasked, true);
});
