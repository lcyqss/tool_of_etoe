/* eToe PWA Service Worker：缓存应用壳，离线时仍能打开网页并显示上次同步的数据 */
const CACHE = "etoe-shell-v2";
const CORE = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

async function precache() {
  const cache = await caches.open(CACHE);
  for (const url of CORE) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) continue;
    await cache.put(url, res.clone());
    // 从 index.html 里提取本次构建的 /assets/* 文件并一起预缓存，
    // 保证首次安装后立刻断网也能打开完整页面
    if (url === "/") {
      const html = await res.text();
      const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      await Promise.all(
        assets.map(async (asset) => {
          try {
            const r = await fetch(asset, { cache: "no-cache" });
            if (r.ok) await cache.put(asset, r);
          } catch {
            /* 单个资源失败不阻塞安装 */
          }
        }),
      );
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API、下载二进制和实时流永远走网络，不缓存
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/download/") ||
    url.pathname.startsWith("/ws")
  ) {
    return;
  }

  // 页面导航：网络优先，失败回退缓存的壳（离线打开）
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put("/", copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = (await caches.match("/")) || (await caches.match("/index.html"));
          return cached || Response.error();
        }),
    );
    return;
  }

  // 静态资源（打包哈希文件、manifest、图标）：缓存优先，后台更新
  if (url.pathname.startsWith("/assets/") || CORE.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const network = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((cache) => cache.put(req, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || network;
      }),
    );
  }
});
