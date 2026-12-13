// Duet 서비스 워커 — 앱 창이 닫혀 있어도 푸시 알림을 받아 표시합니다.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { data = { body: event.data?.text() }; }
  const title = data.title || "Duet";
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body: data.body || "새 메시지",
      icon: "icon-512.png",
      tag: "duet-" + (data.thread || "msg"),
      renotify: true,
      data: { thread: data.thread },
    });
    try { await self.navigator.setAppBadge?.(); } catch {}
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const thread = event.notification.data?.thread;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if ("focus" in w) {
        w.postMessage({ type: "open-thread", thread });
        return w.focus();
      }
    }
    return self.clients.openWindow(thread ? `./?thread=${thread}` : "./");
  })());
});
