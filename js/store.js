/* ===========================================================================
   store.js — THE DATA LAYER. The only file in this app that touches storage.

   Public API (all Promise-returning, so a network backend drops straight in):

     Store.init()                     → { backend, email }
     Store.getTransactions()          → [tx, …]
     Store.saveTransactions(txList)   → [tx, …]      (full replace)
     Store.getExclusions()            → ['id', …]
     Store.saveExclusions(idList)     → ['id', …]    (full replace)
     Store.reset()                    → clears exclusions, restores the import
     Store.clearAll()                 → wipes transactions and exclusions

   Two adapters implement that interface:
     LocalAdapter     — window.localStorage (the default; zero setup)
     SupabaseAdapter  — PostgREST over fetch, no SDK, no bundler

   Nothing outside this file may read or write storage. UI code calls the
   functions above and nothing else.
   =========================================================================== */
(function (global) {
  'use strict';

  var KEYS = {
    transactions: 'fd.transactions.v1',
    exclusions: 'fd.exclusions.v1',
    session: 'fd.session.v1'
  };

  /* ====================================================== local storage ==== */

  var LocalAdapter = {
    name: 'local',
    label: 'This browser',

    init: function () { return Promise.resolve({ backend: 'local' }); },

    getTransactions: function () {
      return Promise.resolve(readJSON(KEYS.transactions, []));
    },

    saveTransactions: function (list) {
      writeJSON(KEYS.transactions, list);
      return Promise.resolve(list);
    },

    getExclusions: function () {
      return Promise.resolve(readJSON(KEYS.exclusions, []));
    },

    saveExclusions: function (ids) {
      writeJSON(KEYS.exclusions, ids);
      return Promise.resolve(ids);
    },

    clearAll: function () {
      try {
        localStorage.removeItem(KEYS.transactions);
        localStorage.removeItem(KEYS.exclusions);
      } catch (e) { /* private mode */ }
      return Promise.resolve();
    }
  };

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }

  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (e) { console.warn('[store] could not persist ' + key, e); }
  }

  /* ========================================================== supabase ==== */

  function SupabaseAdapter(cfg) {
    this.cfg = cfg;
    this.name = 'supabase';
    this.label = 'Supabase';
    this.session = readJSON(KEYS.session, null);
  }

  SupabaseAdapter.prototype._headers = function (extra) {
    var h = {
      apikey: this.cfg.publishableKey,
      Authorization: 'Bearer ' + ((this.session && this.session.access_token) || this.cfg.publishableKey),
      'Content-Type': 'application/json'
    };
    Object.keys(extra || {}).forEach(function (k) { h[k] = extra[k]; });
    return h;
  };

  SupabaseAdapter.prototype._rest = function (path, options) {
    var opts = options || {};
    return fetch(this.cfg.url + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: this._headers(opts.headers),
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          var err = new Error('Supabase ' + res.status + ': ' + t.slice(0, 300));
          err.status = res.status;
          throw err;
        });
      }
      if (res.status === 204) return null;
      return res.text().then(function (t) { return t ? JSON.parse(t) : null; });
    });
  };

  /* ---- auth (email + password; enough for a private, RLS-protected table) */

  SupabaseAdapter.prototype._auth = function (endpoint, body) {
    var self = this;
    return fetch(this.cfg.url + '/auth/v1/' + endpoint, {
      method: 'POST',
      headers: { apikey: this.cfg.publishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.text().then(function (t) {
        var data = t ? JSON.parse(t) : {};
        if (!res.ok) throw new Error(data.error_description || data.msg || data.message || ('Auth ' + res.status));
        return data;
      });
    }).then(function (data) {
      if (data.access_token) {
        self.session = data;
        writeJSON(KEYS.session, data);
      }
      return data;
    });
  };

  SupabaseAdapter.prototype.signIn = function (email, password) {
    return this._auth('token?grant_type=password', { email: email, password: password });
  };

  SupabaseAdapter.prototype.signUp = function (email, password) {
    return this._auth('signup', { email: email, password: password });
  };

  SupabaseAdapter.prototype.signOut = function () {
    this.session = null;
    try { localStorage.removeItem(KEYS.session); } catch (e) { /* ignore */ }
    return Promise.resolve();
  };

  SupabaseAdapter.prototype.refresh = function () {
    if (!this.session || !this.session.refresh_token) return Promise.resolve(null);
    return this._auth('token?grant_type=refresh_token', { refresh_token: this.session.refresh_token })
      .catch(function () { return null; });
  };

  SupabaseAdapter.prototype.email = function () {
    return (this.session && this.session.user && this.session.user.email) || null;
  };

  /* ---- reachability probe: table present AND readable with this session */

  SupabaseAdapter.prototype.init = function () {
    var self = this;
    var probe = function () {
      return self._rest(self.cfg.tables.transactions + '?select=id&limit=1')
        .then(function () { return { backend: 'supabase', email: self.email() }; });
    };
    if (!this.session) return Promise.reject(new Error('Not signed in to Supabase.'));
    return probe().catch(function (err) {
      if (err.status === 401 || err.status === 403) {
        return self.refresh().then(function (r) {
          if (!r) throw err;
          return probe();
        });
      }
      throw err;
    });
  };

  /* ---- rows <-> transactions -------------------------------------------- */

  function rowFromTx(t) {
    return {
      id: t.id,
      dedupe_key: t.dedupeKey,
      tx_date: t.date,
      description: t.description,
      merchant: t.merchant,
      amount: t.amount,
      raw_category: t.rawCategory || null,
      tx_type: t.type || null,
      account: t.account || null,
      source: t.source || null,
      kind: t.kind || null,
      category: t.category || null,
      is_card_payment: !!t.isCardPayment
    };
  }

  function txFromRow(r) {
    return {
      id: r.id,
      dedupeKey: r.dedupe_key,
      date: r.tx_date,
      description: r.description,
      merchant: r.merchant,
      amount: Number(r.amount),
      rawCategory: r.raw_category || '',
      type: r.tx_type || '',
      account: r.account || '',
      source: r.source || '',
      kind: r.kind || '',
      category: r.category || null,
      isCardPayment: !!r.is_card_payment
    };
  }

  SupabaseAdapter.prototype.getTransactions = function () {
    return this._rest(this.cfg.tables.transactions + '?select=*&order=tx_date.desc&limit=20000')
      .then(function (rows) { return (rows || []).map(txFromRow); });
  };

  SupabaseAdapter.prototype.saveTransactions = function (list) {
    var self = this;
    // Full replace keeps the adapter's contract identical to the local one.
    return this._rest(this.cfg.tables.transactions + '?id=neq.__none__', { method: 'DELETE' })
      .then(function () {
        if (!list.length) return null;
        return self._rest(self.cfg.tables.transactions, {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: list.map(rowFromTx)
        });
      })
      .then(function () { return list; });
  };

  SupabaseAdapter.prototype.getExclusions = function () {
    return this._rest(this.cfg.tables.exclusions + '?select=transaction_id')
      .then(function (rows) { return (rows || []).map(function (r) { return r.transaction_id; }); });
  };

  SupabaseAdapter.prototype.saveExclusions = function (ids) {
    var self = this;
    return this._rest(this.cfg.tables.exclusions + '?transaction_id=neq.__none__', { method: 'DELETE' })
      .then(function () {
        if (!ids.length) return null;
        return self._rest(self.cfg.tables.exclusions, {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: ids.map(function (id) { return { transaction_id: id }; })
        });
      })
      .then(function () { return ids; });
  };

  SupabaseAdapter.prototype.clearAll = function () {
    var self = this;
    return this._rest(this.cfg.tables.exclusions + '?transaction_id=neq.__none__', { method: 'DELETE' })
      .then(function () {
        return self._rest(self.cfg.tables.transactions + '?id=neq.__none__', { method: 'DELETE' });
      });
  };

  /* ============================================================ facade ==== */

  var Store = {
    adapter: LocalAdapter,
    supabase: null,
    status: { backend: 'local', label: 'This browser', detail: 'Saved in this browser only.', email: null },

    /* Pick a backend. Never throws: a Supabase problem degrades to local
       storage and is reported through `status`. */
    init: function () {
      var cfg = global.FD.SUPABASE || {};
      var mode = cfg.mode || 'local';

      if (mode === 'local' || !cfg.url || !cfg.publishableKey) {
        Store.adapter = LocalAdapter;
        Store.status = localStatus();
        return Promise.resolve(Store.status);
      }

      Store.supabase = new SupabaseAdapter(cfg);

      return Store.supabase.init().then(function (info) {
        Store.adapter = Store.supabase;
        Store.status = {
          backend: 'supabase',
          label: 'Supabase',
          detail: 'Synced to Supabase as ' + (info.email || 'signed-in user') + '.',
          email: info.email
        };
        return Store.status;
      }).catch(function (err) {
        if (mode === 'supabase') {
          Store.adapter = LocalAdapter;
          Store.status = {
            backend: 'local', label: 'This browser',
            detail: 'Supabase required but unavailable: ' + err.message, email: null, error: err.message
          };
          return Store.status;
        }
        Store.adapter = LocalAdapter;
        Store.status = localStatus(err.message);
        return Store.status;
      });
    },

    /* Sign in and re-init, so the caller can switch backends at runtime. */
    signIn: function (email, password) {
      if (!Store.supabase) Store.supabase = new SupabaseAdapter(global.FD.SUPABASE);
      return Store.supabase.signIn(email, password).then(function () { return Store.init(); });
    },

    signUp: function (email, password) {
      if (!Store.supabase) Store.supabase = new SupabaseAdapter(global.FD.SUPABASE);
      return Store.supabase.signUp(email, password).then(function () { return Store.init(); });
    },

    signOut: function () {
      if (!Store.supabase) return Store.init();
      return Store.supabase.signOut().then(function () { return Store.init(); });
    },

    getTransactions: function () { return Store.adapter.getTransactions(); },
    saveTransactions: function (list) { return Store.adapter.saveTransactions(list); },
    getExclusions: function () { return Store.adapter.getExclusions(); },
    saveExclusions: function (ids) { return Store.adapter.saveExclusions(ids); },

    /* "Reset all changes" — drop every exclusion, keep the imported ledger. */
    reset: function () { return Store.adapter.saveExclusions([]); },

    /* Remove everything, ledger included. */
    clearAll: function () { return Store.adapter.clearAll(); }
  };

  function localStatus(note) {
    return {
      backend: 'local',
      label: 'This browser',
      detail: note ? 'Saved in this browser. Supabase not active: ' + note
                   : 'Saved in this browser only.',
      email: null
    };
  }

  global.FD = global.FD || {};
  global.FD.Store = Store;
})(window);
