/**
 * Service worker: persist probe log, maintain global badge + counters.
 */

const LOG_KEY = "probeLog";
const TOTAL_BLOCKED_KEY = "totalBlockedCount";
const SITE_COUNTS_KEY = "blockedSiteCounts";
const MAX_LOG = 250;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 120;
const rateBuckets = new Map();
const ALLOWED_PAGE_PROTOCOLS = new Set(["http:", "https:", "file:"]);

function hostFromUrl(url) {
  try {
    return new URL(url).hostname;
  } catch (_) {
    return "";
  }
}

function sanitizePageUrl(url) {
  try {
    const u = new URL(String(url || ""));
    if (!ALLOWED_PAGE_PROTOCOLS.has(u.protocol)) return "";
    // Avoid persisting full path/query fragments that may contain sensitive data.
    return u.origin + "/";
  } catch (_) {
    return "";
  }
}

function sanitizeProbeUrl(url) {
  try {
    const u = new URL(String(url || ""));
    if (u.protocol !== "chrome-extension:") return "";
    return `chrome-extension://${u.hostname}${u.pathname}`.slice(0, 4096);
  } catch (_) {
    return "";
  }
}

function extractInitiatorScript(stack) {
  if (!stack || typeof stack !== "string") return "";
  const lines = stack.split("\n");
  for (const line of lines) {
    const m = line.match(/(https?:\/\/[^\s)]+|blob:[^\s)]+|file:\/\/[^\s)]+)/);
    if (m) {
      let u = m[1];
      u = u.replace(/:\d+:\d+(\)?$)?/, "");
      try {
        const parsed = new URL(u);
        return `${parsed.origin}${parsed.pathname}`.slice(0, 2048);
      } catch (_) {
        return "";
      }
    }
  }
  return "";
}

function isValidSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id || !sender.tab) return false;
  const senderUrl = sender.url || sender.tab.url || "";
  return Boolean(sanitizePageUrl(senderUrl));
}

function isValidProbeMessage(message) {
  if (!message || message.type !== "PROBE_DETECTED") return false;
  if (
    typeof message.probeUrl !== "string" ||
    typeof message.pageUrl !== "string"
  )
    return false;
  return true;
}

function allowRate(tabId) {
  if (tabId == null) return true;
  const now = Date.now();
  let b = rateBuckets.get(tabId);
  if (!b || now - b.start > RATE_WINDOW_MS) {
    b = { start: now, n: 0 };
    rateBuckets.set(tabId, b);
  }
  b.n += 1;
  return b.n <= RATE_MAX;
}

async function incrementBadge() {
  const { [TOTAL_BLOCKED_KEY]: total = 0 } =
    await chrome.storage.local.get(TOTAL_BLOCKED_KEY);
  const label = total > 99 ? "99+" : String(total || "");
  await chrome.action.setBadgeText({ text: label === "0" ? "" : label });
  await chrome.action.setBadgeBackgroundColor({ color: "#B00020" });
}

async function appendLog(entry) {
  const { [LOG_KEY]: existing = [] } = await chrome.storage.local.get(LOG_KEY);
  const next = [entry, ...existing].slice(0, MAX_LOG);
  await chrome.storage.local.set({ [LOG_KEY]: next });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isValidProbeMessage(message) || !isValidSender(sender)) return false;

  (async () => {
    const tabId = sender.tab && sender.tab.id;
    if (!allowRate(tabId)) {
      sendResponse({ ok: false, rateLimited: true });
      return;
    }
    const pageUrl = sanitizePageUrl(
      message.pageUrl || (sender.tab && sender.tab.url) || "",
    );
    const probeUrl = sanitizeProbeUrl(message.probeUrl);
    if (!pageUrl || !probeUrl) {
      sendResponse({ ok: false, invalidPayload: true });
      return;
    }
    const entry = {
      ts: Date.now(),
      tabId,
      pageHost: hostFromUrl(pageUrl),
      pageUrl,
      probeUrl,
      initiatorScript: extractInitiatorScript(message.stack),
      isTopFrame: Boolean(message.isTopFrame),
    };

    const {
      [TOTAL_BLOCKED_KEY]: existingTotal = 0,
      [SITE_COUNTS_KEY]: existingSites = {},
    } = await chrome.storage.local.get([TOTAL_BLOCKED_KEY, SITE_COUNTS_KEY]);
    const hostKey = entry.pageHost || "(unknown)";
    const siteCounts = {
      ...existingSites,
      [hostKey]: (Number(existingSites[hostKey]) || 0) + 1,
    };
    const nextTotal = Math.max(0, Number(existingTotal) + 1);

    await appendLog(entry);
    await chrome.storage.local.set({
      [TOTAL_BLOCKED_KEY]: nextTotal,
      [SITE_COUNTS_KEY]: siteCounts,
    });
    await incrementBadge();
    sendResponse({ ok: true });
  })();

  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  rateBuckets.delete(tabId);
});

chrome.action.setBadgeBackgroundColor({ color: "#B00020" }).catch(() => {});

async function syncBadgeFromStorage() {
  const { [TOTAL_BLOCKED_KEY]: total = 0 } =
    await chrome.storage.local.get(TOTAL_BLOCKED_KEY);
  const text = total > 99 ? "99+" : total > 0 ? String(total) : "";
  await chrome.action.setBadgeText({ text });
}

chrome.runtime.onInstalled.addListener(async () => {
  await syncBadgeFromStorage();
});

chrome.runtime.onStartup.addListener(() => {
  syncBadgeFromStorage().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[TOTAL_BLOCKED_KEY]) {
    syncBadgeFromStorage().catch(() => {});
  }
});
