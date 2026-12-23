-- ============================================================
--  Duet — Supabase 스키마 (SQL Editor에 한 번에 붙여 넣어 실행)
--  __EMAIL_1__, __EMAIL_2__ 를 두 사람의 로그인 이메일(소문자)로 바꿉니다.
-- ============================================================

-- 0) 이 공간에 들어올 수 있는 이메일 목록
create table if not exists public.allowed_emails (email text primary key);
insert into public.allowed_emails (email) values ('__EMAIL_1__'), ('__EMAIL_2__')
  on conflict do nothing;
alter table public.allowed_emails enable row level security;  -- 정책 없음 = 앱에서 접근 불가

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.allowed_emails
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- 1) 프로필
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  nickname    text not null default '',
  bio         text not null default '',
  avatar_path text,
  last_seen   timestamptz not null default now(),
  focused_at  timestamptz,
  notify_preview text not null default 'full' check (notify_preview in ('full', 'name', 'none')),               -- 앱 창을 보고 있으면 최근 시각 (푸시 중복 방지)
  updated_at  timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "members read profiles" on public.profiles;
create policy "members read profiles" on public.profiles for select using (public.is_member());
drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles for update
  using (public.is_member() and id = auth.uid()) with check (id = auth.uid());

-- 계정이 만들어지면 (허용된 이메일일 때만) 프로필 자동 생성
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.allowed_emails where email = lower(new.email)) then
    insert into public.profiles (id, email, nickname)
    values (new.id, lower(new.email), split_part(new.email, '@', 1))
    on conflict (id) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();
-- 이미 만들어 둔 계정이 있으면 프로필 채우기
insert into public.profiles (id, email, nickname)
  select id, lower(email), split_part(email, '@', 1) from auth.users
  where lower(email) in (select email from public.allowed_emails)
  on conflict (id) do nothing;

-- 2) 대화(스레드)
create table if not exists public.threads (
  id              uuid primary key default gen_random_uuid(),
  title           text not null default '새 대화',
  created_by      uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  last_preview    text not null default ''
);
alter table public.threads enable row level security;
drop policy if exists "members all threads" on public.threads;
create policy "members all threads" on public.threads for all
  using (public.is_member()) with check (public.is_member());

-- 3) 메시지
create table if not exists public.messages (
  id         bigint generated always as identity primary key,  -- 순서 보장
  thread_id  uuid not null references public.threads (id) on delete cascade,
  sender     uuid not null references public.profiles (id) default auth.uid(),
  body       text not null default '' check (char_length(body) <= 8000),
  kind       text not null default 'text' check (kind in ('text', 'image', 'file')),
  file_path  text,
  file_name  text,
  file_size  bigint,
  mime       text,
  width      int,
  height     int,
  created_at timestamptz not null default now()
);
create index if not exists messages_thread_idx on public.messages (thread_id, id);
alter table public.messages enable row level security;
drop policy if exists "members read messages" on public.messages;
create policy "members read messages" on public.messages for select using (public.is_member());
drop policy if exists "members send as self" on public.messages;
create policy "members send as self" on public.messages for insert
  with check (public.is_member() and sender = auth.uid());
drop policy if exists "delete own messages" on public.messages;
create policy "delete own messages" on public.messages for delete
  using (public.is_member() and sender = auth.uid());

-- 새 메시지가 오면 대화 목록의 '최근 메시지' 갱신
create or replace function public.touch_thread() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.threads set
    last_message_at = new.created_at,
    last_preview = case new.kind when 'image' then '사진' when 'file' then '파일: ' || coalesce(new.file_name, '')
                   else left(new.body, 120) end
  where id = new.thread_id;
  return new;
end $$;
drop trigger if exists messages_touch_thread on public.messages;
create trigger messages_touch_thread after insert on public.messages
  for each row execute function public.touch_thread();

-- 4) 읽음 표시 (대화별로 내가 마지막으로 읽은 시각)
create table if not exists public.reads (
  user_id   uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  thread_id uuid not null references public.threads (id) on delete cascade,
  read_at   timestamptz not null default now(),
  primary key (user_id, thread_id)
);
alter table public.reads enable row level security;
drop policy if exists "members read reads" on public.reads;
create policy "members read reads" on public.reads for select using (public.is_member());
drop policy if exists "write own reads" on public.reads;
create policy "write own reads" on public.reads for all
  using (public.is_member() and user_id = auth.uid()) with check (user_id = auth.uid());

-- 5) 푸시 알림 구독 (맥마다 하나씩)
create table if not exists public.push_subscriptions (
  endpoint   text primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "own subscriptions" on public.push_subscriptions;
create policy "own subscriptions" on public.push_subscriptions for all
  using (public.is_member() and user_id = auth.uid()) with check (user_id = auth.uid());

-- 6) 실시간 업데이트 켜기
do $$
declare t text;
begin
  foreach t in array array['messages', 'threads', 'reads', 'profiles'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
alter table public.messages replica identity full;  -- 삭제 이벤트에 thread_id 포함

-- 7) 첫 대화 하나 만들어 두기
insert into public.threads (title, created_by)
  select '일상', null where not exists (select 1 from public.threads);

-- 7-1) 로그인한 사용자에게 테이블 접근 권한 (실제 허용 범위는 위 RLS 정책이 결정)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.threads, public.messages, public.reads, public.push_subscriptions to authenticated;
revoke all on public.allowed_emails from anon, authenticated;

-- 8) 사진·파일 저장소 (비공개, 파일당 50MB)
insert into storage.buckets (id, name, public, file_size_limit)
  values ('attachments', 'attachments', false, 52428800)
  on conflict (id) do update set public = false, file_size_limit = 52428800;

drop policy if exists "members read files" on storage.objects;
create policy "members read files" on storage.objects for select
  using (bucket_id = 'attachments' and public.is_member());
drop policy if exists "members upload files" on storage.objects;
create policy "members upload files" on storage.objects for insert
  with check (bucket_id = 'attachments' and public.is_member());
drop policy if exists "delete own files" on storage.objects;
create policy "delete own files" on storage.objects for delete
  using (bucket_id = 'attachments' and public.is_member() and owner_id = auth.uid()::text);

-- (기존 프로젝트에 추가할 때)
alter table public.profiles add column if not exists notify_preview text not null default 'full'
  check (notify_preview in ('full', 'name', 'none'));

-- 답장 (2026-12-23 추가)
alter table public.messages add column if not exists reply_to bigint;
