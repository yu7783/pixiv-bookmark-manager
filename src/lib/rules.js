/**
 * Split an array into chunks of at most `size`.
 * @template T
 * @param {T[]} items
 * @param {number} size
 * @returns {T[][]}
 */
export function chunkArray(items, size = 20) {
  const safeSize = Math.max(1, Math.floor(size) || 20);
  const chunks = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

/**
 * Filter normalized bookmark works using user criteria.
 * @param {Array<Record<string, any>>} works
 * @param {{ rest?: 'show'|'hide'|'all', bookmarkTag?: string, workTag?: string, titleKeyword?: string }} filter
 */
export function filterBookmarks(works, filter = {}) {
  const rest = filter.rest || 'all';
  const bookmarkTag = (filter.bookmarkTag || '').trim();
  const workTagQuery = (filter.workTag || '').trim().toLowerCase();
  const keyword = (filter.titleKeyword || '').trim().toLowerCase();

  return works.filter((work) => {
    if (rest === 'show' && work.isPrivate) return false;
    if (rest === 'hide' && !work.isPrivate) return false;

    if (bookmarkTag) {
      if (bookmarkTag === '__UNTAGGED__') {
        if ((work.bookmarkTags || []).length > 0) return false;
      } else if (!(work.bookmarkTags || []).includes(bookmarkTag)) {
        return false;
      }
    }

    if (workTagQuery) {
      const workTags = (work.tags || []).map((t) => String(t).toLowerCase());
      const queries = workTagQuery.split(/[\s,、]+/).filter(Boolean);
      const allMatched = queries.every((q) => workTags.some((wt) => wt.includes(q)));
      if (!allMatched) return false;
    }

    if (keyword) {
      const title = String(work.title || '').toLowerCase();
      const userName = String(work.userName || '').toLowerCase();
      if (!title.includes(keyword) && !userName.includes(keyword)) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Check if a single work tag matches a rule pattern.
 * @param {string} workTag
 * @param {string} pattern
 * @param {'contains'|'exact'|'regex'} matchType
 * @param {boolean} caseSensitive
 * @returns {boolean}
 */
export function matchesTag(workTag, pattern, matchType = 'contains', caseSensitive = false) {
  const tagText = String(workTag ?? '');
  const patText = String(pattern ?? '');
  if (!patText) return false;

  if (matchType === 'regex') {
    try {
      const re = new RegExp(patText, caseSensitive ? '' : 'i');
      return re.test(tagText);
    } catch {
      return false;
    }
  }

  const left = caseSensitive ? tagText : tagText.toLowerCase();
  const right = caseSensitive ? patText : patText.toLowerCase();

  if (matchType === 'exact') {
    return left === right;
  }
  return left.includes(right);
}

/**
 * Determine whether a work satisfies a single auto-tag rule.
 * @param {{ tags?: string[] }} work
 * @param {{ enabled?: boolean, sourceTags?: string[], matchMode?: 'any'|'all', matchType?: 'contains'|'exact'|'regex', caseSensitive?: boolean }} rule
 * @returns {boolean}
 */
export function evaluateRule(work, rule) {
  if (!rule || rule.enabled === false) return false;
  const sourceTags = Array.isArray(rule.sourceTags) ? rule.sourceTags.filter(Boolean) : [];
  if (sourceTags.length === 0) return false;

  const workTags = Array.isArray(work?.tags) ? work.tags : [];
  if (workTags.length === 0) return false;

  const matchType = rule.matchType || 'contains';
  const caseSensitive = Boolean(rule.caseSensitive);
  const matcher = (pattern) => workTags.some((wt) => matchesTag(wt, pattern, matchType, caseSensitive));

  if (rule.matchMode === 'all') {
    return sourceTags.every(matcher);
  }
  return sourceTags.some(matcher);
}

/**
 * Compute dry-run plan and batched mutations for auto-tag rules.
 * @param {Array<Record<string, any>>} works
 * @param {Array<Record<string, any>>} rules
 */
export function buildAutoTagPlan(works, rules) {
  const activeRules = (rules || []).filter((r) => r && r.enabled !== false);
  const matchedItems = [];
  /** @type {Map<string, { tags: string[], bookmarkIds: string[] }>} */
  const batchMap = new Map();
  const privateBookmarkIds = [];

  for (const work of works || []) {
    if (!work?.bookmarkId) continue;

    const matchedRules = [];
    const desiredTags = new Set();
    let wantsPrivate = false;

    for (const rule of activeRules) {
      if (evaluateRule(work, rule)) {
        matchedRules.push(rule);
        for (const t of rule.targetBookmarkTags || []) {
          if (t) desiredTags.add(t);
        }
        if (rule.alsoPrivate) {
          wantsPrivate = true;
        }
      }
    }

    if (matchedRules.length === 0) continue;

    const existingSet = new Set(work.bookmarkTags || []);
    const tagsToAdd = [...desiredTags].filter((t) => !existingSet.has(t)).sort();
    const makePrivate = wantsPrivate && !work.isPrivate;

    if (tagsToAdd.length === 0 && !makePrivate) continue;

    matchedItems.push({
      work,
      matchedRuleNames: matchedRules.map((r) => r.name),
      tagsToAdd,
      makePrivate,
    });

    if (tagsToAdd.length > 0) {
      const key = JSON.stringify(tagsToAdd);
      if (!batchMap.has(key)) {
        batchMap.set(key, { tags: tagsToAdd, bookmarkIds: [] });
      }
      batchMap.get(key).bookmarkIds.push(work.bookmarkId);
    }

    if (makePrivate) {
      privateBookmarkIds.push(work.bookmarkId);
    }
  }

  return {
    matchedItems,
    tagBatches: [...batchMap.values()],
    privateBookmarkIds,
  };
}
