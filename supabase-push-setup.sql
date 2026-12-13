-- ============================================================
--  푸시 알림 준비 (push 함수 배포 뒤 한 번 실행)
--  비밀값은 사람이 입력하지 않고 데이터베이스 안에서 직접 만들어 보관합니다.
-- ============================================================
create extension if not exists pg_net with schema extensions;
create extension if not exists pgcrypto with schema extensions;

-- 앱에서는 볼 수 없는 내부 설정 표 (정책 없음 + 권한 회수)
create table if not exists public.private_settings (key text primary key, value text not null);
alter table public.private_settings enable row level security;
revoke all on public.private_settings from anon, authenticated;

insert into public.private_settings (key, value)
  values ('hook_secret', encode(extensions.gen_random_bytes(24), 'hex'))
  on conflict (key) do nothing;

-- 두 사람에게만 웹 푸시 공개 키를 알려 주는 함수
create or replace function public.vapid_public_key() returns text
language sql stable security definer set search_path = public as $$
  select value from public.private_settings where key = 'vapid_public' and public.is_member();
$$;
revoke all on function public.vapid_public_key() from public, anon;
grant execute on function public.vapid_public_key() to authenticated;

-- 새 메시지 → push 함수 호출
create or replace function public.notify_push() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform net.http_post(
    url     := 'https://gytnnaiqziluyuvrsmsd.supabase.co/functions/v1/push',
    headers := jsonb_build_object('Content-Type', 'application/json',
               'x-duet-secret', (select value from public.private_settings where key = 'hook_secret')),
    body    := jsonb_build_object('record', to_jsonb(new))
  );
  return new;
end $$;

drop trigger if exists messages_push on public.messages;
create trigger messages_push after insert on public.messages
  for each row execute function public.notify_push();
