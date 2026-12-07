import { getAuthContext } from './lib/pixiv-api.js';
import { getSettings, getTagRules, saveSettings } from './lib/storage.js';

const toggleAutoIllust = document.getElementById('toggleAutoIllust');
const toggleAutoNovel = document.getElementById('toggleAutoNovel');
const ruleCountEl = document.getElementById('ruleCount');
const userInfoEl = document.getElementById('userInfo');
const statusBadgeEl = document.getElementById('statusBadge');
const openDashboardBtn = document.getElementById('openDashboardBtn');

async function initPopup() {
  const [settings, rules] = await Promise.all([getSettings(), getTagRules()]);
  toggleAutoIllust.checked = settings.autoPrivateIllust;
  toggleAutoNovel.checked = settings.autoPrivateNovel;

  const activeCount = rules.filter((r) => r.enabled !== false).length;
  ruleCountEl.textContent = `${activeCount} / ${rules.length} 件`;

  try {
    const auth = await getAuthContext();
    statusBadgeEl.textContent = '接続OK';
    statusBadgeEl.className = 'status-badge status-ok';
    userInfoEl.textContent = `ID: ${auth.userId}`;
  } catch {
    statusBadgeEl.textContent = '未ログイン';
    statusBadgeEl.className = 'status-badge status-warn';
    userInfoEl.textContent = 'pixiv.net にログインしてください';
  }
}

toggleAutoIllust.addEventListener('change', async () => {
  await saveSettings({ autoPrivateIllust: toggleAutoIllust.checked });
});

toggleAutoNovel.addEventListener('change', async () => {
  await saveSettings({ autoPrivateNovel: toggleAutoNovel.checked });
});

openDashboardBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/dashboard.html') });
  window.close();
});

initPopup();
