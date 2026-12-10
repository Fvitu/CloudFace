// CloudFace local-only preview Service Worker.
// Serves decrypted in-memory Blobs on /__cloudface_preview/<id>/<filename>
// with Content-Disposition: inline so "New Tab" and "Save As" keep the original filename.
// Never sends decrypted bytes over the network.

const PREVIEW_PREFIX = "/__cloudface_preview/";
const DOWNLOAD_PREFIX = "/__cloudface_download/";
const MAX_ENTRIES = 12;
const TTL_MS = 15 * 60 * 1000;

/** @type {Map<string, { blob: Blob; mime: string; fileName: string; createdAt: number }>} */
const previews = new Map();
/** @type {Map<string, Array<(entry: { blob: Blob; mime: string; fileName: string; createdAt: number }) => void>>} */
const waiters = new Map();
/** @type {Map<string, { port: MessagePort; fileName: string; size: number; mime: string; createdAt: number }>} */
const downloads = new Map();

function pruneOld() {
  const now = Date.now();
  for (const [id, entry] of previews) {
    if (now - entry.createdAt > TTL_MS || previews.size > MAX_ENTRIES) {
      previews.delete(id);
    }
  }
}

function buildContentDisposition(fileName, dispositionType = "inline") {
  const asciiFallback =
    fileName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_") || "archivo";
  const encoded = encodeURIComponent(fileName).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      typeof caches !== "undefined"
        ? caches
            .keys()
            .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        : Promise.resolve(),
    ])
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data) return;
  if (data.type === "PURGE_PREVIEWS") {
    previews.clear();
    waiters.clear();
    return;
  }
  if (data.type === "REGISTER_STREAM_DOWNLOAD" && data.id && event.ports && event.ports[0]) {
    downloads.set(data.id, {
      port: event.ports[0],
      fileName: data.fileName || "archivo",
      size: typeof data.size === "number" ? data.size : 0,
      mime: data.mime || "application/octet-stream",
      createdAt: Date.now(),
    });
    return;
  }
  if (data.type !== "REGISTER_PREVIEW" || !data.id || !data.bytes) {
    return;
  }

  const entry = {
    blob: new Blob([data.bytes], {
      type: data.mime || "application/octet-stream",
    }),
    mime: data.mime || "application/octet-stream",
    fileName: data.fileName || "archivo",
    createdAt: Date.now(),
  };

  previews.set(data.id, entry);
  pruneOld();

  const pending = waiters.get(data.id);
  if (pending) {
    waiters.delete(data.id);
    for (const resolve of pending) {
      resolve(entry);
    }
  }
});

function waitForEntry(id, timeoutMs = 1500) {
  const existing = previews.get(id);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const list = waiters.get(id);
      if (list) {
        const next = list.filter((fn) => fn !== onReady);
        if (next.length) waiters.set(id, next);
        else waiters.delete(id);
      }
      resolve(null);
    }, timeoutMs);

    const onReady = (entry) => {
      clearTimeout(timer);
      resolve(entry);
    };

    const list = waiters.get(id) || [];
    list.push(onReady);
    waiters.set(id, list);
  });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  if (url.pathname.startsWith(DOWNLOAD_PREFIX)) {
    const rest = url.pathname.slice(DOWNLOAD_PREFIX.length);
    const slashIdx = rest.indexOf("/");
    const id = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    const entry = downloads.get(id);
    if (!entry) {
      event.respondWith(
        new Response("Descarga expirada o no encontrada.", {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        })
      );
      return;
    }
    downloads.delete(id);

    const stream = new ReadableStream({
      start(controller) {
        entry.port.onmessage = (msgEvent) => {
          const msg = msgEvent.data;
          if (!msg) return;
          if (msg.type === "chunk" && msg.bytes) {
            controller.enqueue(new Uint8Array(msg.bytes));
          } else if (msg.type === "end") {
            controller.close();
            entry.port.close();
          } else if (msg.type === "error") {
            controller.error(new Error(msg.message || "Error de descarga."));
            entry.port.close();
          }
        };
      },
      pull() {
        entry.port.postMessage({ type: "pull" });
      },
      cancel() {
        entry.port.postMessage({ type: "cancel" });
        entry.port.close();
      },
    });

    const headers = new Headers({
      "Content-Type": entry.mime,
      "Content-Disposition": buildContentDisposition(entry.fileName, "attachment"),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    });
    if (entry.size > 0) {
      headers.set("Content-Length", String(entry.size));
    }

    event.respondWith(new Response(stream, { status: 200, headers }));
    return;
  }

  if (!url.pathname.startsWith(PREVIEW_PREFIX)) {
    return;
  }

  const rest = url.pathname.slice(PREVIEW_PREFIX.length);
  const slashIdx = rest.indexOf("/");
  const id = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;

  event.respondWith(
    (async () => {
      const entry = await waitForEntry(id);
      if (!entry) {
        return new Response("Vista previa expirada o no encontrada.", {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      const lowerMime = String(entry.mime || "").toLowerCase();
      const isActiveExecutable =
        lowerMime.includes("html") ||
        lowerMime.includes("svg") ||
        lowerMime.includes("xml") ||
        lowerMime.includes("javascript");

      const contentType = isActiveExecutable
        ? "text/plain; charset=utf-8"
        : entry.mime;

      return new Response(entry.blob, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(entry.blob.size),
          "Content-Disposition": buildContentDisposition(entry.fileName),
          "Content-Security-Policy":
            "default-src 'none'; sandbox; style-src 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:;",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    })()
  );
});
