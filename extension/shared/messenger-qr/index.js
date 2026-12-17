/*
 * index.js — pure helper layer for the messenger-pairing QR.
 * Classic script, no imports. Exposes window.__cfMessengerQr only.
 * No extension APIs, no network calls, no timers, no DOM mutation.
 */
(function () {
  'use strict';

  var MARKERS = [
    'авторизация в мессенджере',
    'ожидаем сканирование qr-кода клиентом'
  ];
  var SELECTORS = [
    '[role="dialog"]',
    '[class*="dialog-content"]',
    '[class*="modal-confirm-content"]'
  ];

  function buildPayload(scCode) {
    var code = String(scCode == null ? '' : scCode).trim();
    if (!/^\d{1,6}$/.test(code)) return null;
    return 'https://pedant.ru/checkout?ServiceCenterCode=' + code;
  }

  function renderQrDataUrl(payload, options) {
    try {
      var target = typeof window !== 'undefined' ? window :
        (typeof globalThis !== 'undefined' ? globalThis : null);
      var encoder = target && target.__cfQrEncoder;
      if (!encoder || typeof encoder.encode !== 'function' ||
          typeof encoder.toSvgDataUrl !== 'function') return '';

      var matrix = encoder.encode(String(payload == null ? '' : payload), { ecc: 'M' });
      if (!matrix || !matrix.length) return '';

      var size = Number(options && options.size);
      if (!isFinite(size) || size <= 0) size = 256;
      return String(encoder.toSvgDataUrl(matrix, { size: size, margin: 0 }));
    } catch (err) {
      return '';
    }
  }

  function isQrDialog(root) {
    try {
      if (!root || typeof root !== 'object') return false;
      var doc = root.nodeType === 9 ? root : root.ownerDocument;
      // Never treat the whole page as the target dialog.
      if (root.nodeType === 9 || (doc && (root === doc.body || root === doc.documentElement))) {
        return false;
      }
      var text = typeof root.textContent === 'string' ? root.textContent :
        (typeof root.innerText === 'string' ? root.innerText : '');
      if (!text) return false;
      var lower = text.toLowerCase();
      for (var i = 0; i < MARKERS.length; i++) {
        if (lower.indexOf(MARKERS[i]) >= 0) return true;
      }
      return false;
    } catch (err) {
      return false;
    }
  }

  function matchesSelector(node, selector) {
    try {
      if (typeof node.matches === 'function') return node.matches(selector);
      if (typeof node.matchesSelector === 'function') return node.matchesSelector(selector);
    } catch (err) {
      return false;
    }
    return false;
  }

  function findDialogContainer(root) {
    try {
      if (!root || typeof root.querySelectorAll !== 'function') return null;
      for (var s = 0; s < SELECTORS.length; s++) {
        var list = root.querySelectorAll(SELECTORS[s]);
        for (var i = 0; list && i < list.length; i++) {
          if (isQrDialog(list[i])) return list[i];
        }
      }
      // Also accept the case where the caller passes the dialog element itself.
      for (var k = 0; k < SELECTORS.length; k++) {
        if (matchesSelector(root, SELECTORS[k]) && isQrDialog(root)) return root;
      }
      return null;
    } catch (err) {
      return null;
    }
  }

  var api = {
    buildPayload: buildPayload,
    renderQrDataUrl: renderQrDataUrl,
    isQrDialog: isQrDialog,
    findDialogContainer: findDialogContainer
  };
  var target = typeof window !== 'undefined' ? window :
    (typeof globalThis !== 'undefined' ? globalThis : null);
  if (target) target.__cfMessengerQr = api;
}());
