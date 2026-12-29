'use strict';

/* ============================================================
   Админ-панель — клиент (синхронизирован с server/index.js)
   API (строго из сервера):
     POST /api/admin/login    { username, password } -> { ok, user }
     GET  /api/admin/me       -> { user } | 401
     GET  /api/admin/users    ?search= -> { users: [...] }
     POST /api/admin/block    { userId, blocked } -> { ok, id, is_blocked }
     POST /api/admin/logout   -> { ok }
   ============================================================ */

let allUsers = [];
let searchTimer = null;

// DOM-элементы
let loginPanel, usersPanel, adminSub, logoutBtn, refreshBtn;
let loginUsername, loginPassword, loginBtn, loginMsg;
let userSearch, usersBody, usersEmpty;

document.addEventListener('DOMContentLoaded', init);

function init() {
  if (!bindDom()) return;
  bindEvents();
  checkAuth();
}

function bindDom() {
  loginPanel = document.getElementById('login-panel');
  usersPanel = document.getElementById('users-panel');
  adminSub = document.getElementById('admin-sub');
  logoutBtn = document.getElementById('logout-btn');
  refreshBtn = document.getElementById('refresh-btn');
  loginUsername = document.getElementById('login-username');
  loginPassword = document.getElementById('login-password');
  loginBtn = document.getElementById('login-btn');
  loginMsg = document.getElementById('login-msg');
  userSearch = document.getElementById('user-search');
  usersBody = document.getElementById('users-body');
  usersEmpty = document.getElementById('users-empty');
  return !!(loginPanel && usersPanel && adminSub && logoutBtn && refreshBtn &&
            loginUsername && loginPassword && loginBtn && userSearch && usersBody && usersEmpty);
}

function bindEvents() {
  loginBtn.addEventListener('click', onLogin);
  logoutBtn.addEventListener('click', onLogout);
  refreshBtn.addEventListener('click', loadUsers);
  loginPassword.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') onLogin();
  });
  userSearch.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadUsers, 250);
  });
}

function setMsg(el, text) {
  if (el) el.textContent = text || '';
}

// ---------- Аутентификация ----------
async function checkAuth() {
  try {
    const me = await api('/api/admin/me');
    if (me && me.user && me.user.role === 'admin') {
      showAuthorized(me.user);
      return;
    }
  } catch (err) {
    // нет сессии или сетевые проблемы — просто показываем форму входа
  }
  showLoginForm();
}

function showLoginForm(message) {
  loginPanel.hidden = false;
  usersPanel.hidden = true;
  logoutBtn.hidden = true;
  refreshBtn.hidden = true;
  adminSub.textContent = 'войдите как администратор';
  setMsg(loginMsg, message || '');
  userSearch.value = '';
}

function showAuthorized(user) {
  loginPanel.hidden = true;
  usersPanel.hidden = false;
  logoutBtn.hidden = false;
  refreshBtn.hidden = false;
  adminSub.textContent = 'Вы вошли как ' + user.username;
  setMsg(loginMsg, '');
  loadUsers();
}

async function onLogin() {
  const username = loginUsername.value.trim();
  const password = loginPassword.value;
  if (!username || !password) {
    setMsg(loginMsg, 'Введите логин и пароль');
    return;
  }
  setMsg(loginMsg, '');
  loginBtn.disabled = true;
  try {
    const res = await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    }, { silent401: true });
    // сервер возвращает только JSON; при неверных данных — null (401/403)
    if (!res || !res.user || res.user.role !== 'admin') {
      setMsg(loginMsg, 'Неверный логин или пароль. Доступ только для администратора.');
      return;
    }
    showAuthorized(res.user);
  } catch (err) {
    setMsg(loginMsg, err.message || 'Ошибка входа');
  } finally {
    loginBtn.disabled = false;
  }
}

async function onLogout() {
  try {
    await api('/api/admin/logout', { method: 'POST' }, { silent401: true });
  } catch (err) {
    // сессия могла уже истечь — всё равно возвращаемся к форме входа
  }
  loginUsername.value = '';
  loginPassword.value = '';
  showLoginForm();
}
// ---------- Пользователи ----------
async function loadUsers() {
  try {
    const q = (userSearch.value || '').trim();
    const data = await api(`/api/admin/users?search=${encodeURIComponent(q)}`);
    if (!data) return; // 401/403 → api() уже показал форму входа
    allUsers = (data.users) || [];
    renderUsers();
  } catch (err) {
    showToast(err.message);
  }
}

function renderUsers() {
  usersBody.innerHTML = '';
  usersEmpty.style.display = allUsers.length ? 'none' : 'block';
  allUsers.forEach((u) => usersBody.appendChild(buildRow(u)));
}

function buildRow(u) {
  const tr = document.createElement('tr');

  const statusBadge = u.is_blocked
    ? '<span class="badge locked">🔒 Заблокирован</span>'
    : '<span class="badge ok">✅ Доступ открыт</span>';

  const cell = (html) => { const td = document.createElement('td'); td.innerHTML = html; return td; };

  tr.appendChild(cell(String(u.id)));
  tr.appendChild(cell(`<b>${escapeHtml(u.username)}</b>`));
  tr.appendChild(cell(`<span class="badge ${u.role === 'admin' ? 'admin' : 'user'}">${u.role === 'admin' ? 'Админ' : 'Пользователь'}</span>`));
  tr.appendChild(cell(statusBadge));

  const tdBlock = document.createElement('td');
  if (u.role === 'admin') {
    tdBlock.innerHTML = '<span style="color:var(--text-dim)">—</span>';
  } else {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'admin-btn mini ' + (u.is_blocked ? 'ghost' : 'danger-ghost');
    b.textContent = u.is_blocked ? 'Разблокировать' : 'Заблокировать';
    b.addEventListener('click', async () => {
      try {
        await api('/api/admin/block', {
          method: 'POST',
          body: JSON.stringify({ userId: u.id, blocked: !u.is_blocked })
        });
        showToast(u.is_blocked ? 'Пользователь разблокирован' : 'Пользователь заблокирован');
        loadUsers();
      } catch (e) {
        showToast(e.message || 'Не удалось изменить статус');
      }
    });
    tdBlock.appendChild(b);
  }
  tr.appendChild(tdBlock);

  return tr;
}

// ---------- HTTP ----------
async function api(url, options = {}, opts = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options
    });
  } catch (err) {
    throw new Error('Сервер недоступен. Проверьте npm start.');
  }

  if (res.status === 401 || res.status === 403) {
    if (opts.silent401) return null;
    showLoginForm('Сессия истекла, войдите заново');
    return null;
  }

  let data = {};
  try { data = await res.json(); } catch (e) { /* non-JSON ответ */ }
  if (!res.ok) throw new Error(data.error || 'Ошибка запроса');
  return data;
}

function showToast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.remove('show'), 2500);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}