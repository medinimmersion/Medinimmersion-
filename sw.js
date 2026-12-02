// sw.js — Service worker Médin'Immersion
// Rôle : recevoir les notifications push envoyées par le serveur (ex: appel Zoom
// du professeur) et les afficher, même si le site n'est pas ouvert.

const ICON = 'https://pub-629428d185ca4960a0a73c850d32294b.r2.dev/company_83078/images/933a6647-1e04-4982-bc9f-b6d67608ce89.png';

self.addEventListener('install', () => {
  self.skipWaiting();
});

// Gestionnaire minimal exigé par Chrome pour proposer l'installation de l'application :
// il laisse passer toutes les requêtes vers le réseau, sans cache.
self.addEventListener('fetch', () => {});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}

  const title = data.title || "Médin'Immersion";
  const isCall = !!data.ring;
  const options = {
    body: data.body || 'Vous avez une notification.',
    icon: ICON,
    badge: ICON,
    tag: isCall && data.callId ? 'medin-call-' + data.callId + '-' + Date.now() : 'medin-call',
    renotify: true,
    requireInteraction: true,
    vibrate: isCall ? [500, 200, 500, 200, 500, 200, 500, 200, 800] : [200, 100, 200, 100, 200, 100, 400],
    data: { url: data.url || '/espace-eleve', callId: data.callId || null }
  };

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Si la page de l'élève est déjà visible, elle affiche elle-même l'appel
      // (écran plein + sonnerie) : on la prévient et on évite une notification en double.
      if (isCall) {
        const visible = clientList.filter((c) => c.url.includes('espace-eleve') && c.visibilityState === 'visible');
        if (visible.length) {
          visible.forEach((c) => c.postMessage({ type: 'incoming-call' }));
          return;
        }
      }
      return self.registration.showNotification(title, options).then(() => {
        // Chaque rappel a son propre repère (donc il resonne, y compris sur iPhone) :
        // on retire les anciens rappels du même appel pour n'en garder qu'un d'affiché.
        if (!isCall || !data.callId) return;
        return self.registration.getNotifications().then((list) => {
          list.forEach((n) => {
            if (n.data && n.data.callId === data.callId && n.tag !== options.tag) n.close();
          });
        }).catch(() => {});
      });
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/espace-eleve';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes('espace-eleve') && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
