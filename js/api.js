/* ===========================================================================
   api.js — the only way the browser talks to the server.

   FD.api.get(path) / post(path, body) / del(path, body) → Promise<JSON|null>

   - Same-origin relative paths only; the session is the httpOnly bb_session
     cookie (credentials: 'same-origin'). Mutations always send a JSON body,
     because the server requires content-type application/json + Origin.
   - Any non-2xx rejects with an ApiError { status, message, reason,
     remaining, body }. It never resolves on failure (ruling R7).
   - 401 (or a redirect to /login) sends the browser to /login.
   - Nothing is cached or stored: no localStorage, no sessionStorage.
   =========================================================================== */
(function (global) {
  'use strict';

  function ApiError(status, message, body) {
    var e = new Error(message || ('Request failed (' + status + ')'));
    e.name = 'ApiError';
    e.status = status;
    e.body = body || null;
    e.reason = body && body.reason != null ? body.reason : null;
    e.remaining = body && body.remaining != null ? body.remaining : null;
    return e;
  }

  function toLogin() {
    if (global.location && global.location.pathname !== '/login') global.location.assign('/login');
  }

  function request(method, path, body) {
    if (typeof path !== 'string' || path.charAt(0) !== '/' || path.charAt(1) === '/') {
      return Promise.reject(ApiError(0, 'api: path must be same-origin and start with /'));
    }
    var init = { method: method, credentials: 'same-origin', headers: { accept: 'application/json' } };
    if (method !== 'GET') {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body === undefined ? {} : body);
    }
    var p;
    try { p = Promise.resolve(global.fetch(path, init)); } catch (err) { p = Promise.reject(err); }
    return p.then(function (res) {
      var redirectedToLogin = res.redirected && /\/login(\.html)?(\?|$)/.test(String(res.url || ''));
      if (res.status === 401 || redirectedToLogin) {
        toLogin();
        throw ApiError(401, 'Signed out');
      }
      return res.text().then(function (text) {
        var type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
        var data = null, parsed = false;
        if (text && /json/i.test(type)) {
          try { data = JSON.parse(text); parsed = true; } catch (e) { parsed = false; }
        }
        if (!(res.status >= 200 && res.status < 300)) {
          throw ApiError(res.status, data && typeof data.error === 'string' ? data.error : null, data);
        }
        if (res.status === 204 || !text) return null;
        if (!parsed) throw ApiError(res.status, 'Unexpected response from the server', null);
        return data;
      });
    }, function (err) {
      throw ApiError(0, 'Network error: ' + (err && err.message ? err.message : 'request failed'));
    });
  }

  global.FD = global.FD || {};
  global.FD.api = {
    get: function (path) { return request('GET', path); },
    post: function (path, body) { return request('POST', path, body); },
    del: function (path, body) { return request('DELETE', path, body); },
    ApiError: ApiError
  };
})(window);
