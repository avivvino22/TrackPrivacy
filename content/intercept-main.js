/**
 * Main world @ document_start — blocks and reports navigations to other extensions'
 * chrome-extension:// URLs. Chrome hides these cross-extension requests from webRequest;
 * in-page hooks are the reliable layer.
 *
 * Covers common fingerprinting vectors: fetch/XHR/Request, subresource attributes,
 * reflecting IDL properties, Workers, window.open, sendBeacon, Cache*, SW register,
 * WebSocket/EventSource (scheme abuse).
 *
 * Not possible to reach “100%” (timing side channels, native-only paths, locked-down
 * subframes without injection, etc.); this file maximizes practical coverage.
 */
(function trackPrivacyMainWorldPatch() {
  if (globalThis.__TRACKPRIVACY_MAIN_PATCH__) return;
  globalThis.__TRACKPRIVACY_MAIN_PATCH__ = true;

  const MSG_CHANNEL = "__TRACKPRIVACY_PROBE__";
  const MSG_VERSION = 1;
  const EXT_RE = /^chrome-extension:\/\/([^/]+)/i;
  /** Collapse duplicate signals from the same stack burst (e.g. setAttribute + IDL). */
  const DEDUP_MS = 80;
  let lastEmitUrl = "";
  let lastEmitAt = 0;

  function resolveExtensionIdFromDom() {
    try {
      const scripts = document.querySelectorAll(
        'script[src*="intercept-main"][src^="chrome-extension://"]',
      );
      for (const el of scripts) {
        const src = el.getAttribute("src");
        const m = src && src.match(EXT_RE);
        if (m) return m[1].toLowerCase();
      }
    } catch (_) {
      /* ignore */
    }
    return "";
  }

  let selfExtId = resolveExtensionIdFromDom();

  function normalizeUrl(input) {
    if (typeof input === "string") return input;
    if (input && typeof input === "object" && typeof input.url === "string")
      return input.url;
    return String(input);
  }

  function isForeignChromeExtensionProbe(url) {
    const u = normalizeUrl(url);
    if (!u.startsWith("chrome-extension://")) return false;
    const m = u.match(EXT_RE);
    if (!m) {
      return u.length > "chrome-extension://".length;
    }
    const id = m[1].toLowerCase();
    if (!selfExtId) selfExtId = resolveExtensionIdFromDom();
    if (selfExtId && id === selfExtId) return false;
    return true;
  }

  function emitProbe(probeUrl) {
    const url = String(probeUrl);
    const now = Date.now();
    if (url === lastEmitUrl && now - lastEmitAt < DEDUP_MS) return;
    lastEmitUrl = url;
    lastEmitAt = now;

    let stack = "";
    try {
      stack = new Error("trackprivacy-stack").stack || "";
    } catch (_) {
      stack = "";
    }
    try {
      globalThis.postMessage(
        {
          channel: MSG_CHANNEL,
          v: MSG_VERSION,
          probeUrl: url.slice(0, 4096),
          stack,
          t: now,
        },
        "*",
      );
    } catch (_) {
      /* ignore */
    }
  }

  function blockAndEmit(url) {
    const u = normalizeUrl(url);
    if (!isForeignChromeExtensionProbe(u)) return false;
    emitProbe(u);
    return true;
  }

  /* ---------- fetch / XHR / Request ---------- */
  const nativeFetch =
    typeof globalThis.fetch === "function"
      ? globalThis.fetch.bind(globalThis)
      : null;
  function wrapFetchLike(fn) {
    if (typeof fn !== "function") return fn;
    return new Proxy(fn, {
      apply(target, thisArg, args) {
        const input = args && args.length ? args[0] : "";
        const url =
          typeof Request !== "undefined" && input instanceof Request
            ? input.url
            : normalizeUrl(input);
        if (blockAndEmit(url)) {
          return Promise.reject(new TypeError("Failed to fetch"));
        }
        return Reflect.apply(target, thisArg, args);
      },
    });
  }

  if (nativeFetch) {
    let currentFetchImpl = nativeFetch;
    let publicFetch = wrapFetchLike(currentFetchImpl);

    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      enumerable: true,
      get() {
        return publicFetch;
      },
      set(fn) {
        if (typeof fn === "function") {
          currentFetchImpl = fn;
          publicFetch = wrapFetchLike(currentFetchImpl);
        }
      },
    });
  }

  const xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function patchedOpen(method, url) {
    if (blockAndEmit(url)) {
      throw new DOMException(
        "Access to chrome-extension URLs is not allowed from this context.",
        "SecurityError",
      );
    }
    return xhrOpen.apply(this, arguments);
  };

  if (typeof Request !== "undefined") {
    const NativeRequest = Request;
    globalThis.Request = function PatchedRequest(input, init) {
      const url = typeof input === "string" ? input : input && input.url;
      if (blockAndEmit(normalizeUrl(url))) {
        throw new TypeError(
          "Failed to construct Request: chrome-extension URL blocked.",
        );
      }
      return new NativeRequest(input, init);
    };
    globalThis.Request.prototype = NativeRequest.prototype;
    Object.defineProperty(globalThis.Request, "name", { value: "Request" });
  }

  /* ---------- DOM: setAttribute / setAttributeNS ---------- */
  const ATTR_NAMES = new Set(["src", "href", "data", "poster", "xlink:href"]);

  const elSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function setAttributePatched(name, value) {
    const n = String(name).toLowerCase();
    if (ATTR_NAMES.has(n) && blockAndEmit(String(value))) return;
    return elSetAttribute.call(this, name, value);
  };

  const elSetAttributeNS = Element.prototype.setAttributeNS;
  Element.prototype.setAttributeNS = function setAttributeNSPatched(
    ns,
    qualifiedName,
    value,
  ) {
    const q = String(qualifiedName).toLowerCase();
    if (
      (q === "href" || q === "xlink:href" || q === "src") &&
      blockAndEmit(String(value))
    )
      return;
    return elSetAttributeNS.call(this, ns, qualifiedName, value);
  };

  /* ---------- Reflecting IDL (img.src, link.href, iframe.src, …) ---------- */
  function patchIDL(proto, prop) {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || typeof d.set !== "function") return;
    Object.defineProperty(proto, prop, {
      configurable: d.configurable,
      enumerable: d.enumerable,
      get: d.get,
      set(value) {
        if (blockAndEmit(String(value))) return;
        d.set.call(this, value);
      },
    });
  }

  const tagPatches = [
    [
      typeof HTMLImageElement !== "undefined" && HTMLImageElement.prototype,
      "src",
    ],
    [
      typeof HTMLScriptElement !== "undefined" && HTMLScriptElement.prototype,
      "src",
    ],
    [
      typeof HTMLIFrameElement !== "undefined" && HTMLIFrameElement.prototype,
      "src",
    ],
    [
      typeof HTMLFrameElement !== "undefined" && HTMLFrameElement.prototype,
      "src",
    ],
    [
      typeof HTMLEmbedElement !== "undefined" && HTMLEmbedElement.prototype,
      "src",
    ],
    [
      typeof HTMLMediaElement !== "undefined" && HTMLMediaElement.prototype,
      "src",
    ],
    [
      typeof HTMLSourceElement !== "undefined" && HTMLSourceElement.prototype,
      "src",
    ],
    [
      typeof HTMLTrackElement !== "undefined" && HTMLTrackElement.prototype,
      "src",
    ],
    [
      typeof HTMLLinkElement !== "undefined" && HTMLLinkElement.prototype,
      "href",
    ],
    [
      typeof HTMLAnchorElement !== "undefined" && HTMLAnchorElement.prototype,
      "href",
    ],
    [
      typeof HTMLAreaElement !== "undefined" && HTMLAreaElement.prototype,
      "href",
    ],
    [
      typeof HTMLBaseElement !== "undefined" && HTMLBaseElement.prototype,
      "href",
    ],
    [
      typeof HTMLObjectElement !== "undefined" && HTMLObjectElement.prototype,
      "data",
    ],
  ];
  for (let i = 0; i < tagPatches.length; i++) {
    patchIDL(tagPatches[i][0], tagPatches[i][1]);
  }

  /* ---------- window.open ---------- */
  const winOpen = globalThis.open;
  if (typeof winOpen === "function") {
    globalThis.open = function openPatched(url, target, features) {
      if (url != null && blockAndEmit(String(url))) return null;
      return winOpen.call(globalThis, url, target, features);
    };
  }

  /* ---------- navigator.sendBeacon ---------- */
  if (typeof Navigator !== "undefined" && Navigator.prototype.sendBeacon) {
    const sendBeacon = Navigator.prototype.sendBeacon;
    Navigator.prototype.sendBeacon = function sendBeaconPatched(url, data) {
      if (blockAndEmit(String(url))) return false;
      return sendBeacon.call(this, url, data);
    };
  }

  /* ---------- Worker / SharedWorker ---------- */
  function wrapWorker(ctor, name) {
    if (typeof ctor !== "function") return;
    const Original = ctor;
    const ProxyCtor = new Proxy(Original, {
      construct(target, args, newTarget) {
        if (blockAndEmit(args[0])) {
          throw new DOMException(
            "Failed to construct " + name + ": blocked chrome-extension URL.",
            "SecurityError",
          );
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      ProxyCtor.prototype = Original.prototype;
    } catch (_) {
      /* ignore */
    }
    globalThis[name] = ProxyCtor;
  }

  wrapWorker(globalThis.Worker, "Worker");
  if (typeof globalThis.SharedWorker !== "undefined") {
    wrapWorker(globalThis.SharedWorker, "SharedWorker");
  }

  /* ---------- Service worker registration ---------- */
  if (
    typeof ServiceWorkerContainer !== "undefined" &&
    ServiceWorkerContainer.prototype.register
  ) {
    const swReg = ServiceWorkerContainer.prototype.register;
    ServiceWorkerContainer.prototype.register = function registerPatched(
      scriptURL,
      options,
    ) {
      if (blockAndEmit(scriptURL)) {
        return Promise.reject(
          new DOMException(
            "chrome-extension scriptURL blocked.",
            "SecurityError",
          ),
        );
      }
      return swReg.call(this, scriptURL, options);
    };
  }

  /* ---------- Cache (Cache Storage API) ---------- */
  function requestUrlFromCacheArg(arg) {
    if (arg == null) return "";
    if (typeof Request !== "undefined" && arg instanceof Request)
      return arg.url;
    return String(arg);
  }

  function wrapCacheMethod(name) {
    if (typeof Cache === "undefined" || !Cache.prototype[name]) return;
    const orig = Cache.prototype[name];
    Cache.prototype[name] = function cacheMethodPatched() {
      const args = arguments;
      if (name === "addAll") {
        const list = Array.isArray(args[0]) ? args[0] : [];
        for (let i = 0; i < list.length; i++) {
          if (blockAndEmit(requestUrlFromCacheArg(list[i]))) {
            return Promise.reject(
              new TypeError(
                "Cache." + name + " blocked for chrome-extension URL",
              ),
            );
          }
        }
      } else {
        if (blockAndEmit(requestUrlFromCacheArg(args[0]))) {
          return Promise.reject(
            new TypeError(
              "Cache." + name + " blocked for chrome-extension URL",
            ),
          );
        }
      }
      return orig.apply(this, args);
    };
  }

  ["add", "addAll", "delete", "match", "matchAll", "put", "keys"].forEach(
    wrapCacheMethod,
  );

  /* ---------- top-level navigation (rare probe / redirect) ---------- */
  if (typeof Location !== "undefined" && Location.prototype) {
    const assign = Location.prototype.assign;
    if (typeof assign === "function") {
      Location.prototype.assign = function locationAssignPatched(url) {
        if (blockAndEmit(String(url))) return;
        return assign.call(this, url);
      };
    }
    const replace = Location.prototype.replace;
    if (typeof replace === "function") {
      Location.prototype.replace = function locationReplacePatched(url) {
        if (blockAndEmit(String(url))) return;
        return replace.call(this, url);
      };
    }
    const hrefDesc = Object.getOwnPropertyDescriptor(
      Location.prototype,
      "href",
    );
    if (hrefDesc && typeof hrefDesc.set === "function") {
      Object.defineProperty(Location.prototype, "href", {
        configurable: hrefDesc.configurable,
        enumerable: hrefDesc.enumerable,
        get: hrefDesc.get,
        set(url) {
          if (blockAndEmit(String(url))) return;
          hrefDesc.set.call(this, url);
        },
      });
    }
  }

  /* ---------- History API (URL-only probes) ---------- */
  if (typeof History !== "undefined" && History.prototype.pushState) {
    const pushState = History.prototype.pushState;
    History.prototype.pushState = function pushStatePatched(state, title, url) {
      if (url != null && blockAndEmit(String(url))) return;
      return pushState.call(this, state, title, url);
    };
    const replaceState = History.prototype.replaceState;
    History.prototype.replaceState = function replaceStatePatched(
      state,
      title,
      url,
    ) {
      if (url != null && blockAndEmit(String(url))) return;
      return replaceState.call(this, state, title, url);
    };
  }

  /* ---------- Worklets (Audio / CSS paint, etc.) ---------- */
  if (
    typeof Worklet !== "undefined" &&
    Worklet.prototype &&
    Worklet.prototype.addModule
  ) {
    const addModule = Worklet.prototype.addModule;
    Worklet.prototype.addModule = function addModulePatched(url, options) {
      if (blockAndEmit(String(url))) {
        return Promise.reject(
          new DOMException(
            "Worklet.addModule blocked for chrome-extension URL.",
            "SecurityError",
          ),
        );
      }
      return addModule.call(this, url, options);
    };
  }

  /* ---------- WebSocket / EventSource (non-http schemes) ---------- */
  if (typeof WebSocket !== "undefined") {
    const OrigWS = WebSocket;
    globalThis.WebSocket = new Proxy(OrigWS, {
      construct(target, args, newTarget) {
        if (blockAndEmit(args[0])) {
          throw new DOMException(
            "WebSocket to chrome-extension blocked.",
            "SecurityError",
          );
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      globalThis.WebSocket.prototype = OrigWS.prototype;
    } catch (_) {
      /* ignore */
    }
  }

  if (typeof EventSource !== "undefined") {
    const OrigES = EventSource;
    globalThis.EventSource = new Proxy(OrigES, {
      construct(target, args, newTarget) {
        if (blockAndEmit(args[0])) {
          throw new DOMException(
            "EventSource to chrome-extension blocked.",
            "SecurityError",
          );
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      globalThis.EventSource.prototype = OrigES.prototype;
    } catch (_) {
      /* ignore */
    }
  }
})();
