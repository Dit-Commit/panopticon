// options.js — enrollment page: server address + work email → sw.js registers.
// On Save the page asks Chrome for permission to call the server (chrome.permissions.request
// must run during a click, so it is the first thing Save waits for). An address the manifest
// already grants (http://localhost:3000) is answered yes at once, without a prompt.

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const ago = (t) => (t ? `${Math.max(0, Math.round((Date.now() - t) / 1000))} s ago` : 'never');

async function refresh() {
  const s = await send({ type: 'status' });
  if (!s) return;
  if (!$('server').value) $('server').value = s.server_url || 'http://localhost:3000';
  if (!$('email').value && s.employee_email) $('email').value = s.employee_email;
  const status = s.status || 'not_enrolled';
  $('dot').className = `dot ${status}`;
  $('status').textContent = `${status.replace('_', ' ')}${s.status_detail ? ` · ${s.status_detail}` : ''}`;
  $('agent').textContent = s.agent_id || '—';
  $('hostname').textContent = s.hostname || '—';
  $('employee').textContent = s.agent_id ? (s.employee_id ? 'matched' : 'unknown employee (email not in the directory; events still count)') : '—';
  $('policy').textContent = s.policy ? `v${s.policy.policy_version} · ${s.policy.mode} · ${s.policy.dlp_categories.join(', ')} · pulled ${ago(s.policy_at)}` : 'not pulled yet';
  $('heartbeat').textContent = ago(s.last_heartbeat_at);
  $('queue').textContent = `${(s.queue || []).length}${s.last_sent_at ? ` · last sent ${ago(s.last_sent_at)}` : ''}`;
}

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const server = $('server').value.trim().replace(/\/$/, '');
  const email = $('email').value.trim();
  $('msg').textContent = 'Enrolling…';
  $('save').disabled = true;
  try {
    let origin;
    try {
      const u = new URL(server);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
      origin = u.origin;
    } catch {
      throw new Error('The server address must start with http:// or https:// (for example http://localhost:3000).');
    }
    // Always ask, by origin: Chrome knows what is granted. (Guessing from the text let
    // http://127.0.0.1:3000 through without a permission, and enrolling then failed.)
    const ok = await chrome.permissions.request({ origins: [`${origin}/*`] });
    if (!ok) throw new Error('Permission to reach that server was not granted.');
    // The code is passed straight to the service worker; this page never shows it again.
    const r = await send({ type: 'enroll', server_url: server, email, enroll_code: $('enroll').value.trim() });
    $('enroll').value = '';
    $('msg').textContent = r && r.agent_id ? '✓ Enrolled. You can close this page.' : `⚠ ${(r && r.status_detail) || 'Could not enroll. Is the server running?'}`;
  } catch (err) {
    $('msg').textContent = `⚠ ${err.message}`;
  } finally {
    $('save').disabled = false;
    refresh();
  }
});

$('check').addEventListener('click', async () => {
  $('msg').textContent = 'Checking…';
  await send({ type: 'tick' });
  $('msg').textContent = '';
  refresh();
});

$('unenroll').addEventListener('click', async () => {
  if (!confirm('Remove this browser from Panopticon? Nothing will be checked or reported until you enroll again.')) return;
  await send({ type: 'unenroll' });
  $('email').value = '';
  $('msg').textContent = 'Unenrolled.';
  refresh();
});

chrome.storage.local.get('debug', ({ debug }) => {
  $('debug').checked = !!debug;
});
$('debug').addEventListener('change', (e) => chrome.storage.local.set({ debug: e.target.checked }));

refresh();
setInterval(refresh, 2000);
