const form = document.querySelector('#authForm');
const err = document.querySelector('#authError');
let mode = 'login';

function setMode(m) {
  mode = m;
  form.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  document.querySelector('#authSubmit').textContent = m === 'login' ? 'Sign in' : 'Create account';
  document.querySelector('#pwHint').hidden = m === 'login';
  document.querySelector('#signupNote').hidden = m === 'login';
  form.password.autocomplete = m === 'login' ? 'current-password' : 'new-password';
  err.hidden = true;
}
form.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
if (location.hash === '#signup') setMode('signup');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.hidden = true;
  const btn = document.querySelector('#authSubmit');
  btn.disabled = true;
  try {
    const res = await fetch(`/api/auth/${mode}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: form.email.value, password: form.password.value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
    location.href = '/';
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

// Which sign-in this server uses: "auth0" (provider buttons) or "local" (email + password form).
const params = new URLSearchParams(location.search);
fetch('/api/status')
  .then((r) => r.json())
  .then((s) => {
    const sso = s.auth === 'auth0';
    document.querySelector('#ssoCard').hidden = !sso;
    form.hidden = sso;
    const message = params.get('error');
    if (message) {
      const box = document.querySelector(sso ? '#ssoError' : '#authError');
      box.textContent = message; // textContent: the message comes from the URL
      box.hidden = false;
      history.replaceState(null, '', location.pathname);
    }
    if (s.sourceUrl) {
      document.querySelector('#sourceLink').href = s.sourceUrl;
      document.querySelector('#sourceWrap').hidden = false;
    }
  })
  .catch(() => (form.hidden = false));

// already signed in? go straight to the app
fetch('/api/me').then((r) => r.ok && (location.href = '/'));
