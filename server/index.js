'use strict';

/* ============================================================
   Spotify Remaster — сервер
   • Статика: раздача всех файлов из папки public
   • База: SQLite (better-sqlite3), одна таблица users
   • Автосоздание администратора (admin / 1706, роль admin)
   • API админки ТОЛЬКО для сессии администратора
   Stack: Express + express-session + bcryptjs + better-sqlite3
   Запуск:  node server/index.js   →   http://localhost:3000
   ============================================================ */

const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const music = require('./music');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DB_PATH = path.join(__dirname, '..', 'database.db');

const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD = '1706';

// ============================================================
// База данных
// ============================================================
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    username   TEXT NOT NULL UNIQUE,
    password   TEXT NOT NULL,
    role       TEXT NOT NULL DEFAULT 'user',
    is_blocked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// Миграция: если таблица существовала в legacy-схеме без created_at — добавляем колонку
{
  const cols = db.prepare('PRAGMA table_info(users)').all();
  const hasCreatedAt = cols.some((c) => c.name === 'created_at');
  if (!hasCreatedAt) {
    db.exec("ALTER TABLE users ADD COLUMN created_at TEXT NOT NULL DEFAULT ''");
    console.log('[server] Миграция: добавлена колонка created_at');
  }
}

// Автосоздание администратора при старте (если его ещё нет).
// Также приводим хэш пароля к требуемому admin / 1706 на случай legacy-схемы.
function ensureAdmin() {
  const hash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(ADMIN_USERNAME);
  if (existing) {
    db.prepare('UPDATE users SET password = ?, role = ?, is_blocked = 0 WHERE username = ?')
      .run(hash, 'admin', ADMIN_USERNAME);
    console.log(`[server] Администратор синхронизирован: ${ADMIN_USERNAME} / ${ADMIN_PASSWORD}`);
    return;
  }
  db.prepare('INSERT INTO users (username, password, role, is_blocked) VALUES (?, ?, ?, 0)')
    .run(ADMIN_USERNAME, hash, 'admin');
  console.log(`[server] Администратор создан: ${ADMIN_USERNAME} / ${ADMIN_PASSWORD}`);
}

// ============================================================
// Приложение
// ============================================================
const app = express();

app.disable('x-powered-by');
app.use(express.json());

// Сессия (кука httpOnly; в проде задайте SESSION_SECRET в env)
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
app.use(session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 8 // 8 часов
  }
}));

// Статика — вся папка public
app.use(express.static(PUBLIC_DIR));

// ============================================================
// Прокси к Звуку (обход CORS для браузерных fetch-запросов)
// Браузер не может напрямую ходить на zvuk.com (нет CORS-заголовков),
// поэтому сервер выступает прозрачным прокси:
//   /api/zvuk/*  ->  https://zvuk.com/*
// Пример:  /api/zvuk/api/v1/search?query=artist
//        -> https://zvuk.com/api/v1/search?query=artist
// ============================================================
const ZVUK_UPSTREAM = 'https://zvuk.com';

app.use('/api/zvuk', async (req, res) => {
  try {
    const suffix = (req.originalUrl || req.url).replace(/^\/api\/zvuk\/?/, '/');
    const url = ZVUK_UPSTREAM + suffix;

    const headers = {};
    const forwarded = ['authorization', 'x-auth-token', 'content-type', 'accept'];
    for (const h of forwarded) {
      const v = req.get(h);
      if (v) headers[h] = v;
    }

    const init = { method: req.method, headers };
    if (req.body && Object.keys(req.body).length > 0) {
      init.body = JSON.stringify(req.body);
      headers['content-type'] = headers['content-type'] || 'application/json';
    }

    const upstream = await fetch(url, init);
    const buf = await upstream.arrayBuffer();
    res.status(upstream.status);
    const ct = upstream.headers.get('content-type');
    if (ct) res.type(ct.split(';')[0]);
    res.send(Buffer.from(buf));
  } catch (err) {
    res.status(502).json({ error: 'Zvuk proxy error', detail: String(err) });
  }
});

