/**
 * Isolated world: relays probe signals from the main-world patch to the service worker.
 * Filters self-references to this extension to avoid feedback loops.
 */
(function trackPrivacyIsolatedBridge() {
  if (globalThis.__TRACKPRIVACY_BRIDGE__) return;
  globalThis.__TRACKPRIVACY_BRIDGE__ = true;

  const MSG_CHANNEL = "__TRACKPRIVACY_PROBE__";
  const MSG_VERSION = 1;
  const selfId = chrome.runtime.id;
  const MAX_STACK_LEN = 12000;

  globalThis.addEventListener("message", (event) => {
    if (event.source !== globalThis) return;
    const d = event.data;
    if (!d || d.channel !== MSG_CHANNEL || d.v !== MSG_VERSION) return;
    if (typeof d.probeUrl !== "string") return;

    const probeUrl = d.probeUrl.slice(0, 4096);
    try {
      const u = new URL(probeUrl);
      if (u.protocol !== "chrome-extension:") return;
      if (u.hostname === selfId) return;
    } catch (_) {
      return;
    }

    const payload = {
      type: "PROBE_DETECTED",
      probeUrl,
      stack: typeof d.stack === "string" ? d.stack.slice(0, MAX_STACK_LEN) : "",
      pageUrl: globalThis.location.href.slice(0, 4096),
      isTopFrame: globalThis === globalThis.top,
    };

    chrome.runtime.sendMessage(payload).catch(() => {
      /* popup closed or SW restarting */
    });
  });
})();
