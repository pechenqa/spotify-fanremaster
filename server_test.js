const { spawn } = require('child_process');

const PORT = 3112;
const base = `http://localhost:${PORT}`;
const child = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: String(PORT) }
});

let serverLog = '';
child.stdout.on('data', d => (serverLog += d.toString()));
child.stderr.on('data', d => (serverLog += d.toString()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(path, opts = {}, cookie) {
  const res = await fetch(base + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }
  });
  let body = null;
  try { body = await res.json(); } catch (e) { /* noop */ }
  return { status: res.status, body, setCookie: res.headers.get('set-cookie') };
}

(async () => {
  await sleep(1800);
  try {
    let r = await req('/api/admin/me');
    console.log('me без сессии  =>', r.status, '(ожидаем 401)');

    r = await req('/api/admin/login', {
      method: 'POST', body: JSON.stringify({ username: 'admin', password: 'wrong' })
    });
    console.log('login bad pass =>', r.status, JSON.stringify(r.body));

    r = await req('/api/admin/login', {
      method: 'POST', body: JSON.stringify({ username: 'admin', password: '1706' })
    });
    console.log('login ok       =>', r.status, JSON.stringify(r.body));
    const cookie = r.setCookie ? r.setCookie.split(';')[0] : null;

    r = await req('/api/admin/login', {
      method: 'POST', body: JSON.stringify({ username: 'user1', password: 'x' })
    });
    console.log('login non-admin=>', r.status, JSON.stringify(r.body), '(ожидаем 401)');

    r = await req('/api/admin/me', {}, cookie);
    console.log('me с сессией   =>', r.status, JSON.stringify(r.body));

    r = await req('/api/admin/users', {}, cookie);
    console.log('users          =>', r.status, 'кол-во:', (r.body && r.body.users || []).length,
      'схема первого:', JSON.stringify((r.body && r.body.users || [])[0]));

    r = await req('/api/admin/block', {
      method: 'POST', body: JSON.stringify({ userId: 9999, blocked: true })
    }, cookie);
    console.log('block 9999     =>', r.status, JSON.stringify(r.body), '(ожидаем 404)');

    const adminUser = (r => r.body.users[0])(await req('/api/admin/users', {}, cookie));
    r = await req('/api/admin/block', {
      method: 'POST', body: JSON.stringify({ userId: adminUser.id, blocked: true })
    }, cookie);
    console.log('block admin    =>', r.status, JSON.stringify(r.body), '(ожидаем 400)');

    const req2 = await req('/api/admin/users?search=andr', {}, cookie);
    console.log('users search   =>', r.status, JSON.stringify(req2.body));

    const staticRes = await fetch(base + '/');
    const html = await staticRes.text();
    console.log('GET /          =>', staticRes.status, 'содержит app.js:', html.includes('./app.js'));
  } finally {
    child.kill();
    console.log('--- лог сервера ---');
    console.log(serverLog.trim());
  }
})();