// ============================================================
// Музыкальный API (полные треки)
// Источники: SoundCloud (HLS), Internet Archive, ccMixter.
// Фронтенд не ходит во внешние API напрямую: сервер сам
// запрашивает каталог, кэширует ответы и отдаёт нормализованные
// треки. Потоки SoundCloud и ccMixter отдаются через
// /api/music/stream/:source/:id, Internet Archive — напрямую.
// ============================================================

// GET /api/music/search?q=...&limit=30
app.get('/api/music/search', async (req, res) => {
  try {
    const result = await music.searchTracks(req.query.q, req.query.limit);
    res.json(result);
  } catch (err) {
    console.error('[music] search:', err.message);
    res.status(502).json({ error: 'Поиск временно недоступен', detail: err.message });
  }
});

// GET /api/music/wave?activity=road&character=popular&mood=cheerful&language=instrumental&seeds=A|B&variant=0
app.get('/api/music/wave', async (req, res) => {
  try {
    const result = await music.buildWave({
      activity: req.query.activity,
      character: req.query.character,
      mood: req.query.mood,
      language: req.query.language,
      seeds: req.query.seeds,
      variant: req.query.variant
    });
    res.json(result);
  } catch (err) {
    console.error('[music] wave:', err.message);
    res.status(502).json({ error: 'Не удалось собрать волну', detail: err.message });
  }
});

// GET /api/music/mixes — список готовых подборок
app.get('/api/music/mixes', async (req, res) => {
  try {
    res.json(await music.listMixes());
  } catch (err) {
    console.error('[music] mixes:', err.message);
    res.status(502).json({ error: 'Не удалось загрузить подборки', detail: err.message });
  }
});

// GET /api/music/mix/:id — треки подборки
app.get('/api/music/mix/:id', async (req, res) => {
  try {
    const result = await music.getMix(req.params.id, req.query.variant);
    if (!result) return res.status(404).json({ error: 'Подборка не найдена' });
    res.json(result);
  } catch (err) {
    console.error('[music] mix:', err.message);
    res.status(502).json({ error: 'Не удалось загрузить подборку', detail: err.message });
  }
});

// GET /api/music/health — доступность источников
app.get('/api/music/health', async (req, res) => {
  try {
    const result = await music.health();
    res.status(result.ok ? 200 : 503).json(result);
  } catch (err) {
    res.status(503).json({ ok: false, error: String(err.message || err) });
  }
});

// GET /api/music/stream/:source/:id — поток трека
//   soundcloud → 302 на подписанный URL (progressive MP3); для HLS у SoundCloud
//                есть отдельные маршруты ниже (локальный плейлист + чанковый прокси)
//   ccmixter   → прокси с Referer: ccMixter не отдаёт аудио без него и без CORS
const STREAM_PROXY_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Чанковый прокси аудио: забирает upstream Range-запросами по 16 КБ и стримит
// клиенту. Крупные ответы некоторых CDN (SoundCloud/CloudFront) в ряде сетей
// обрываются после ~20 КБ, а короткие Range-ответы приходят стабильно.
const STREAM_CHUNK = 16 * 1024;
const STREAM_CHUNK_TIMEOUT = 1800;
const STREAM_CHUNK_ATTEMPTS = 5;
const STREAM_CHUNK_PARALLEL = 8;
// Общий лимит одновременных запросов чанков (активный сегмент + предзагрузка).
// Больше 12 параллельных запросов к CDN в этой сети начинают массово таймаутить.
const STREAM_CHUNK_GLOBAL = 12;

