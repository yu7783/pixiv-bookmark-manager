import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAutoTagPlan, chunkArray, evaluateRule, filterBookmarks, matchesTag } from '../src/lib/rules.js';

test('matchesTag handles exact, contains, regex, and case sensitivity', () => {
  assert.equal(matchesTag('R-18', 'r-18', 'exact', false), true);
  assert.equal(matchesTag('R-18', 'r-18', 'exact', true), false);
  assert.equal(matchesTag('オリジナル1000users入り', 'オリジナル', 'contains', false), true);
  assert.equal(matchesTag('R-18G', '^r-18g?$', 'regex', false), true);
  assert.equal(matchesTag('R-18G', '[invalid(', 'regex', false), false);
});

test('evaluateRule respects ANY vs ALL mode and disabled state', () => {
  const work = { tags: ['R-18', 'オリジナル', '風景'] };

  assert.equal(
    evaluateRule(work, {
      enabled: true,
      matchMode: 'any',
      matchType: 'exact',
      sourceTags: ['R-18', '漫画'],
    }),
    true
  );

  assert.equal(
    evaluateRule(work, {
      enabled: true,
      matchMode: 'all',
      matchType: 'exact',
      sourceTags: ['R-18', '漫画'],
    }),
    false
  );

  assert.equal(
    evaluateRule(work, {
      enabled: true,
      matchMode: 'all',
      matchType: 'exact',
      sourceTags: ['R-18', 'オリジナル'],
    }),
    true
  );

  assert.equal(
    evaluateRule(work, {
      enabled: false,
      matchMode: 'any',
      matchType: 'contains',
      sourceTags: ['R-18'],
    }),
    false
  );
});

test('filterBookmarks filters by rest, bookmarkTag, workTag, and keyword', () => {
  const works = [
    {
      id: '1',
      bookmarkId: 'b1',
      title: '夕暮れの街',
      userName: 'Alice',
      tags: ['風景', 'オリジナル'],
      bookmarkTags: ['お気に入り'],
      isPrivate: false,
    },
    {
      id: '2',
      bookmarkId: 'b2',
      title: '夜のスケッチ',
      userName: 'Bob',
      tags: ['R-18', '落書き'],
      bookmarkTags: [],
      isPrivate: true,
    },
  ];

  assert.equal(filterBookmarks(works, { rest: 'show' }).length, 1);
  assert.equal(filterBookmarks(works, { rest: 'hide' }).length, 1);
  assert.equal(filterBookmarks(works, { bookmarkTag: '__UNTAGGED__' })[0].id, '2');
  assert.equal(filterBookmarks(works, { workTag: '風景 オリジナル' })[0].id, '1');
  assert.equal(filterBookmarks(works, { titleKeyword: 'bob' })[0].id, '2');
});

test('buildAutoTagPlan groups works into tagBatches and skips already-tagged works', () => {
  const works = [
    {
      id: '10',
      bookmarkId: 'bm10',
      tags: ['R-18', 'イラスト'],
      bookmarkTags: ['保存'],
      isPrivate: false,
    },
    {
      id: '11',
      bookmarkId: 'bm11',
      tags: ['R-18'],
      bookmarkTags: [],
      isPrivate: false,
    },
    {
      id: '12',
      bookmarkId: 'bm12',
      tags: ['R-18'],
      bookmarkTags: ['成人向け'],
      isPrivate: true,
    },
  ];

  const rules = [
    {
      id: 'r1',
      name: 'R18タグ付け',
      enabled: true,
      matchMode: 'any',
      matchType: 'exact',
      sourceTags: ['R-18'],
      targetBookmarkTags: ['成人向け'],
      alsoPrivate: true,
    },
  ];

  const plan = buildAutoTagPlan(works, rules);
  assert.equal(plan.matchedItems.length, 2);
  assert.equal(plan.tagBatches.length, 1);
  assert.deepEqual(plan.tagBatches[0], {
    tags: ['成人向け'],
    bookmarkIds: ['bm10', 'bm11'],
  });
  assert.deepEqual(plan.privateBookmarkIds, ['bm10', 'bm11']);
});

test('chunkArray splits into bounded batches', () => {
  assert.deepEqual(chunkArray([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});
