# TrackPrivacy - Extension Probe Shield

TrackPrivacy is a Chrome extension that blocks and logs `chrome-extension://` probe attempts made by websites.

These probes are commonly used for extension fingerprinting (detecting which extensions are installed). TrackPrivacy hooks into web page APIs at `document_start`, blocks cross-extension URL access attempts, and records sanitized telemetry so you can inspect what was blocked.

## Why This Exists

Web pages can attempt to identify users by probing known extension IDs and web-accessible resources. Even partial detection can be used as a fingerprinting signal.

TrackPrivacy reduces this surface by:

- intercepting common probe vectors in the page's main world
- blocking foreign `chrome-extension://<id>/...` targets
- logging detections with minimal, privacy-conscious metadata

## Features

- Blocks probe attempts across multiple vectors:
  - `fetch`, `XMLHttpRequest`, `Request`
  - URL-bearing DOM attributes and IDL properties (`src`, `href`, `data`, etc.)
  - `window.open`, `navigator.sendBeacon`
  - `Worker`, `SharedWorker`, `Worklet.addModule`
  - Service worker registration
  - Cache Storage API (`add`, `addAll`, `put`, `match`, and more)
  - Navigation/history URL setters (`location.assign`, `replace`, `href`, `pushState`, `replaceState`)
  - `WebSocket` and `EventSource` scheme abuse
- Deduplicates bursty signals to reduce noisy logs.
- Keeps a global badge counter of blocked attempts.
- Shows per-site counts and detailed detection log in popup UI.
- Includes a local proof-of-concept demo page for validation.

## Project Structure

- `manifest.json` - MV3 manifest and content script wiring
- `background.js` - service worker; validates events, rate-limits, stores counters/logs, updates badge
- `content/intercept-main.js` - main-world interception and blocking logic
- `content/isolated-bridge.js` - isolated-world relay from page context to extension runtime
- `popup/popup.html` - popup UI
- `popup/popup.js` - popup state rendering and clear action
- `popup/popup.css` - popup styling
- `poc/extension-fingerprint-demo.html` - test page that simulates extension probing

## Install (Developer Mode)

1. Clone or download this repository.
2. Open Chrome and go to `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select this project folder.
5. Pin the extension if you want quick access to the popup.

## How To Use

1. Browse normally.
2. Open the TrackPrivacy popup.
3. Review:
   - **Total blocked attempts**
   - **Blocked websites**
   - **Detection log** (time, site, initiator script, probe URL)
4. Use **Clear logs & counts** to reset local extension data.

## Test With The Included POC

Serve the repository over HTTP (recommended):

```bash
python3 -m http.server 8765
```

Then open:

`http://127.0.0.1:8765/poc/extension-fingerprint-demo.html`

Click **Run probe scan**.

- Without protection, some probe URLs may return HTTP OK.
- With TrackPrivacy active on that origin, blocked probes should trend toward zero successful hits (depending on path validity and browser state).

## Privacy Notes

TrackPrivacy stores data in `chrome.storage.local` only:

- rolling probe log (capped)
- total blocked count
- per-site blocked counts

Stored values are sanitized:

- page URL is reduced to origin (`scheme://host[:port]/`)
- probe URL keeps only extension host + path
- initiator script is extracted from stack and truncated

No remote telemetry or external upload is implemented.

## Limitations

No browser extension can guarantee perfect coverage. Known constraints include:

- timing side channels
- contexts where script injection is unavailable
- browser/platform behaviors outside patched APIs

This project focuses on practical, high-impact interception coverage.

## Permissions

- `storage` - persist counters and log entries
- `activeTab` - read current active tab URL for popup "current site" stats
- host permissions `http://*/*`, `https://*/*` - run content scripts on web pages
- optional host permission `file:///*` - optional local-file coverage

## License

Add your preferred license in this repository (for example MIT) and update this section accordingly.