let chunkActive = 0;
const chunkHigh = [];
const chunkLow = [];
function pumpChunkQueue() {
  while (chunkActive < STREAM_CHUNK_GLOBAL && (chunkHigh.length || chunkLow.length)) {
    const resolve = chunkHigh.length ? chunkHigh.shift() : chunkLow.shift();
    chunkActive++;
    resolve();
  }
}
// 'high' — сегмент, который сейчас ждёт плеер; 'low' — фоновая предзагрузка.
function acquireChunkSlot(priority) {
  if (chunkActive < STREAM_CHUNK_GLOBAL && !chunkHigh.length && !chunkLow.length) {
    chunkActive++;
    return Promise.resolve();
  }
  return new Promise((resolve) => (priority === 'low' ? chunkLow : chunkHigh).push(resolve));
}
function releaseChunkSlot() {
  chunkActive--;
  pumpChunkQueue();
}

async function fetchUpstreamChunk(url, start, end, headers, priority = 'high') {
  let lastErr = null;
  for (let attempt = 0; attempt < STREAM_CHUNK_ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    await acquireChunkSlot(priority);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STREAM_CHUNK_TIMEOUT);
    try {
      const r = await fetch(url, {
        // Connection: close — принципиально: переиспользованные keep-alive сокеты
        // к CDN в таких сетях «повисают» (ответ не приходит до таймаута).
        // С новым соединением на каждый чанк ~98% запросов успевают с первого раза.
        headers: { ...headers, Range: `bytes=${start}-${end}`, Connection: 'close' },
        redirect: 'follow',
        signal: controller.signal
      });
      const buf = Buffer.from(await r.arrayBuffer());
      // Проверяем, что CDN не оборвал ответ: чанк должен совпасть с Content-Range.
      if (r.status === 206) {
        const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(String(r.headers.get('content-range') || ''));
        if (!m || parseInt(m[1], 10) !== start || buf.length !== parseInt(m[2], 10) - start + 1) {
          lastErr = new Error('Неполный ответ CDN');
          continue;
        }
      }
      return { status: r.status, headers: r.headers, buf };
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
      releaseChunkSlot();
    }
  }
  throw lastErr || new Error('Upstream chunk failed');
}

function parseClientRange(header, total) {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(String(header || '').trim());
  if (!m) return null;
  if (m[1] === '' && m[2] === '') return null;
  let start;
  let end;
  if (m[1] === '') {
    const suffix = parseInt(m[2], 10);
    if (!isFinite(suffix) || suffix <= 0) return { unsatisfiable: true };
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? total - 1 : Math.min(parseInt(m[2], 10), total - 1);
  }
  if (!isFinite(start) || !isFinite(end) || start > end || start >= total) return { unsatisfiable: true };
  return { start, end };
}

