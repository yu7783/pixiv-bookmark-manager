import {
  bulkAddTags,
  bulkEditRestrict,
  bulkRemoveTags,
  fetchAllBookmarks,
  fetchBookmarkTags,
  getAuthContext,
} from './lib/pixiv-api.js';
import { buildAutoTagPlan, filterBookmarks } from './lib/rules.js';
import {
  getSettings,
  getTagRules,
  normalizeRule,
  normalizeStringArray,
  saveSettings,
  saveTagRules,
  validateAndNormalizeRules,
} from './lib/storage.js';

// --- State ---
let currentTaskController = null;
let cachedAuth = null;
let currentRules = [];
let privPreviewWorks = [];
let rulesPreviewPlan = null;
let tagOpPreviewWorks = [];

// --- DOM Helpers (never use innerHTML for dynamic data) ---
const $ = (id) => document.getElementById(id);

function clearNode(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function appendTagChips(container, tags, chipClass = 'tag-chip', limit = 10) {
  const list = Array.isArray(tags) ? tags : [];
  if (list.length === 0) {
    container.appendChild(createEl('span', 'hint', '—'));
    return;
  }
  const shown = list.slice(0, limit);
  for (const tag of shown) {
    container.appendChild(createEl('span', chipClass, tag));
  }
  if (list.length > limit) {
    container.appendChild(createEl('span', chipClass, `+${list.length - limit}`));
  }
}

function logMessage(msg, level = 'info') {
  const logBox = $('logBox');
  const time = new Date().toLocaleTimeString('ja-JP');
  const line = createEl(
    'div',
    level === 'error' ? 'log-line-error' : level === 'success' ? 'log-line-success' : '',
    `[${time}] ${msg}`
  );
  logBox.appendChild(line);
  logBox.scrollTop = logBox.scrollHeight;
}

function setProgress({ visible, title = '', detail = '', percent = 0 }) {
  const banner = $('progressBanner');
  if (!visible) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  $('progressTitle').textContent = title;
  $('progressDetail').textContent = detail;
  $('progressFill').style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function beginTask(title) {
  if (currentTaskController) {
    currentTaskController.abort();
  }
  currentTaskController = new AbortController();
  setProgress({ visible: true, title, detail: '開始中...', percent: 5 });
  return currentTaskController.signal;
}

function endTask() {
  currentTaskController = null;
}

// --- Auth & Datalist ---
async function refreshAuth(forceRefresh = false) {
  const pill = $('authStatusPill');
  pill.textContent = '接続確認中...';
  pill.className = 'pill pill-neutral';
  try {
    cachedAuth = await getAuthContext({ forceRefresh });
    pill.textContent = `接続OK (User ID: ${cachedAuth.userId})`;
    pill.className = 'pill pill-ok';
    logMessage(`Pixiv 認証確認完了 (User ID: ${cachedAuth.userId})`, 'success');
    await refreshBookmarkTagSuggestions();
    return cachedAuth;
  } catch (err) {
    cachedAuth = null;
    pill.textContent = '未ログイン / トークン未取得';
    pill.className = 'pill pill-err';
    logMessage(err.message, 'error');
    return null;
  }
}

async function refreshBookmarkTagSuggestions() {
  if (!cachedAuth) return;
  try {
    const tags = await fetchBookmarkTags({ userId: cachedAuth.userId, type: 'illusts' });
    const datalist = $('bookmarkTagsDatalist');
    clearNode(datalist);
    for (const entry of tags) {
      const opt = document.createElement('option');
      opt.value = entry.tag;
      opt.label = `${entry.tag} (${entry.count})`;
      datalist.appendChild(opt);
    }
  } catch {
    // non-fatal
  }
}

async function ensureAuth() {
  if (cachedAuth) return cachedAuth;
  const auth = await refreshAuth(false);
  if (!auth) throw new Error('Pixiv にログインしていません。');
  return auth;
}

// --- Tabs ---
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${target}`);
    });
  });
});

$('cancelTaskBtn').addEventListener('click', () => {
  if (currentTaskController) {
    currentTaskController.abort();
    logMessage('ユーザーにより処理を中止しました。', 'error');
  }
});

$('refreshAuthBtn').addEventListener('click', () => refreshAuth(true));
$('clearLogBtn').addEventListener('click', () => clearNode($('logBox')));

// --- Render Works Table ---
function renderWorksTable(container, items, extraColumnHeader = null, extraCellFn = null) {
  clearNode(container);
  container.classList.remove('empty-state');

  if (!items || items.length === 0) {
    container.classList.add('empty-state');
    container.textContent = '条件に一致するブックマークはありませんでした。';
    return;
  }

  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  const headers = ['状態', 'タイトル / 作者', '作品タグ', 'ブックマークタグ'];
  if (extraColumnHeader) headers.push(extraColumnHeader);
  for (const h of headers) {
    headerRow.appendChild(createEl('th', '', h));
  }
  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const entry of items.slice(0, 300)) {
    const work = entry.work ? entry.work : entry;
    const tr = document.createElement('tr');

    const statusTd = document.createElement('td');
    statusTd.appendChild(
      createEl('span', work.isPrivate ? 'tag-chip tag-chip-private' : 'tag-chip', work.isPrivate ? '非公開' : '公開')
    );
    tr.appendChild(statusTd);

    const titleTd = document.createElement('td');
    const link = document.createElement('a');
    link.href = work.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = work.title;
    titleTd.appendChild(link);
    if (work.userName) {
      titleTd.appendChild(createEl('div', 'rule-meta', work.userName));
    }
    tr.appendChild(titleTd);

    const workTagsTd = document.createElement('td');
    appendTagChips(workTagsTd, work.tags, 'tag-chip', 8);
    tr.appendChild(workTagsTd);

    const bmTagsTd = document.createElement('td');
    appendTagChips(bmTagsTd, work.bookmarkTags, 'tag-chip tag-chip-accent', 8);
    tr.appendChild(bmTagsTd);

    if (extraCellFn) {
      const extraTd = document.createElement('td');
      extraCellFn(extraTd, entry);
      tr.appendChild(extraTd);
    }

    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  container.appendChild(table);

  if (items.length > 300) {
    container.appendChild(
      createEl('div', 'empty-state', `先頭 300 件のみ表示しています（全 ${items.length} 件が処理対象です）。`)
    );
  }
}

// --- TAB 1: Bulk Privacy ---
$('privPreviewBtn').addEventListener('click', async () => {
  const signal = beginTask('ブックマーク取得中...');
  $('privExecuteBtn').disabled = true;
  privPreviewWorks = [];

  try {
    const auth = await ensureAuth();
    const settings = await getSettings();
    const type = $('privType').value;
    const rest = $('privRest').value;
    const targetAction = $('privAction').value;
    const bookmarkTagFilter = $('privBookmarkTag').value.trim();

    const apiTagParam = bookmarkTagFilter && bookmarkTagFilter !== '__UNTAGGED__' ? bookmarkTagFilter : '';
    const fetched = await fetchAllBookmarks({
      userId: auth.userId,
      type,
      rest,
      bookmarkTag: apiTagParam,
      delayMs: settings.requestDelayMs,
      signal,
      onProgress: (p) => {
        setProgress({
          visible: true,
          title: 'ブックマーク取得中...',
          detail: `${p.rest === 'hide' ? '非公開' : '公開'}: ${p.fetchedInMode} / ${p.totalInMode} 件 (合計 ${p.totalFetched} 件)`,
          percent: p.totalInMode ? Math.round((p.fetchedInMode / p.totalInMode) * 100) : 50,
        });
      },
    });

    const filtered = filterBookmarks(fetched, {
      rest,
      bookmarkTag: bookmarkTagFilter,
      workTag: $('privWorkTag').value,
      titleKeyword: $('privKeyword').value,
    }).filter((w) => {
      if (!w.bookmarkId) return false;
      return targetAction === 'private' ? !w.isPrivate : w.isPrivate;
    });

    privPreviewWorks = filtered;
    const actionLabel = targetAction === 'private' ? '非公開化' : '公開化';
    $('privSummary').textContent = `取得 ${fetched.length} 件中、${actionLabel}対象: ${filtered.length} 件`;
    $('privExecuteBtn').disabled = filtered.length === 0;
    renderWorksTable($('privTableWrap'), filtered);
    logMessage(`一括公開・非公開プレビュー完了: 対象 ${filtered.length} 件`, 'success');
    setProgress({ visible: false });
  } catch (err) {
    logMessage(err.message, 'error');
    setProgress({ visible: false });
  } finally {
    endTask();
  }
});

$('privExecuteBtn').addEventListener('click', async () => {
  if (privPreviewWorks.length === 0) return;
  const targetAction = $('privAction').value;
  const actionLabel = targetAction === 'private' ? '非公開' : '公開';
  if (!confirm(`${privPreviewWorks.length} 件のブックマークを「${actionLabel}」に変更します。よろしいですか？`)) {
    return;
  }

  const signal = beginTask(`一括${actionLabel}を実行中...`);
  $('privExecuteBtn').disabled = true;

  try {
    const auth = await ensureAuth();
    const settings = await getSettings();
    const type = $('privType').value;
    const bookmarkIds = privPreviewWorks.map((w) => w.bookmarkId).filter(Boolean);

    const result = await bulkEditRestrict({
      type,
      bookmarkIds,
      restrict: targetAction,
      csrfToken: auth.csrfToken,
      batchSize: settings.batchSize,
      delayMs: settings.requestDelayMs,
      signal,
      onProgress: (p) => {
        setProgress({
          visible: true,
          title: `一括${actionLabel}を実行中...`,
          detail: `バッチ ${p.batchIndex} / ${p.totalBatches} (${p.processed} / ${p.total} 件完了)`,
          percent: Math.round((p.processed / p.total) * 100),
        });
      },
    });

    logMessage(`一括${actionLabel}が完了しました: ${result.processed} 件を更新`, 'success');
    $('privSummary').textContent = `完了: ${result.processed} 件を${actionLabel}に変更しました`;
    privPreviewWorks = [];
    setProgress({ visible: false });
  } catch (err) {
    logMessage(err.message, 'error');
    setProgress({ visible: false });
  } finally {
    endTask();
  }
});

// --- TAB 2: Auto-Tagging Rules ---
function renderRulesList() {
  const container = $('rulesList');
  clearNode(container);

  if (currentRules.length === 0) {
    container.appendChild(createEl('div', 'empty-state', 'まだルールがありません。上のフォームから作成してください。'));
    return;
  }

  for (const rule of currentRules) {
    const item = createEl('div', rule.enabled ? 'rule-item' : 'rule-item rule-disabled');

    const info = document.createElement('div');
    const title = createEl('strong', '', rule.name);
    info.appendChild(title);

    const modeLabel = rule.matchMode === 'all' ? 'AND' : 'OR';
    const typeLabel = rule.matchType === 'exact' ? '完全一致' : rule.matchType === 'regex' ? '正規表現' : '部分一致';
    const privText = rule.alsoPrivate ? ' + 非公開化' : '';
    const meta = createEl(
      'div',
      'rule-meta',
      `条件[${modeLabel}/${typeLabel}]: ${rule.sourceTags.join(', ')} → 付与タグ: ${rule.targetBookmarkTags.join(', ') || '(なし)'}${privText}`
    );
    info.appendChild(meta);
    item.appendChild(info);

    const actions = createEl('div', 'rule-actions');
    const toggleBtn = createEl('button', 'btn btn-secondary btn-sm', rule.enabled ? '無効化' : '有効化');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', async () => {
      rule.enabled = !rule.enabled;
      currentRules = await saveTagRules(currentRules);
      renderRulesList();
    });

    const editBtn = createEl('button', 'btn btn-secondary btn-sm', '編集');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => startEditRule(rule));

    const delBtn = createEl('button', 'btn btn-danger btn-sm', '削除');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      currentRules = currentRules.filter((r) => r.id !== rule.id);
      currentRules = await saveTagRules(currentRules);
      renderRulesList();
      logMessage(`ルール「${rule.name}」を削除しました`);
    });

    actions.append(toggleBtn, editBtn, delBtn);
    item.appendChild(actions);
    container.appendChild(item);
  }
}

function resetRuleForm() {
  $('ruleEditId').value = '';
  $('ruleName').value = '';
  $('ruleSourceTags').value = '';
  $('ruleTargetTags').value = '';
  $('ruleMatchMode').value = 'any';
  $('ruleMatchType').value = 'contains';
  $('ruleCaseSensitive').checked = false;
  $('ruleAlsoPrivate').checked = false;
  $('saveRuleBtn').textContent = 'ルールを追加';
  $('cancelEditRuleBtn').classList.add('hidden');
}

function startEditRule(rule) {
  $('ruleEditId').value = rule.id;
  $('ruleName').value = rule.name;
  $('ruleSourceTags').value = rule.sourceTags.join(', ');
  $('ruleTargetTags').value = rule.targetBookmarkTags.join(', ');
  $('ruleMatchMode').value = rule.matchMode;
  $('ruleMatchType').value = rule.matchType;
  $('ruleCaseSensitive').checked = Boolean(rule.caseSensitive);
  $('ruleAlsoPrivate').checked = Boolean(rule.alsoPrivate);
  $('saveRuleBtn').textContent = 'ルールを更新';
  $('cancelEditRuleBtn').classList.remove('hidden');
}

$('cancelEditRuleBtn').addEventListener('click', resetRuleForm);

$('ruleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const editId = $('ruleEditId').value.trim();
  const sourceTags = normalizeStringArray($('ruleSourceTags').value);
  const targetBookmarkTags = normalizeStringArray($('ruleTargetTags').value);
  const alsoPrivate = $('ruleAlsoPrivate').checked;

  if (sourceTags.length === 0) {
    alert('判定する作品タグを1つ以上入力してください。');
    return;
  }
  if (targetBookmarkTags.length === 0 && !alsoPrivate) {
    alert('付与するブックマークタグを入力するか、「同時に非公開にする」にチェックを入れてください。');
    return;
  }

  const nextRule = normalizeRule({
    id: editId || `rule_${Date.now()}`,
    name: $('ruleName').value,
    enabled: true,
    matchMode: $('ruleMatchMode').value,
    matchType: $('ruleMatchType').value,
    caseSensitive: $('ruleCaseSensitive').checked,
    sourceTags,
    targetBookmarkTags,
    alsoPrivate,
  });

  if (editId) {
    const existing = currentRules.find((r) => r.id === editId);
    if (existing) nextRule.enabled = existing.enabled;
    currentRules = currentRules.map((r) => (r.id === editId ? nextRule : r));
    logMessage(`ルール「${nextRule.name}」を更新しました`, 'success');
  } else {
    currentRules = [...currentRules, nextRule];
    logMessage(`ルール「${nextRule.name}」を追加しました`, 'success');
  }

  currentRules = await saveTagRules(currentRules);
  renderRulesList();
  resetRuleForm();
});

$('exportRulesBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(currentRules, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pixiv-bookmark-rules-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

$('importRulesBtn').addEventListener('click', () => $('importRulesFile').click());
$('importRulesFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const validated = validateAndNormalizeRules(parsed);
    currentRules = await saveTagRules(validated);
    renderRulesList();
    logMessage(`${currentRules.length} 件のルールをインポートしました`, 'success');
  } catch (err) {
    logMessage(`インポート失敗: ${err.message}`, 'error');
  } finally {
    e.target.value = '';
  }
});

$('rulesPreviewBtn').addEventListener('click', async () => {
  const activeCount = currentRules.filter((r) => r.enabled).length;
  if (activeCount === 0) {
    alert('有効なルールがありません。');
    return;
  }

  const signal = beginTask('ルール適用対象をスキャン中...');
  $('rulesExecuteBtn').disabled = true;
  rulesPreviewPlan = null;

  try {
    const auth = await ensureAuth();
    const settings = await getSettings();
    const type = $('ruleScopeType').value;
    const rest = $('ruleScopeRest').value;

    const fetched = await fetchAllBookmarks({
      userId: auth.userId,
      type,
      rest,
      delayMs: settings.requestDelayMs,
      signal,
      onProgress: (p) => {
        setProgress({
          visible: true,
          title: 'ブックマーク取得中...',
          detail: `${p.rest === 'hide' ? '非公開' : '公開'}: ${p.fetchedInMode} / ${p.totalInMode} 件`,
          percent: p.totalInMode ? Math.round((p.fetchedInMode / p.totalInMode) * 100) : 50,
        });
      },
    });

    const plan = buildAutoTagPlan(fetched, currentRules);
    rulesPreviewPlan = plan;
    $('rulesSummary').textContent = `取得 ${fetched.length} 件中、適用対象 ${plan.matchedItems.length} 件（タグバッチ ${plan.tagBatches.length} グループ / 非公開化 ${plan.privateBookmarkIds.length} 件）`;
    $('rulesExecuteBtn').disabled = plan.matchedItems.length === 0;

    renderWorksTable($('rulesPreviewWrap'), plan.matchedItems, '適用内容', (td, entry) => {
      if (entry.tagsToAdd.length > 0) {
        appendTagChips(td, entry.tagsToAdd, 'tag-chip tag-chip-accent', 10);
      }
      if (entry.makePrivate) {
        td.appendChild(createEl('span', 'tag-chip tag-chip-private', '→ 非公開化'));
      }
      td.appendChild(createEl('div', 'rule-meta', `一致ルール: ${entry.matchedRuleNames.join(', ')}`));
    });

    logMessage(`ルール適用プレビュー完了: 対象 ${plan.matchedItems.length} 件`, 'success');
    setProgress({ visible: false });
  } catch (err) {
    logMessage(err.message, 'error');
    setProgress({ visible: false });
  } finally {
    endTask();
  }
});

$('rulesExecuteBtn').addEventListener('click', async () => {
  if (!rulesPreviewPlan || rulesPreviewPlan.matchedItems.length === 0) return;
  if (!confirm(`${rulesPreviewPlan.matchedItems.length} 件のブックマークにルールを適用します。よろしいですか？`)) {
    return;
  }

  const signal = beginTask('ルールを一括適用中...');
  $('rulesExecuteBtn').disabled = true;

  try {
    const auth = await ensureAuth();
    const settings = await getSettings();
    const type = $('ruleScopeType').value;
    const totalBatches = rulesPreviewPlan.tagBatches.length + (rulesPreviewPlan.privateBookmarkIds.length > 0 ? 1 : 0);
    let doneGroups = 0;

    for (const batch of rulesPreviewPlan.tagBatches) {
      await bulkAddTags({
        type,
        bookmarkIds: batch.bookmarkIds,
        tags: batch.tags,
        csrfToken: auth.csrfToken,
        batchSize: settings.batchSize,
        delayMs: settings.requestDelayMs,
        signal,
        onProgress: (p) => {
          setProgress({
            visible: true,
            title: 'タグ自動付与を実行中...',
            detail: `タググループ ${doneGroups + 1}/${totalBatches} (${batch.tags.join(', ')}): ${p.processed}/${p.total} 件`,
            percent: Math.round(((doneGroups + p.processed / p.total) / Math.max(1, totalBatches)) * 100),
          });
        },
      });
      doneGroups += 1;
    }

    if (rulesPreviewPlan.privateBookmarkIds.length > 0) {
      await bulkEditRestrict({
        type,
        bookmarkIds: rulesPreviewPlan.privateBookmarkIds,
        restrict: 'private',
        csrfToken: auth.csrfToken,
        batchSize: settings.batchSize,
        delayMs: settings.requestDelayMs,
        signal,
        onProgress: (p) => {
          setProgress({
            visible: true,
            title: 'ルールに伴う非公開化を実行中...',
            detail: `非公開化: ${p.processed}/${p.total} 件`,
            percent: Math.round(((doneGroups + p.processed / p.total) / Math.max(1, totalBatches)) * 100),
          });
        },
      });
    }

    logMessage(`ルールの適用が完了しました (対象 ${rulesPreviewPlan.matchedItems.length} 件)`, 'success');
    $('rulesSummary').textContent = `完了: ${rulesPreviewPlan.matchedItems.length} 件に適用しました`;
    rulesPreviewPlan = null;
    setProgress({ visible: false });
  } catch (err) {
    logMessage(err.message, 'error');
    setProgress({ visible: false });
  } finally {
    endTask();
  }
});

// --- TAB 3: Bulk Tag Operations ---
$('tagOpPreviewBtn').addEventListener('click', async () => {
  const targetTags = normalizeStringArray($('tagOpTargetTags').value);
  if (targetTags.length === 0) {
    alert('追加または削除するブックマークタグを入力してください。');
    return;
  }

  const signal = beginTask('ブックマーク取得中...');
  $('tagOpExecuteBtn').disabled = true;
  tagOpPreviewWorks = [];

  try {
    const auth = await ensureAuth();
    const settings = await getSettings();
    const type = $('tagOpType').value;
    const rest = $('tagOpRest').value;
    const mode = $('tagOpMode').value;
    const bookmarkTagFilter = $('tagOpBookmarkTag').value.trim();

    const apiTagParam = bookmarkTagFilter && bookmarkTagFilter !== '__UNTAGGED__' ? bookmarkTagFilter : '';
    const fetched = await fetchAllBookmarks({
      userId: auth.userId,
      type,
      rest,
      bookmarkTag: apiTagParam,
      delayMs: settings.requestDelayMs,
      signal,
      onProgress: (p) => {
        setProgress({
          visible: true,
          title: 'ブックマーク取得中...',
          detail: `${p.rest === 'hide' ? '非公開' : '公開'}: ${p.fetchedInMode} / ${p.totalInMode} 件`,
          percent: p.totalInMode ? Math.round((p.fetchedInMode / p.totalInMode) * 100) : 50,
        });
      },
    });

    const filtered = filterBookmarks(fetched, {
      rest,
      bookmarkTag: bookmarkTagFilter,
      workTag: $('tagOpWorkTag').value,
      titleKeyword: $('tagOpKeyword').value,
    }).filter((w) => {
      if (!w.bookmarkId) return false;
      const existing = new Set(w.bookmarkTags || []);
      if (mode === 'add') {
        return targetTags.some((t) => !existing.has(t));
      }
      return targetTags.some((t) => existing.has(t));
    });

    tagOpPreviewWorks = filtered;
    const modeLabel = mode === 'add' ? 'タグ追加' : 'タグ削除';
    $('tagOpSummary').textContent = `取得 ${fetched.length} 件中、${modeLabel}対象: ${filtered.length} 件`;
    $('tagOpExecuteBtn').disabled = filtered.length === 0;
    renderWorksTable($('tagOpTableWrap'), filtered);
    logMessage(`一括タグ操作プレビュー完了: 対象 ${filtered.length} 件`, 'success');
    setProgress({ visible: false });
  } catch (err) {
    logMessage(err.message, 'error');
    setProgress({ visible: false });
  } finally {
    endTask();
  }
});

$('tagOpExecuteBtn').addEventListener('click', async () => {
  if (tagOpPreviewWorks.length === 0) return;
  const targetTags = normalizeStringArray($('tagOpTargetTags').value);
  const mode = $('tagOpMode').value;
  const modeLabel = mode === 'add' ? '追加' : '削除';

  if (!confirm(`${tagOpPreviewWorks.length} 件のブックマークからタグ [${targetTags.join(', ')}] を${modeLabel}します。よろしいですか？`)) {
    return;
  }

  const signal = beginTask(`一括タグ${modeLabel}を実行中...`);
  $('tagOpExecuteBtn').disabled = true;

  try {
    const auth = await ensureAuth();
    const settings = await getSettings();
    const type = $('tagOpType').value;
    const bookmarkIds = tagOpPreviewWorks.map((w) => w.bookmarkId).filter(Boolean);

    const fn = mode === 'add' ? bulkAddTags : bulkRemoveTags;
    const payload = mode === 'add'
      ? { type, bookmarkIds, tags: targetTags }
      : { type, bookmarkIds, removeTags: targetTags };

    const result = await fn({
      ...payload,
      csrfToken: auth.csrfToken,
      batchSize: settings.batchSize,
      delayMs: settings.requestDelayMs,
      signal,
      onProgress: (p) => {
        setProgress({
          visible: true,
          title: `一括タグ${modeLabel}を実行中...`,
          detail: `バッチ ${p.batchIndex} / ${p.totalBatches} (${p.processed} / ${p.total} 件完了)`,
          percent: Math.round((p.processed / p.total) * 100),
        });
      },
    });

    logMessage(`一括タグ${modeLabel}が完了しました: ${result.processed} 件を更新`, 'success');
    $('tagOpSummary').textContent = `完了: ${result.processed} 件を更新しました`;
    tagOpPreviewWorks = [];
    setProgress({ visible: false });
  } catch (err) {
    logMessage(err.message, 'error');
    setProgress({ visible: false });
  } finally {
    endTask();
  }
});

// --- TAB 4: Settings ---
async function loadSettingsForm() {
  const s = await getSettings();
  $('setAutoIllust').checked = s.autoPrivateIllust;
  $('setAutoNovel').checked = s.autoPrivateNovel;
  $('setAutoDefaultTags').value = s.autoDefaultTags.join(', ');
  $('setDelayMs').value = String(s.requestDelayMs);
  $('setBatchSize').value = String(s.batchSize);
}

$('saveSettingsBtn').addEventListener('click', async () => {
  const saved = await saveSettings({
    autoPrivateIllust: $('setAutoIllust').checked,
    autoPrivateNovel: $('setAutoNovel').checked,
    autoDefaultTags: normalizeStringArray($('setAutoDefaultTags').value),
    requestDelayMs: $('setDelayMs').value,
    batchSize: $('setBatchSize').value,
  });
  await loadSettingsForm();
  $('settingsSavedMsg').textContent = '設定を保存しました';
  logMessage(`設定を保存しました (間隔: ${saved.requestDelayMs}ms, バッチ: ${saved.batchSize}件)`, 'success');
  setTimeout(() => {
    $('settingsSavedMsg').textContent = '';
  }, 2500);
});

$('testConnectionBtn').addEventListener('click', async () => {
  await refreshAuth(true);
});

// --- Init ---
async function init() {
  await loadSettingsForm();
  currentRules = await getTagRules();
  renderRulesList();
  await refreshAuth(false);
}

init();
