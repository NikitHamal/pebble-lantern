/* Cross-Origin Isolation (COI) Service Worker for GitHub Pages and static hosts.
   Injects COOP/COEP headers on same-origin responses so SharedArrayBuffer and
   multi-threaded ONNX Runtime Web WASM run when the host omits those headers. */

(() => {
  const COOP_HEADER = "same-origin";
  const COEP_HEADER = "require-corp";
  const CORP_HEADER = "same-origin";
  const RELOAD_KEY = "coiReloadedBySelf";

  if (typeof window === "undefined") {
    self.addEventListener("install", () => {
      self.skipWaiting();
    });

    self.addEventListener("activate", (event) => {
      event.waitUntil(self.clients.claim());
    });

    self.addEventListener("fetch", (event) => {
      const request = event.request;
      if (request.cache === "only-if-cached" && request.mode !== "same-origin") {
        return;
      }

      const url = new URL(request.url);
      if (url.origin !== self.location.origin) {
        return;
      }

      event.respondWith(
        fetch(request).then((response) => {
          if (response.status === 0) {
            return response;
          }

          const headers = new Headers(response.headers);
          headers.set("Cross-Origin-Opener-Policy", COOP_HEADER);
          headers.set("Cross-Origin-Embedder-Policy", COEP_HEADER);
          headers.set("Cross-Origin-Resource-Policy", CORP_HEADER);

          const body =
            response.status === 204 || response.status === 205 || response.status === 304
              ? null
              : response.body;

          return new Response(body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        })
      );
    });

    return;
  }

  const readSessionFlag = () => {
    try {
      return { available: true, value: window.sessionStorage.getItem(RELOAD_KEY) === "1" };
    } catch {
      return { available: false, value: false };
    }
  };

  const writeSessionFlag = (val) => {
    try {
      if (val) {
        window.sessionStorage.setItem(RELOAD_KEY, "1");
      } else {
        window.sessionStorage.removeItem(RELOAD_KEY);
      }
      return true;
    } catch {
      return false;
    }
  };

  if (window.crossOriginIsolated) {
    writeSessionFlag(false);
    return;
  }

  if (!window.isSecureContext || !("serviceWorker" in navigator)) {
    return;
  }

  const reloadState = readSessionFlag();
  if (!reloadState.available || reloadState.value) {
    return;
  }

  const currentScript = document.currentScript;
  const scriptSrc =
    currentScript && "src" in currentScript && currentScript.src
      ? currentScript.src
      : new URL("coi-serviceworker.js", document.baseURI).href;
  const scope = new URL("./", scriptSrc).pathname;

  let reloaded = false;
  const reloadOnce = () => {
    if (reloaded || window.crossOriginIsolated) return;
    const state = readSessionFlag();
    if (!state.available || state.value) return;
    if (!writeSessionFlag(true)) return;
    reloaded = true;
    window.location.reload();
  };

  navigator.serviceWorker.addEventListener("controllerchange", reloadOnce);

  navigator.serviceWorker
    .register(scriptSrc, { scope })
    .then((registration) => {
      if (registration.active && !navigator.serviceWorker.controller) {
        reloadOnce();
        return;
      }

      const watchWorker = (worker) => {
        if (!worker) return;
        if (worker.state === "activated") {
          reloadOnce();
          return;
        }
        worker.addEventListener("statechange", () => {
          if (worker.state === "activated") {
            reloadOnce();
          }
        });
      };

      watchWorker(registration.installing || registration.waiting);
      registration.addEventListener("updatefound", () => {
        watchWorker(registration.installing);
      });
    })
    .catch(() => {
      // Service workers disabled or blocked (e.g. private browsing); fall back to 1 thread without reloading.
    });
})();
