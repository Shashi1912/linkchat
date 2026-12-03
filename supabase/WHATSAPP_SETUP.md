# LinkChat Two-Way WhatsApp Bridge Setup

This pipeline connects a LinkChat room to WhatsApp in **both directions**:
- **LinkChat → WhatsApp:** Messages sent in LinkChat are relayed to linked WhatsApp numbers in that room.
- **WhatsApp → LinkChat:** Replies sent to your WhatsApp Business number appear live in the LinkChat room.

## 1. Run the Database Migration
1. Open your **Supabase Dashboard → SQL Editor → New query**.
2. Paste the contents of [`010_whatsapp_bridge.sql`](010_whatsapp_bridge.sql) and click **Run**.

## 2. Deploy the Supabase Edge Function
Install the Supabase CLI (if not already installed) and run inside `Chat/`:

```powershell
supabase functions deploy whatsapp-bridge --no-verify-jwt
```

> `--no-verify-jwt` is required because Meta's WhatsApp webhook calls this endpoint without a Supabase user JWT. Outbound client calls from LinkChat still verify the user's Supabase JWT inside the function.

## 3. Set Edge Function Secrets
In **Supabase Dashboard → Edge Functions → `whatsapp-bridge` → Secrets** (or via CLI `supabase secrets set`):
- `WHATSAPP_ACCESS_TOKEN` — Meta Graph API permanent/system-user access token
- `WHATSAPP_PHONE_NUMBER_ID` — Meta WhatsApp Business Phone Number ID
- `WHATSAPP_VERIFY_TOKEN` — Any secret string you choose for Meta webhook verification

## 4. Connect Meta WhatsApp Webhook
1. In **Meta for Developers → WhatsApp → Configuration → Webhook**:
   - **Callback URL:** `https://<YOUR_PROJECT_REF>.supabase.co/functions/v1/whatsapp-bridge`
   - **Verify Token:** the same `WHATSAPP_VERIFY_TOKEN` you set above
2. Click **Verify and Save**, then subscribe to the **`messages`** webhook field.

## 5. (Optional) Enable 1-Tap Opt-In Button
In [`../config.js`](../config.js), set `WHATSAPP_BUSINESS_NUMBER` to your WhatsApp Business number digits (e.g. `'15551234567'`). Users will see an **Open WhatsApp to Activate** button right inside the **WhatsApp Bridge** modal to start the 24-hour Meta session window.
