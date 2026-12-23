-- Sequences (e.g. identity columns) are reachable by the public roles unless revoked.
-- The app talks to Supabase server-side only, with the secret key; anon and
-- authenticated get nothing, matching the table and function revokes.
revoke all on all sequences in schema public from anon, authenticated;
