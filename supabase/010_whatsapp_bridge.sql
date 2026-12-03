-- LinkChat v4: Two-Way WhatsApp Bridge Pipeline
-- Run this in Supabase -> SQL Editor -> New query. Safe to run more than once.

-- 1. Track message origin ('web' | 'whatsapp') --------------------------------
alter table public.messages
  add column if not exists source text not null default 'web';

-- Update insert trigger to allow service_role (Edge Function webhook) to
-- insert inbound WhatsApp messages on behalf of a linked user_id.
create or replace function public.messages_before_insert()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  recent integer;
  jwt_role text;
begin
  jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');

  if jwt_role = 'service_role' and new.source = 'whatsapp' then
    if new.user_id is null then
      raise exception 'WhatsApp bridge requires a linked user_id.' using errcode = '42501';
    end if;
    new.created_at   := now();
    new.display_name := btrim(new.display_name);
    return new;
  end if;

  if auth.uid() is null then
    raise exception 'You must be signed in to send messages.' using errcode = '42501';
  end if;

  new.user_id      := auth.uid();      -- ignore whatever the client sent
  new.created_at   := now();           -- server time only
  new.display_name := btrim(new.display_name);
  new.source       := coalesce(nullif(btrim(new.source), ''), 'web');

  -- A photo must be one the sender uploaded into their own folder.
  if new.image_path is not null
     and new.image_path !~ ('^' || auth.uid()::text || '/[0-9a-f-]{36}\.jpg$') then
    raise exception 'Invalid image.' using errcode = '42501';
  end if;

  select count(*) into recent
    from public.messages
   where user_id = new.user_id
     and created_at > now() - interval '10 seconds';

  if recent >= 5 then
    raise exception 'You are sending messages too fast. Wait a few seconds.'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- 2. WhatsApp Links table -----------------------------------------------------
create table if not exists public.whatsapp_links (
  id              uuid        primary key default gen_random_uuid(),
  room_id         text        not null
                              check (room_id ~ '^[a-z0-9_-]{1,40}$'),
  user_id         uuid        not null default auth.uid()
                              references auth.users (id) on delete cascade,
  display_name    text        not null
                              check (char_length(btrim(display_name)) between 2 and 30),
  phone_e164      text        not null
                              check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  enabled         boolean     not null default true,
  last_inbound_at timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (room_id, user_id)
);

create index if not exists whatsapp_links_room_idx
  on public.whatsapp_links (room_id, enabled);

create index if not exists whatsapp_links_phone_idx
  on public.whatsapp_links (phone_e164, enabled, updated_at desc);

-- 3. Row Level Security -------------------------------------------------------
alter table public.whatsapp_links enable row level security;

drop policy if exists "Users read own whatsapp links" on public.whatsapp_links;
create policy "Users read own whatsapp links"
  on public.whatsapp_links for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "Users create own whatsapp links" on public.whatsapp_links;
create policy "Users create own whatsapp links"
  on public.whatsapp_links for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "Users update own whatsapp links" on public.whatsapp_links;
create policy "Users update own whatsapp links"
  on public.whatsapp_links for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "Users delete own whatsapp links" on public.whatsapp_links;
create policy "Users delete own whatsapp links"
  on public.whatsapp_links for delete
  to authenticated
  using (user_id = auth.uid());

revoke all on public.whatsapp_links from anon;
grant select, insert, update, delete on public.whatsapp_links to authenticated;

-- 4. Privacy-safe RPC: count active WhatsApp bridges in a room ----------------
create or replace function public.get_whatsapp_bridge_count(p_room_id text)
returns integer
language sql
security definer
set search_path = public
as $$
  select count(*)::integer
    from public.whatsapp_links
   where room_id = p_room_id
     and enabled = true;
$$;

grant execute on function public.get_whatsapp_bridge_count(text) to authenticated;
