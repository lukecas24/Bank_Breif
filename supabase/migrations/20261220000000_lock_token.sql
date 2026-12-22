-- Owner-scoped locks: the lock stores a random token; only the holder can release it.
drop function if exists public.app_try_lock(text, int);

create function public.app_try_lock(p_key text, p_ttl_ms int, p_token text) returns boolean
language plpgsql security invoker set search_path = public as $$
declare got text;
begin
  insert into public.app_state as s (key, value, expires_at, updated_at)
  values (p_key, to_jsonb(p_token), now() + make_interval(secs => p_ttl_ms / 1000.0), now())
  on conflict (key) do update
    set value = to_jsonb(p_token),
        expires_at = excluded.expires_at,
        updated_at = now()
    where s.expires_at is null or s.expires_at < now()
  returning s.key into got;
  return got is not null;
end $$;
revoke all on function public.app_try_lock(text, int, text) from public, anon, authenticated;

create function public.app_unlock(p_key text, p_token text) returns boolean
language plpgsql security invoker set search_path = public as $$
declare n int;
begin
  delete from public.app_state where key = p_key and value = to_jsonb(p_token);
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function public.app_unlock(text, text) from public, anon, authenticated;
