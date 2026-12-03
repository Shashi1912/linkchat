// LinkChat v4: Two-Way WhatsApp Bridge Client
// Manages linking a user's WhatsApp number to the current room and relaying
// outbound messages through the `whatsapp-bridge` Supabase Edge Function.
(function () {
  'use strict';

  var D = null; // { sb, getState, toast }
  var myLink = null;
  var roomBridgeCount = 0;

  function $(id) { return document.getElementById(id); }
  function getSb() { return D && (typeof D.sb === 'function' ? D.sb() : D.sb); }

  function normalizePhone(raw) {
    var s = String(raw || '').trim().replace(/[\s\-().]/g, '');
    if (s && s[0] !== '+') s = '+' + s;
    return /^\+[1-9][0-9]{6,14}$/.test(s) ? s : '';
  }

  function updateBadge() {
    var badge = $('menu-whatsapp-badge');
    if (badge) {
      if (myLink && myLink.enabled) {
        badge.textContent = 'LIVE';
        badge.className = 'menu-badge-pill live';
      } else if (roomBridgeCount > 0) {
        badge.textContent = roomBridgeCount + ' WA';
        badge.className = 'menu-badge-pill';
      } else {
        badge.textContent = 'OFF';
        badge.className = 'menu-badge-pill';
      }
    }
  }

  function renderModal() {
    var st = D ? D.getState() : {};
    var setupView = $('wa-setup-view');
    var activeView = $('wa-active-view');
    var e2eeWarn = $('wa-e2ee-warning');
    var errEl = $('wa-modal-error');
    if (errEl) errEl.textContent = '';

    if (e2eeWarn) {
      e2eeWarn.hidden = !(st && st.cryptoKey);
    }

    var bizNum = (window.LINKCHAT_CONFIG && window.LINKCHAT_CONFIG.WHATSAPP_BUSINESS_NUMBER) || '';
    var optInBtn = $('wa-optin-link');
    if (optInBtn) {
      if (bizNum) {
        var cleanBiz = String(bizNum).replace(/[^0-9]/g, '');
        var hello = encodeURIComponent('Hi LinkChat! Connect me to #' + (st.room || 'general'));
        optInBtn.href = 'https://wa.me/' + cleanBiz + '?text=' + hello;
        optInBtn.hidden = false;
      } else {
        optInBtn.hidden = true;
      }
    }

    if (myLink) {
      if (setupView) setupView.hidden = true;
      if (activeView) activeView.hidden = false;
      if ($('wa-linked-phone')) $('wa-linked-phone').textContent = myLink.phone_e164;
      if ($('wa-linked-room')) $('wa-linked-room').textContent = '#' + (st.room || 'general');
      if ($('wa-room-count')) {
        $('wa-room-count').textContent = roomBridgeCount + (roomBridgeCount === 1 ? ' person' : ' people') + ' linked in this room';
      }
      var toggleBtn = $('wa-toggle-btn');
      if (toggleBtn) {
        toggleBtn.textContent = myLink.enabled ? 'Pause Sync' : 'Resume Sync';
      }
      var statusPill = $('wa-pipeline-status');
      if (statusPill) {
        statusPill.textContent = myLink.enabled ? 'Two-Way Pipeline Active' : 'Pipeline Paused';
        statusPill.className = myLink.enabled ? 'wa-status-pill active' : 'wa-status-pill paused';
      }
    } else {
      if (setupView) setupView.hidden = false;
      if (activeView) activeView.hidden = true;
    }
  }

  async function refreshStatus() {
    var sb = getSb();
    if (!D || !sb) return;
    var st = D.getState();
    if (!st || !st.user || !st.room) return;

    try {
      var res = await sb
        .from('whatsapp_links')
        .select('id, room_id, phone_e164, enabled, last_inbound_at')
        .eq('room_id', st.room)
        .eq('user_id', st.user.id)
        .maybeSingle();

      myLink = (!res.error && res.data) ? res.data : null;

      var cntRes = await sb.rpc('get_whatsapp_bridge_count', { p_room_id: st.room });
      roomBridgeCount = (!cntRes.error && typeof cntRes.data === 'number') ? cntRes.data : (myLink && myLink.enabled ? 1 : 0);
    } catch (e) {
      // Table may not be migrated yet; fail silently until user opens modal.
    }

    updateBadge();
    var modal = $('whatsapp-modal');
    if (modal && !modal.hidden) renderModal();
  }

  async function connectPipeline(phoneRaw) {
    var errEl = $('wa-modal-error');
    if (errEl) errEl.textContent = '';

    var phone = normalizePhone(phoneRaw);
    if (!phone) {
      if (errEl) errEl.textContent = 'Enter a valid WhatsApp number with country code (e.g. +919876543210).';
      return;
    }

    var st = D.getState();
    if (!st || !st.user) {
      if (errEl) errEl.textContent = 'Join the room first before connecting WhatsApp.';
      return;
    }

    var btn = $('wa-connect-btn');
    if (btn) btn.disabled = true;

    try {
      var res = await getSb()
        .from('whatsapp_links')
        .upsert({
          room_id: st.room,
          user_id: st.user.id,
          display_name: st.name || 'LinkChat User',
          phone_e164: phone,
          enabled: true,
          updated_at: new Date().toISOString()
        }, { onConflict: 'room_id,user_id' })
        .select('id, room_id, phone_e164, enabled, last_inbound_at')
        .single();

      if (res.error) throw res.error;
      myLink = res.data;
      await refreshStatus();
      D.toast('WhatsApp pipeline created for #' + st.room);
    } catch (err) {
      var msg = (err && err.message) || 'Could not save WhatsApp link.';
      if (/whatsapp_links/i.test(msg)) {
        msg = 'Run supabase/010_whatsapp_bridge.sql in Supabase SQL Editor first.';
      }
      if (errEl) errEl.textContent = msg;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function toggleEnabled() {
    if (!myLink || !D) return;
    var next = !myLink.enabled;
    var res = await getSb()
      .from('whatsapp_links')
      .update({ enabled: next, updated_at: new Date().toISOString() })
      .eq('id', myLink.id)
      .select('id, room_id, phone_e164, enabled, last_inbound_at')
      .single();
    if (!res.error && res.data) {
      myLink = res.data;
      await refreshStatus();
      D.toast(next ? 'WhatsApp sync resumed' : 'WhatsApp sync paused');
    }
  }

  async function disconnectPipeline() {
    if (!myLink || !D) return;
    var res = await getSb().from('whatsapp_links').delete().eq('id', myLink.id);
    if (!res.error) {
      myLink = null;
      await refreshStatus();
      D.toast('WhatsApp pipeline disconnected');
    }
  }

  async function testPipeline() {
    var sb = getSb();
    if (!D || !sb) return;
    var st = D.getState();
    var errEl = $('wa-modal-error');
    if (errEl) errEl.textContent = '';

    var btn = $('wa-test-btn');
    if (btn) btn.disabled = true;

    try {
      var res = await sb.functions.invoke('whatsapp-bridge', {
        body: { action: 'test', room_id: st.room, display_name: st.name }
      });
      if (res.error) throw res.error;
      var data = res.data || {};
      if (data.configured === false) {
        if (errEl) errEl.textContent = data.error || 'Edge Function secrets not configured yet.';
      } else if (data.sent > 0) {
        D.toast('Test message sent to your WhatsApp!');
      } else {
        if (errEl) errEl.textContent = (data.errors && data.errors[0]) || data.note || 'Could not deliver test message.';
      }
    } catch (err) {
      if (errEl) errEl.textContent = 'Deploy the whatsapp-bridge Edge Function first (' + ((err && err.message) || 'invoke failed') + ').';
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function relayOutbound(msg) {
    var sb = getSb();
    if (!D || !sb || roomBridgeCount <= 0) return;
    var st = D.getState();
    if (!st || st.cryptoKey) return; // Never leak E2EE private room plaintext to external APIs
    if (!msg || !msg.content || msg.source === 'whatsapp') return;

    try {
      await sb.functions.invoke('whatsapp-bridge', {
        body: {
          action: 'relay',
          room_id: st.room,
          display_name: msg.display_name || st.name || 'LinkChat User',
          content: msg.content
        }
      });
    } catch (e) {
      // Non-blocking: chat message is already saved in LinkChat
    }
  }

  function openModal() {
    var modal = $('whatsapp-modal');
    if (!modal) return;
    renderModal();
    modal.hidden = false;
    refreshStatus();
    var input = $('wa-phone-input');
    if (input && !myLink) setTimeout(function () { input.focus(); }, 60);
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
        var inp = $('wa-phone-input');
        connectPipeline(inp ? inp.value : '');
      });
    }
    var closeBtn = $('wa-modal-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    var cancelBtn = $('wa-modal-cancel-btn');
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
    var toggleBtn = $('wa-toggle-btn');
    if (toggleBtn) toggleBtn.addEventListener('click', toggleEnabled);
    var discBtn = $('wa-disconnect-btn');
    if (discBtn) discBtn.addEventListener('click', disconnectPipeline);
    var testBtn = $('wa-test-btn');
    if (testBtn) testBtn.addEventListener('click', testPipeline);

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
    refreshStatus();
  }

  window.WhatsAppBridge = {
    init: init,
    openModal: openModal,
    closeModal: closeModal,
    refreshStatus: refreshStatus,
    relayOutbound: relayOutbound
  };
})();
