create table if not exists public.audio_transcription_requests (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists audio_transcription_requests_user_time_idx
  on public.audio_transcription_requests (user_id, created_at desc);

alter table public.audio_transcription_requests enable row level security;
revoke all on public.audio_transcription_requests from anon, authenticated;
grant select, insert, delete on public.audio_transcription_requests to service_role;

create or replace function public.claim_audio_transcription_slot(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  recent_count integer;
  daily_count integer;
begin
  if p_user_id is null then
    return false;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  delete from public.audio_transcription_requests
    where user_id = p_user_id and created_at < now() - interval '24 hours';

  select count(*)::integer into recent_count
    from public.audio_transcription_requests
    where user_id = p_user_id and created_at >= now() - interval '1 hour';
  select count(*)::integer into daily_count
    from public.audio_transcription_requests
    where user_id = p_user_id and created_at >= now() - interval '24 hours';

  if recent_count >= 12 or daily_count >= 40 then
    return false;
  end if;

  insert into public.audio_transcription_requests (user_id) values (p_user_id);
  return true;
end;
$$;

revoke all on function public.claim_audio_transcription_slot(uuid) from public, anon, authenticated;
grant execute on function public.claim_audio_transcription_slot(uuid) to service_role;