async function streamChunkedAudio(req, res, url, extraHeaders = {}) {
  const headers = { 'User-Agent': STREAM_PROXY_UA, ...extraHeaders };
  const first = await fetchUpstreamChunk(url, 0, STREAM_CHUNK - 1, headers);
  if (first.status === 416) { res.status(416).end(); return; }
  if (first.status !== 200 && first.status !== 206) {
    const e = new Error(`Upstream HTTP ${first.status}`);
    e.status = first.status;
    throw e;
  }
  const contentType = first.headers.get('content-type') || 'application/octet-stream';

  // Upstream проигнорировал Range и вернул файл целиком (он заведомо небольшой).
  if (first.status === 200) {
    res.status(200);
    res.set('Content-Type', contentType);
    res.set('Content-Length', String(first.buf.length));
    res.set('Accept-Ranges', 'bytes');
    res.set('Cache-Control', 'no-store');
    res.end(req.method === 'HEAD' ? undefined : first.buf);
    return;
  }

  const total = parseInt(String(first.headers.get('content-range') || '').split('/')[1] || '', 10);
  if (!isFinite(total) || total <= 0) throw new Error('Upstream не сообщил размер потока');

  let start = 0;
  let end = total - 1;
  let partial = false;
  if (req.headers.range) {
    const parsed = parseClientRange(req.headers.range, total);
    if (parsed && parsed.unsatisfiable) {
      res.status(416);
      res.set('Content-Range', `bytes */${total}`);
      res.end();
      return;
    }
    if (parsed) { start = parsed.start; end = parsed.end; partial = true; }
  }

  res.status(partial ? 206 : 200);
  res.set('Content-Type', contentType);
  res.set('Content-Length', String(end - start + 1));
  res.set('Accept-Ranges', 'bytes');
  if (partial) res.set('Content-Range', `bytes ${start}-${end}/${total}`);
  res.set('Cache-Control', 'no-store');
  if (req.method === 'HEAD') { res.end(); return; }

  let closed = false;
  res.on('close', () => { closed = true; });

  // Режем запрошенный диапазон на чанки и качаем их параллельно (до 4 в полёте),
  // отдавая клиенту строго по порядку. Таймауты отдельных чанков не тормозят поток.
  const jobs = [];
  for (let off = start; off <= end; off += STREAM_CHUNK) {
    jobs.push({ off, to: Math.min(end, off + STREAM_CHUNK - 1) });
  }
  const inFlight = new Map();
  let next = 0;
  const pump = () => {
    while (next < jobs.length && inFlight.size < STREAM_CHUNK_PARALLEL) {
      const idx = next++;
      const job = jobs[idx];
      const promise = (job.off === 0 ? Promise.resolve(first) : fetchUpstreamChunk(url, job.off, job.to, headers))
        .then((chunk) => ({ chunk }), (error) => ({ error }));
      inFlight.set(idx, promise);
    }
  };

  for (let i = 0; i < jobs.length; i++) {
    pump();
    const job = jobs[i];
    const { chunk, error } = await inFlight.get(i);
    inFlight.delete(i);
    if (closed || res.destroyed) return;
    if (error) throw error;
    if (chunk.status !== 206 && chunk.status !== 200) {
      const e = new Error(`Upstream HTTP ${chunk.status}`);
      e.status = chunk.status;
      throw e;
    }
    let buf = chunk.buf;
    // Первый чанк мог прийти длиннее, чем нужно (total меньше размера чанка).
    if (job.off === 0 && buf.length > job.to + 1) buf = buf.subarray(0, job.to + 1);
    if (buf.length < job.to - job.off + 1) {
      // Пришло меньше, чем просили — отдаём что есть и закрываем поток.
      if (buf.length) res.write(buf);
      break;
    }
    if (!res.write(buf)) {
      await new Promise((resolve) => {
        const done = () => { res.removeListener('drain', done); res.removeListener('close', done); resolve(); };
        res.once('drain', done);
        res.once('close', done);
      });
    }
    pump();
  }
  if (!closed && !res.destroyed) res.end();
}

/* ---------- Кэш HLS-сегментов с фоновой предзагрузкой ----------
   hls.js запрашивает сегменты строго по очереди. Чтобы канал не простаивал,
   при запросе сегмента N сервер в фоне скачивает N+1 и N+2; когда плеер
   доходит до них, они уже в памяти и отдаются мгновенно. */

const SEGMENT_CACHE_MAX = 16;
const SEGMENT_CACHE_TTL = 90 * 1000;
const SEGMENT_MAX_BYTES = 4 * 1024 * 1024;
const segmentCache = new Map(); // upstream URL → { promise, expires }

function pruneSegmentCache() {
  const now = Date.now();
  for (const [key, entry] of segmentCache) {
    if (entry.expires < now) segmentCache.delete(key);
  }
  while (segmentCache.size > SEGMENT_CACHE_MAX) {
    const oldest = segmentCache.keys().next().value;
    segmentCache.delete(oldest);
  }
}

