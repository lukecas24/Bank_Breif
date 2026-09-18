/* ===========================================================================
   supabase.config.js — the only place credentials live.

   These are the project URL and the *publishable* (anon) key. Both are
   designed to be visible in client code; what protects the data is Row Level
   Security on the tables (see schema.sql), not the secrecy of this key.
   Never put a service_role key in this file.

   mode:
     'auto'      use Supabase when it is reachable AND a session is signed in,
                 otherwise fall back to browser storage. (default)
     'supabase'  require Supabase; surface an error instead of falling back.
     'local'     ignore Supabase entirely.
   =========================================================================== */
(function (global) {
  'use strict';

  global.FD = global.FD || {};
  global.FD.SUPABASE = {
    url: 'https://vkrtjpxltnupxuaczzpq.supabase.co',
    publishableKey: 'sb_publishable_pksQfeST-jONR9JfNSLoBg_5MdkFRtm',
    mode: 'auto',
    tables: {
      transactions: 'fd_transactions',
      exclusions: 'fd_exclusions'
    }
  };
})(window);
