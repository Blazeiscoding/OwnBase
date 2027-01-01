// Shows the notifications a page is not allowed to make itself (Android's
// Chrome throws from a page's `new Notification`), and hands a click on one
// back to the page, which knows what it was about. The page's side is
// packages/ui/src/lib/workerNotifications.ts, and
// packages/ui/test/notificationWorker.test.ts checks this file.
//
// It also shows what the server pushes while no page of the app is open
// (packages/server/src/push/). A click on one of those opens the message.
//
// It handles no fetches: the app works the same with it or without it.
self.addEventListener("install", function () {
  // A new copy takes over at once; it has nothing to hand over.
  self.skipWaiting();
});

// PAGE_ID and the message link from packages/protocol/src/pageLinks.ts, which
// this script cannot import. notificationWorker.test.ts holds them together.
var TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
function isToken(value) {
  return typeof value === "string" && TOKEN.test(value);
}

self.addEventListener("push", function (event) {
  var data = {};
  try {
    data = (event.data && event.data.json()) || {};
  } catch (error) {
    data = {};
  }
  var link =
    isToken(data.channelId) && isToken(data.messageId)
      ? self.registration.scope + "#/c/" + data.channelId + "/m/" + data.messageId
      : self.registration.scope;
  // Which message it tells of, so a page of the app can close it once that
  // message is read, here or on another device
  // (packages/ui/src/lib/workerNotifications.ts reads it back).
  var about =
    isToken(data.channelId) &&
    Number.isSafeInteger(data.seq) &&
    (data.threadRootId === null || isToken(data.threadRootId)) &&
    typeof data.broadcast === "boolean"
      ? [
          {
            channelId: data.channelId,
            seq: data.seq,
            threadRootId: data.threadRootId,
            broadcast: data.broadcast,
          },
        ]
      : undefined;
  var tag = typeof data.tag === "string" ? data.tag : undefined;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (pages) {
      // Someone with the app in front sees the message there, or its page
      // notifies as it does for every message.
      for (var i = 0; i < pages.length; i++) if (pages[i].focused) return;
      return self.registration.showNotification(String(data.title || "OwnBase"), {
        body: String(data.body || ""),
        // A newer push about the same conversation replaces the older one,
        // and still sounds.
        tag: tag,
        renotify: tag !== undefined,
        data: about ? { link: link, about: about } : { link: link },
      });
    }),
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var data = event.notification.data || {};
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (pages) {
      if (typeof data.link === "string") {
        // A push: the page used last opens the message, or a new one does.
        if (pages.length === 0) return self.clients.openWindow(data.link);
        pages[0].postMessage({ type: "ownbase:open-link", link: data.link });
        return pages[0].focus();
      }
      // The page that showed it is gone: open the app instead.
      if (pages.length === 0) return self.clients.openWindow(self.registration.scope);
      // Each page hears it, and only the one that showed it answers. The page
      // used last comes first.
      for (var i = 0; i < pages.length; i++) {
        pages[i].postMessage({ type: "ownbase:notification-click", click: data.click });
      }
      return pages[0].focus();
    }),
  );
});
