// LinkChat v4: 100% Browser-Only Private WhatsApp Handoff (Zero Meta, Zero Servers)
// Phone numbers and preferences stay strictly in localStorage on this device.
// Uses official wa.me deep links so messages open directly in your WhatsApp app.
(function () {
  'use strict';

  var D = null; // { getState, toast }
  var STORAGE_PREFIX = 'linkchat.waConfig_';

  function $(id) { return document.getElementById(id); }

  function roomKey() {
    var st = D ? D.getState() : {};
    return STORAGE_PREFIX + ((st && st.room) || 'general');
  }

  function loadCfg() {
    try {
      var raw = localStorage.getItem(roomKey());
      return raw ? JSON.parse(raw) : { phone: '', autoOpen: false };
    } catch (e) {
      return { phone: '', autoOpen: false };
    }
  }

  function saveCfg(cfg) {
    try {
      localStorage.setItem(roomKey(), JSON.stringify({
        phone: cfg.phone || '',
        autoOpen: !!cfg.autoOpen
      }));
    } catch (e) {}
  }

  function normalizeDigits(raw) {
    var digits = String(raw || '').replace(/[^0-9]/g, '');
    return (digits.length >= 7 && digits.length <= 15) ? digits : '';
  }

  function buildWaUrl(text, phoneDigits) {
    var encoded = encodeURIComponent(String(text || '').trim());
    return phoneDigits
      ? 'https://wa.me/' + phoneDigits + '?text=' + encoded
      : 'https://wa.me/?text=' + encoded;
  }

  function updateBadge() {
    var cfg = loadCfg();
    var badge = $('menu-whatsapp-badge');
    if (!badge) return;
    if (cfg.autoOpen) {
      badge.textContent = 'AUTO';
      badge.className = 'menu-badge-pill live';
    } else if (cfg.phone) {
      badge.textContent = 'LINKED';
      badge.className = 'menu-badge-pill live';
    } else {
      badge.textContent = 'PRIVATE';
      badge.className = 'menu-badge-pill';
    }
  }

  function renderModal() {
    var cfg = loadCfg();
    var st = D ? D.getState() : {};
    var inp = $('wa-phone-input');
    var autoChk = $('wa-auto-open-chk');
    var statusEl = $('wa-local-status');
    var clearBtn = $('wa-clear-btn');
    var errEl = $('wa-modal-error');

    if (errEl) errEl.textContent = '';
    if (inp) inp.value = cfg.phone ? '+' + cfg.phone : '';
    if (autoChk) autoChk.checked = !!cfg.autoOpen;
    if (clearBtn) clearBtn.hidden = !(cfg.phone || cfg.autoOpen);

    if (statusEl) {
      var roomLabel = '#' + ((st && st.room) || 'general');
      if (cfg.phone) {
        statusEl.textContent = 'Saved locally for ' + roomLabel + ': +' + cfg.phone + (cfg.autoOpen ? ' (Auto-open on send)' : '');
        statusEl.className = 'wa-status-pill active';
      } else {
        statusEl.textContent = 'No number saved — 1-tap share lets you pick any WhatsApp contact';
        statusEl.className = 'wa-status-pill';
      }
    }
  }

  function sendText(text, senderName) {
    var cfg = loadCfg();
    var st = D ? D.getState() : {};
    var roomLabel = (st && st.room) || 'general';
    var prefix = senderName ? ('*' + senderName + '* (LinkChat #' + roomLabel + '):\n') : '';
    var url = buildWaUrl(prefix + String(text || ''), cfg.phone);
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function onMessageSent(msg) {
    var cfg = loadCfg();
    if (!cfg.autoOpen || !msg || !msg.content) return;
    sendText(msg.content, '');
  }

  function openModal() {
    var modal = $('whatsapp-modal');
    if (!modal) return;
    renderModal();
    modal.hidden = false;
    var inp = $('wa-phone-input');
    if (inp) setTimeout(function () { inp.focus(); }, 60);
  }

  function closeModal() {
    var modal = $('whatsapp-modal');
    if (modal) modal.hidden = true;
  }

  function bindUI() {
    var form = $('wa-connect-form');
    if (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var errEl = $('wa-modal-error');
        if (errEl) errEl.textContent = '';
        var raw = ($('wa-phone-input') && $('wa-phone-input').value) || '';
        var digits = raw.trim() ? normalizeDigits(raw) : '';
        if (raw.trim() && !digits) {
          if (errEl) errEl.textContent = 'Enter a valid number with country code (e.g. +919876543210), or leave blank.';
          return;
        }
        var autoOpen = !!($('wa-auto-open-chk') && $('wa-auto-open-chk').checked);
        saveCfg({ phone: digits, autoOpen: autoOpen });
        updateBadge();
        renderModal();
        if (D && D.toast) D.toast('WhatsApp preferences saved on this device only');
        closeModal();
      });
    }

    var testBtn = $('wa-test-btn');
    if (testBtn) {
      testBtn.addEventListener('click', function () {
        var raw = ($('wa-phone-input') && $('wa-phone-input').value) || '';
        var digits = raw.trim() ? normalizeDigits(raw) : loadCfg().phone;
        var st = D ? D.getState() : {};
        var link = window.location.origin + window.location.pathname + '?room=' + encodeURIComponent((st && st.room) || 'general');
        var url = buildWaUrl('Join me on LinkChat: ' + link, digits);
        window.open(url, '_blank', 'noopener,noreferrer');
      });
    }

    var clearBtn = $('wa-clear-btn');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        try { localStorage.removeItem(roomKey()); } catch (e) {}
        updateBadge();
        renderModal();
        if (D && D.toast) D.toast('Saved WhatsApp number cleared from this device');
      });
    }

    var cancelBtn = $('wa-modal-cancel-btn');
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);

    var modal = $('whatsapp-modal');
    if (modal) {
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeModal();
      });
    }
  }

  function init(deps) {
    D = deps;
    bindUI();
    updateBadge();
  }

  window.WhatsAppBridge = {
    init: init,
    openModal: openModal,
    closeModal: closeModal,
    refreshStatus: updateBadge,
    relayOutbound: onMessageSent,
    sendText: sendText
  };
})();
