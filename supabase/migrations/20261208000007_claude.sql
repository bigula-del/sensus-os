-- Claude inside Sensus OS.
-- 1. Claude connector: Claude (app, desktop, phone) signs in to Sensus OS with OAuth and then works
--    as that person, with the same security rules. These tables are read and written ONLY by the server.
-- 2. Assistant: saved conversations with Claude inside Sensus OS, private to each person.

create table if not exists public.oauth_clients (
  client_id text primary key,
  client_name text,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

create table if not exists public.oauth_codes (
  code_hash text primary key,
  client_id text not null references public.oauth_clients(client_id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scope text,
  resource text,
  sb_refresh_enc text not null,          -- a dedicated Sensus session for this connection (encrypted)
  expires_at timestamptz not null,
  used boolean not null default false
);

create table if not exists public.oauth_grants (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  client_id text not null references public.oauth_clients(client_id) on delete cascade,
  client_name text,
  access_hash text unique,
  access_expires_at timestamptz,
  refresh_hash text unique,
  sb_refresh_enc text not null,          -- the dedicated Sensus session behind this connection (encrypted)
  sb_access_enc text,                    -- its current short-lived database token (encrypted)
  sb_access_expires_at timestamptz,
  scope text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists oauth_grants_profile_idx on public.oauth_grants(profile_id);

do $$ declare t text; begin
  foreach t in array array['oauth_clients','oauth_codes','oauth_grants'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

create table if not exists public.assistant_threads (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  title text not null default 'New conversation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.assistant_threads(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content jsonb not null,               -- Anthropic message content blocks (text, tool_use, tool_result)
  created_at timestamptz not null default now()
);
create index if not exists assistant_messages_thread_idx on public.assistant_messages(thread_id, created_at);

alter table public.assistant_threads enable row level security;
alter table public.assistant_messages enable row level security;
revoke all on public.assistant_threads, public.assistant_messages from anon;
drop policy if exists "own threads" on public.assistant_threads;
create policy "own threads" on public.assistant_threads for all
  using (owner_id = auth.uid() and public.is_internal()) with check (owner_id = auth.uid() and public.is_internal());
drop policy if exists "own messages" on public.assistant_messages;
create policy "own messages" on public.assistant_messages for all
  using (exists (select 1 from public.assistant_threads t where t.id = thread_id and t.owner_id = auth.uid()) and public.is_internal())
  with check (exists (select 1 from public.assistant_threads t where t.id = thread_id and t.owner_id = auth.uid()) and public.is_internal());
