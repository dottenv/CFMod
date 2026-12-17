// UI Notification Panel for CRMfix broadcasts
// Shows broadcast notifications in the CRMfix UI (bottom-right corner)

(function() {
  // Container for notifications
  let container = document.createElement('div');
  container.id = 'crmfix-broadcast-notifications';
  container.style.position = 'fixed';
  container.style.bottom = '20px';
  container.style.right = '20px';
  container.style.zIndex = '9999';
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.gap = '10px';
  container.style.maxWidth = '350px';
  document.body.appendChild(container);

  // Listen for broadcast notifications from background script
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'SHOW_BROADCAST_NOTIFICATION') {
      showBroadcastNotification(message.broadcast);
      sendResponse({ ok: true });
    }
    // Advert-ветка: ядро и UI рекламок живут в adverts.js. Сообщение просто
    // передаёт данные сервера; никаких запросов из контент-скрипта нет.
    if (message.type === 'SHOW_REMOTE_ADVERT') {
      showRemoteAdvert(message.broadcast).then((ok) => sendResponse({ ok: Boolean(ok) }));
    }
    return true; // Keep channel open for async response
  });

  function showRemoteAdvert(broadcast, attempt) {
    const ui = window.__cfAdvertsUI;
    if (ui && typeof ui.showRemoteAdvert === 'function') {
      return Promise.resolve(ui.showRemoteAdvert(broadcast)).catch(() => false);
    }
    // Контент-скрипты могут выполниться в разном порядке: ждём готовности UI.
    if ((attempt || 0) >= 6) return Promise.resolve(false);
    return new Promise((resolve) => {
      setTimeout(() => resolve(showRemoteAdvert(broadcast, (attempt || 0) + 1)), 250);
    });
  }

  function showBroadcastNotification(broadcast) {
    const notification = document.createElement('div');
    notification.className = 'crmfix-broadcast-notification';
    notification.style.background = '#fff';
    notification.style.border = '1px solid #dee2e6';
    notification.style.borderRadius = '4px';
    notification.style.boxShadow = '0 2px 6px rgba(0,0,0,0.15)';
    notification.style.padding = '15px';
    notification.style.display = 'flex';
    notification.style.flexDirection = 'column';
    notification.style.gap = '10px';
    notification.style.animation =
      'cf-panel-slide-in var(--cf-motion-slow, 360ms) var(--cf-ease-out, cubic-bezier(.22,1,.36,1)) both';
    notification.style.fontSize = '14px';

    // Title
    const title = document.createElement('h4');
    title.style.margin = '0';
    title.style.fontSize = '16px';
    title.style.fontWeight = '600';
    title.textContent = broadcast.title || 'CFMod: рассылка';
    notification.appendChild(title);

    // Message
    const message = document.createElement('p');
    message.style.margin = '0';
    message.style.lineHeight = '1.4';
    message.textContent = broadcast.message || 'Новая рассылка';
    notification.appendChild(message);

    // Actions
    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '8px';
    actions.style.alignItems = 'center';

    // URL button
    if (broadcast.url) {
      const urlBtn = document.createElement('button');
      urlBtn.textContent = 'Перейти';
      urlBtn.style.padding = '6px 12px';
      urlBtn.style.background = '#0d6efd';
      urlBtn.style.color = '#fff';
      urlBtn.style.border = 'none';
      urlBtn.style.borderRadius = '4px';
      urlBtn.style.cursor = 'pointer';
      urlBtn.style.fontSize = '13px';
      urlBtn.onclick = () => {
        chrome.tabs.create({ url: broadcast.url });
        closeNotification(notification);
      };
      actions.appendChild(urlBtn);
    }

    // Close button
    const closeBtn = document.createElement('button');
    closeBtn.textContent = 'Закрыть';
    closeBtn.style.padding = '6px 12px';
    closeBtn.style.background = '#f8f9fa';
    closeBtn.style.color = '#212529';
    closeBtn.style.border = '1px solid #dee2e6';
    closeBtn.style.borderRadius = '4px';
    closeBtn.style.cursor = 'pointer';
    closeBtn.style.fontSize = '13px';
    closeBtn.onclick = () => closeNotification(notification);
    actions.appendChild(closeBtn);

    notification.appendChild(actions);

    // Add to container
    container.appendChild(notification);

    // Auto-remove after 10 seconds
    setTimeout(() => {
      closeNotification(notification);
    }, 10000);
  }

  function closeNotification(notification) {
    notification.style.animation =
      'cf-panel-slide-out var(--cf-motion-base, 260ms) var(--cf-ease-out, cubic-bezier(.22,1,.36,1)) both';
    setTimeout(() => {
      notification.remove();
    }, 300);
  }

  // Add CSS animations
  const style = document.createElement('style');
  style.textContent = `
    @keyframes cf-panel-slide-in {
      from { transform: translateX(100%); opacity: 0; }
      to { transform: translateX(0); opacity: 1; }
    }
    @keyframes cf-panel-slide-out {
      from { transform: translateX(0); opacity: 1; }
      to { transform: translateX(100%); opacity: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .crmfix-broadcast-notification {
        animation: none !important;
        transition: none !important;
      }
    }
  `;
  document.head.appendChild(style);
})();