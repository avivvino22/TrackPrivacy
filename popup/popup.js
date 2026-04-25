const LOG_KEY = 'probeLog';
const TOTAL_BLOCKED_KEY = 'totalBlockedCount';
const SITE_COUNTS_KEY = 'blockedSiteCounts';
let currentSiteHost = '';
let latestSiteCounts = {};

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch (_) {
    return '';
  }
}

function renderLog(rows) {
  const body = document.getElementById('logBody');
  const empty = document.getElementById('emptyState');
  const table = document.getElementById('logTable');
  body.replaceChildren();

  if (!rows.length) {
    empty.classList.remove('hidden');
    table.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  table.classList.remove('hidden');

  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.appendChild(el('td', '', formatTime(r.ts)));
    tr.appendChild(el('td', '', r.pageHost || ''));
    tr.appendChild(el('td', 'url-cell', r.initiatorScript || '—'));
    tr.appendChild(el('td', 'url-cell', r.probeUrl || ''));
    body.appendChild(tr);
  }
}

function renderSiteCounts(siteCounts) {
  latestSiteCounts = siteCounts || {};
  const body = document.getElementById('sitesBody');
  const table = document.getElementById('sitesTable');
  const empty = document.getElementById('sitesEmptyState');
  body.replaceChildren();

  const entries = Object.entries(siteCounts || {})
    .filter(([host, n]) => host && Number(n) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));

  if (!entries.length) {
    empty.classList.remove('hidden');
    table.classList.add('hidden');
  } else {
    empty.classList.add('hidden');
    table.classList.remove('hidden');
    for (const [host, count] of entries) {
      const tr = document.createElement('tr');
      tr.appendChild(el('td', '', host));
      tr.appendChild(el('td', '', String(count)));
      body.appendChild(tr);
    }
  }

  document.getElementById('blockedSites').textContent = String(entries.length);
  renderActiveSiteStats();
}

function renderStats(totalBlocked) {
  const value = String(Number(totalBlocked) || 0);
  document.getElementById('totalBlocked').textContent = value;
  document.getElementById('totalBlockedHero').textContent = value;
}

function renderActiveSiteStats() {
  document.getElementById('activeSite').textContent = currentSiteHost || 'all sites';
  const count = Number(latestSiteCounts[currentSiteHost] || 0);
  document.getElementById('activeSiteBlocked').textContent = String(count);
}

async function loadActiveSite() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tabs && tabs[0] && tabs[0].url ? tabs[0].url : '';
    const host = url ? new URL(url).hostname : '';
    currentSiteHost = host || '';
  } catch (_) {
    currentSiteHost = '';
  }
  renderActiveSiteStats();
}

async function loadLog() {
  const state = await chrome.storage.local.get([
    LOG_KEY,
    TOTAL_BLOCKED_KEY,
    SITE_COUNTS_KEY,
  ]);
  renderLog(Array.isArray(state[LOG_KEY]) ? state[LOG_KEY] : []);
  renderStats(state[TOTAL_BLOCKED_KEY] || 0);
  renderSiteCounts(state[SITE_COUNTS_KEY] || {});
  document.getElementById('toggleState').textContent = 'Protection locked on';
}

async function clearAll() {
  await chrome.storage.local.set({
    [LOG_KEY]: [],
    [TOTAL_BLOCKED_KEY]: 0,
    [SITE_COUNTS_KEY]: {},
  });
  await chrome.action.setBadgeText({ text: '' }).catch(() => {});
  renderLog([]);
  renderStats(0);
  renderSiteCounts({});
}

document.getElementById('clearBtn').addEventListener('click', () => {
  clearAll().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[LOG_KEY]) renderLog(changes[LOG_KEY].newValue || []);
  if (changes[TOTAL_BLOCKED_KEY]) renderStats(changes[TOTAL_BLOCKED_KEY].newValue || 0);
  if (changes[SITE_COUNTS_KEY]) renderSiteCounts(changes[SITE_COUNTS_KEY].newValue || {});
});

loadActiveSite().catch(() => {});
loadLog().catch(() => {});
