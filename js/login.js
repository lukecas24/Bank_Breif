(function () {
  var form = document.getElementById('login-form');
  var err = document.getElementById('error');
  var btn = form.querySelector('button');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    err.hidden = true;
    btn.disabled = true;
    fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: document.getElementById('password').value }),
    }).then(function (r) {
      if (r.status === 204) { window.location.href = '/'; return; }
      err.textContent = r.status === 429 ? 'Too many attempts. Try again in 15 minutes.'
        : r.status === 401 ? 'Wrong password.' : 'Something went wrong.';
      err.hidden = false;
      btn.disabled = false;
    }).catch(function () {
      err.textContent = 'Network error.';
      err.hidden = false;
      btn.disabled = false;
    });
  });
})();
