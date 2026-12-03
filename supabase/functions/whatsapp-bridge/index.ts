// LinkChat v4: Two-Way WhatsApp Bridge (Supabase Edge Function)
// Handles:
//   1. GET  -> Meta WhatsApp Webhook verification (hub.verify_token)
//   2. POST (Meta webhook) -> Inbound WhatsApp message -> inserts into public.messages
//   3. POST (LinkChat app) -> Outbound LinkChat message -> sends to linked WhatsApp users

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function normalizeE164(raw: string): string {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  return digits ? `+${digits}` : '';
}

function formatWhatsAppBody(roomId: string, senderName: string, text: string): string {
  const cleanText = String(text || '').trim().slice(0, 900);
  return `[LinkChat · #${roomId}]\n*${senderName}*: ${cleanText}`;
}

async function sendMetaWhatsApp(
  phoneNumberId: string,
  accessToken: string,
  toE164: string,
  bodyText: string,
) {
  const toDigits = toE164.replace(/^\+/, '');
  const resp = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toDigits,
      type: 'text',
      text: { preview_url: false, body: bodyText },
    }),
  });
  const payload = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, payload };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
  const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const WA_ACCESS_TOKEN = Deno.env.get('WHATSAPP_ACCESS_TOKEN') ?? '';
  const WA_PHONE_NUMBER_ID = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') ?? '';
  const WA_VERIFY_TOKEN = Deno.env.get('WHATSAPP_VERIFY_TOKEN') ?? '';

  // 1. Meta Webhook Verification (GET)
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');

    if (mode === 'subscribe' && WA_VERIFY_TOKEN && token === WA_VERIFY_TOKEN) {
      return new Response(challenge ?? '', { status: 200, headers: CORS_HEADERS });
    }
    return new Response('Forbidden', { status: 403, headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  const body = await req.json().catch(() => null);
  if (!body) return json({ error: 'Invalid JSON' }, 400);

  // 2. Inbound Meta WhatsApp Webhook -> LinkChat room
  if (body.object === 'whatsapp_business_account') {
    const entries = Array.isArray(body.entry) ? body.entry : [];
    let inserted = 0;

    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value;
        const messages = Array.isArray(value?.messages) ? value.messages : [];
        const contacts = Array.isArray(value?.contacts) ? value.contacts : [];
        const contactName = contacts[0]?.profile?.name || '';

        for (const msg of messages) {
          const fromE164 = normalizeE164(msg.from);
          if (!fromE164) continue;

          let text = '';
          if (msg.type === 'text' && msg.text?.body) {
            text = String(msg.text.body);
          } else if (msg.image?.caption) {
            text = `[Photo] ${msg.image.caption}`;
          } else if (msg.type) {
            text = `[Sent a ${msg.type} on WhatsApp]`;
          }
          text = text.trim().slice(0, 980);
          if (!text) continue;

          // Find most recently active linked room for this WhatsApp number
          const { data: links } = await admin
            .from('whatsapp_links')
            .select('id, room_id, user_id, display_name')
            .eq('phone_e164', fromE164)
            .eq('enabled', true)
            .order('updated_at', { ascending: false })
            .limit(1);

          const link = links && links[0];
          if (!link) continue;

          await admin
            .from('whatsapp_links')
            .update({ last_inbound_at: new Date().toISOString() })
            .eq('id', link.id);

          const baseName = (link.display_name || contactName || 'WhatsApp').trim().slice(0, 25);
          const senderLabel = `${baseName} · WA`;
          const { error: insErr } = await admin.from('messages').insert({
            room_id: link.room_id,
            user_id: link.user_id,
            display_name: senderLabel,
            content: text,
            source: 'whatsapp',
          });
          if (!insErr) inserted++;
        }
      }
    }

    return json({ ok: true, inserted });
  }

  // 3. Outbound Relay from LinkChat Client -> WhatsApp recipients
  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!jwt) return json({ error: 'Unauthorized' }, 401);

  const { data: authData, error: authErr } = await admin.auth.getUser(jwt);
  if (authErr || !authData?.user) return json({ error: 'Invalid session' }, 401);

  const action = String(body.action || 'relay');
  const roomId = String(body.room_id || '').trim();
  const senderName = String(body.display_name || 'LinkChat User').trim().slice(0, 30);
  const content = String(body.content || '').trim();

  if (!roomId) return json({ error: 'room_id is required' }, 400);

  if (!WA_ACCESS_TOKEN || !WA_PHONE_NUMBER_ID) {
    return json({
      ok: false,
      configured: false,
      error: 'WhatsApp Cloud API secrets (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID) are not set on this Edge Function.',
    }, 200);
  }

  const { data: targets, error: qErr } = await admin
    .from('whatsapp_links')
    .select('user_id, phone_e164')
    .eq('room_id', roomId)
    .eq('enabled', true);

  if (qErr) return json({ ok: false, error: qErr.message }, 500);

  const recipients = (targets ?? []).filter((t) =>
    action === 'test' ? t.user_id === authData.user.id : t.user_id !== authData.user.id
  );

  if (recipients.length === 0) {
    return json({ ok: true, configured: true, sent: 0, failed: 0, note: 'No other linked WhatsApp recipients in this room.' });
  }

  const messageText = action === 'test'
    ? `✅ LinkChat pipeline connected! You will receive messages from #${roomId} here, and your replies will appear in LinkChat.`
    : formatWhatsAppBody(roomId, senderName, content);

  let sent = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const r of recipients) {
    const res = await sendMetaWhatsApp(WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN, r.phone_e164, messageText);
    if (res.ok) {
      sent++;
    } else {
      failed++;
      const msg = res.payload?.error?.message || `HTTP ${res.status}`;
      errors.push(msg);
    }
  }

  return json({ ok: sent > 0 || failed === 0, configured: true, sent, failed, errors });
});