async function downloadSegment(url, headers, priorityRef) {
  const first = await fetchUpstreamChunk(url, 0, STREAM_CHUNK - 1, headers, priorityRef.value);
  if (first.status !== 206 && first.status !== 200) {
    const e = new Error(`Upstream HTTP ${first.status}`);
    e.status = first.status;
    throw e;
  }
  const contentType = first.headers.get('content-type') || 'application/octet-stream';
  if (first.status === 200) return { buf: first.buf, contentType };

  const total = parseInt(String(first.headers.get('content-range') || '').split('/')[1] || '', 10);
  if (!isFinite(total) || total <= 0) throw new Error('Upstream не сообщил размер потока');
  if (total > SEGMENT_MAX_BYTES) { const e = new Error('Сегмент слишком большой для кэша'); e.tooLarge = true; throw e; }

  if (first.buf.length < Math.min(STREAM_CHUNK, total)) throw new Error('Неполный первый чанк');
  const buf = Buffer.allocUnsafe(total);
  first.buf.copy(buf, 0, 0, Math.min(first.buf.length, total));
  const jobs = [];
  for (let off = STREAM_CHUNK; off < total; off += STREAM_CHUNK) {
    jobs.push({ off, to: Math.min(total - 1, off + STREAM_CHUNK - 1) });
  }
  let nextJob = 0;
  const worker = async () => {
    while (nextJob < jobs.length) {
      const job = jobs[nextJob++];
      const chunk = await fetchUpstreamChunk(url, job.off, job.to, headers, priorityRef.value);
      if (chunk.status !== 206) {
        const e = new Error(`Upstream HTTP ${chunk.status}`);
        e.status = chunk.status;
        throw e;
      }
      const need = job.to - job.off + 1;
      if (chunk.buf.length !== need) throw new Error('Неполный чанк сегмента');
      chunk.buf.copy(buf, job.off, 0, need);
    }
  };
  const workers = Math.max(1, Math.min(STREAM_CHUNK_PARALLEL, jobs.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return { buf, contentType };
}

function getSegment(url, headers, priority = 'low') {
  const now = Date.now();
  const existing = segmentCache.get(url);
  if (existing && existing.expires > now) {
    // Сегмент, по которому уже ждёт плеер, поднимаем в приоритете над предзагрузкой.
    if (priority === 'high') existing.priorityRef.value = 'high';
    return existing;
  }
  pruneSegmentCache();
  const priorityRef = { value: priority };
  const entry = { expires: now + SEGMENT_CACHE_TTL, priorityRef, promise: null };
  entry.promise = downloadSegment(url, headers, priorityRef);
  entry.promise.catch(() => { if (segmentCache.get(url) === entry) segmentCache.delete(url); });
  segmentCache.set(url, entry);
  return entry;
}

function sendAudioBuffer(req, res, buf, contentType) {
  const total = buf.length;
  let start = 0;
  let end = total - 1;
  let partial = false;
  if (req.headers.range) {
    const parsed = parseClientRange(req.headers.range, total);
    if (parsed && parsed.unsatisfiable) {
      res.status(416);
      res.set('Content-Range', `bytes */${total}`);
      res.end();
      return;
    }
    if (parsed) { start = parsed.start; end = parsed.end; partial = true; }
  }
  res.status(partial ? 206 : 200);
  res.set('Content-Type', contentType);
  res.set('Content-Length', String(end - start + 1));
  res.set('Accept-Ranges', 'bytes');
  if (partial) res.set('Content-Range', `bytes ${start}-${end}/${total}`);
  res.set('Cache-Control', 'no-store');
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(buf.subarray(start, end + 1));
}

async function proxyAudioStream(req, res, stream) {
  const headers = { 'User-Agent': STREAM_PROXY_UA, ...(stream.headers || {}) };
  if (req.headers.range) headers.Range = req.headers.range;

  const controller = new AbortController();
  res.on('close', () => controller.abort());
  const upstream = await fetch(stream.url, { headers, redirect: 'follow', signal: controller.signal });
  if (!upstream.ok && upstream.status !== 206) {
    try { await upstream.body?.cancel(); } catch (err) { /* noop */ }
    if (!res.headersSent) res.status(upstream.status === 416 ? 416 : 502).json({ error: 'Поток недоступен' });
    return;
  }

  res.status(upstream.status);
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const value = upstream.headers.get(name);
    if (value) res.set(name, value);
  }
  res.set('Cache-Control', 'no-store');

  if (req.method === 'HEAD' || !upstream.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(upstream.body);
  nodeStream.on('error', () => { try { res.end(); } catch (err) { /* noop */ } });
  res.on('close', () => { try { nodeStream.destroy(); } catch (err) { /* noop */ } });
  nodeStream.pipe(res);
}

// GET /api/music/art?u=... — обложки SoundCloud (кэш + wsrv.nl) и Internet Archive через сервер
app.get('/api/music/art', async (req, res) => {
  try {
    const rawUrl = String(req.query.u || '');
    const image = /^https:\/\/archive\.org\/services\/img\//i.test(rawUrl)
      ? await music.fetchArchiveArtwork(rawUrl)
      : await music.fetchArtwork(rawUrl);
    res.set('Content-Type', image.type);
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(image.data);
  } catch (err) {
    if (!res.headersSent) res.status(404).end();
  }
});

// GET /api/music/lyrics?artist=...&title=...&duration=... — текст песни (LRCLIB с LRC-синхронизацией, резерв lyrics.ovh)
app.get('/api/music/lyrics', async (req, res) => {
  try {
    const data = await music.fetchLyrics(req.query.artist, req.query.title, req.query.duration);
    res.set('Cache-Control', 'private, max-age=3600');
    res.json(data);
  } catch (err) {
    if (!res.headersSent) res.status(404).json({ error: err.message || 'Текст не найден' });
  }
});

// GET /api/music/stream/soundcloud/:id/hls/playlist.m3u8 — переписанный HLS-плейлист
app.get('/api/music/stream/soundcloud/:id/hls/playlist.m3u8', async (req, res) => {
  try {
    const text = await music.getSoundCloudHlsPlaylist(req.params.id);
    res.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.send(text);
  } catch (err) {
    console.warn('[music] sc hls playlist:', req.params.id, err.message);
    if (!res.headersSent) res.status(502).json({ error: 'Плейлист недоступен', detail: err.message });
  }
});

// GET /api/music/stream/soundcloud/:id/hls/:name — init/сегменты через кэш + чанковый прокси
app.get('/api/music/stream/soundcloud/:id/hls/:name', async (req, res) => {
  const id = String(req.params.id || '');
  const name = String(req.params.name || '');
  const baseHeaders = { 'User-Agent': STREAM_PROXY_UA };
  try {
    let url = await music.getSoundCloudHlsSegmentUrl(id, name);

    // Фоновая предзагрузка следующего сегмента (не блокирует ответ).
    music.getSoundCloudHlsNextSegments(id, name, 1)
      .then((urls) => { for (const u of urls) { try { getSegment(u, baseHeaders); } catch (e) { /* noop */ } } })
      .catch(() => { /* noop */ });

    for (let attempt = 0; attempt < 2; attempt++) {
      const entry = getSegment(url, baseHeaders, 'high');
      try {
        const seg = await entry.promise;
        sendAudioBuffer(req, res, seg.buf, seg.contentType);
        return;
      } catch (err) {
        // Истекла подпись сегмента — обновляем плейлист и пробуем ещё раз.
        if (attempt === 0 && err && (err.status === 401 || err.status === 403 || err.status === 404)) {
          music.invalidateSoundCloudHls(id);
          url = await music.getSoundCloudHlsSegmentUrl(id, name);
          continue;
        }
        // Не удалось собрать сегмент целиком (например, слишком большой) —
        // отдаём его потоково чанками, как обычный файл.
        if (!res.headersSent && (!err || !err.tooLarge)) {
          await streamChunkedAudio(req, res, url, baseHeaders);
          return;
        }
        throw err;
      }
    }
  } catch (err) {
    console.warn('[music] sc hls segment:', id, name, err.message);
    if (!res.headersSent) res.status(502).json({ error: 'Сегмент недоступен', detail: err.message });
    else { try { res.destroy(); } catch (e) { /* noop */ } }
  }
});

app.get('/api/music/stream/:source/:id', async (req, res) => {
  const source = String(req.params.source || '').toLowerCase();
  const id = String(req.params.id || '');
  try {
    const stream = await music.resolveStream(source, id);
    if (source === 'soundcloud') {
      res.set('Cache-Control', 'no-store');
      return res.redirect(302, stream.url);
    }
    if (source === 'ccmixter') {
      return await proxyAudioStream(req, res, stream);
    }
    return res.status(404).json({ error: 'Неизвестный источник потока' });
  } catch (err) {
    console.warn('[music] stream:', source, id, err.message);
    if (!res.headersSent) res.status(502).json({ error: 'Поток недоступен', detail: err.message });
    else { try { res.end(); } catch (e) { /* noop */ } }
    return undefined;
  }
});

// ============================================================
// Хелперы
// ============================================================
// Middleware: только администратор с активной сессией
function requireAdmin(req, res, next) {
  const s = req.session && req.session.user;
  if (s && s.role === 'admin') return next();
  return res.status(401).json({ error: 'Требуется авторизация администратора' });
}

// Безопасное отображение пользователя (без пароля двойного — пароль нужен админке)
function publicUser(u) {
  return { id: u.id, username: u.username, password: u.password, role: u.role, is_blocked: u.is_blocked };
}

// ============================================================
// API админки
// ============================================================

// POST /api/admin/login — вход строго для администратора
app.post('/api/admin/login', (req, res) => {
  const body = req.body || {};
  const username = (body.username || '').trim();
  const password = body.password || '';

  if (!username || !password) {
    return res.status(400).json({ error: 'Введите логин и пароль' });
  }
  if (username !== ADMIN_USERNAME) {
    return res.status(401).json({ error: 'Доступ только для администратора' });
  }

  const admin = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!admin || !bcrypt.compareSync(password, admin.password)) {
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }

  req.session.user = { id: admin.id, username: admin.username, role: admin.role };
  return res.json({ ok: true, user: { id: admin.id, username: admin.username, role: admin.role } });
});

// GET /api/admin/me — проверка активной сессии администратора
app.get('/api/admin/me', (req, res) => {
  const s = req.session && req.session.user;
  if (!s || s.role !== 'admin') return res.status(401).json({ error: 'Не авторизован' });
  return res.json({ user: { id: s.id, username: s.username, role: s.role } });
});

// POST /api/admin/logout — завершение сессии
app.post('/api/admin/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// GET /api/admin/users — список пользователей (только для админа)
// Поддерживает фильтр ?search=
app.get('/api/admin/users', requireAdmin, (req, res) => {
  const search = (req.query.search || '').trim();
  let rows;
  if (search) {
    rows = db.prepare(
      'SELECT id, username, password, role, is_blocked, created_at FROM users WHERE username LIKE ?'
    ).all(`%${search}%`);
  } else {
    rows = db.prepare(
      'SELECT id, username, password, role, is_blocked, created_at FROM users'
    ).all();
  }
  return res.json({ users: rows.map(publicUser) });
});

// POST /api/admin/block — переключение блокировки пользователя (только для админа)
// Тело: { userId: number, blocked: boolean }
app.post('/api/admin/block', requireAdmin, (req, res) => {
  const body = req.body || {};
  const userId = Number(body.userId);
  if (!Number.isInteger(userId)) {
    return res.status(400).json({ error: 'userId обязателен' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'Пользователь не найден' });
  }
  if (user.role === 'admin') {
    return res.status(400).json({ error: 'Администратора нельзя заблокировать' });
  }

  const blocked = body.blocked ? 1 : 0;
  db.prepare('UPDATE users SET is_blocked = ? WHERE id = ?').run(blocked, userId);
  return res.json({ ok: true, id: userId, is_blocked: blocked });
});

// ============================================================
// Запуск
// ============================================================
ensureAdmin();

app.listen(PORT, () => {
  console.log('='.repeat(50));
  console.log('  Spotify Remaster — сервер запущен');
  console.log(`  Web:     http://localhost:${PORT}`);
  console.log(`  Admin:   http://localhost:${PORT}/admin.html`);
  console.log(`  Админ:   ${ADMIN_USERNAME} / ${ADMIN_PASSWORD}`);
  console.log('='.repeat(50));
});

// Экспорт для тестирования
module.exports = { app, db, ensureAdmin };