'use strict';

/* ============================================================
   Music API — бесплатные источники ПОЛНЫХ треков (без API-ключей)

   • SoundCloud (основной каталог) — поиск через web-клиент
     api-v2.soundcloud.com. clientId извлекается из m.soundcloud.com
     и кэшируется. 30-секундные обрывки (policy = SNIP) и
     незагружаемые треки отфильтровываются — остаются только полные.
     Поток HLS (fMP4/AAC) резолвится на сервере: плейлист и сегменты
     идут через /api/music/stream/soundcloud/:id/hls/... (локальный
     прокси, Range-чанки по 16 КБ); progressive MP3 — 302 на CDN.
   • Internet Archive (archive.org) — открытые netlabel-релизы и
     аудиоколлекции: полные MP3, поток отдаётся напрямую.
   • ccMixter — библиотека Creative Commons ремиксов и инструменталов:
     полные MP3, поток проксируется сервером (нужен Referer).

   Explicit-треки не фильтруются: пользователь видит пометку E.
   Все запросы идут с сервера и кэшируются в памяти.
   ============================================================ */

const SC_HOME = 'https://m.soundcloud.com/';
const SC_API = 'https://api-v2.soundcloud.com';
const IA_SEARCH = 'https://archive.org/advancedsearch.php';
const IA_METADATA = 'https://archive.org/metadata/';
const CCMIXTER_API = 'https://ccmixter.org/api/query';
const CCMIXTER_REFERER = 'https://ccmixter.org/';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CACHE_TTL = {
  search: 2 * 60 * 1000,
  scStream: 5 * 60 * 1000,
  scClient: 30 * 60 * 1000,
  ia: 10 * 60 * 1000,
  cc: 10 * 60 * 1000,
  wave: 90 * 1000,
  mixes: 10 * 60 * 1000
};
const MAX_CACHE_ENTRIES = 400;
const cache = new Map();
const pending = new Map();

/* ---------- Кэш и HTTP ---------- */

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  // Продлеваем жизнь часто используемых записей (LRU-подобное поведение)
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
}

function cacheSet(key, value, ttl) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, expires: Date.now() + ttl });
}

async function withCache(key, ttl, loader) {
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;
  if (pending.has(key)) return pending.get(key);
  const promise = (async () => {
    const value = await loader();
    cacheSet(key, value, ttl);
    return value;
  })();
  pending.set(key, promise);
  try {
    return await promise;
  } finally {
    pending.delete(key);
  }
}

// Забирает URL целиком (заголовки + тело) с общим таймаутом.
// Возвращает { res, body: Buffer }.
async function fetchTimed(url, options = {}, timeout = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      ...options,
      // Connection: close — переиспользованные keep-alive сокеты в таких сетях
      // иногда «повисают» до таймаута; новое соединение на запрос надёжнее.
      headers: { Connection: 'close', ...(options.headers || {}) },
      signal: controller.signal
    });
    const body = Buffer.from(await res.arrayBuffer());
    return { res, body };
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('Источник не ответил вовремя');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, { timeout = 10000, headers = {} } = {}) {
  const { res, body } = await fetchTimed(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': BROWSER_UA,
      ...headers
    }
  }, timeout);
  const text = body.toString('utf8');
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`Некорректный ответ API (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const msg = data && (data.error || (data.errors && data.errors[0] && data.errors[0].error_message));
    throw new Error(msg ? String(msg) : `HTTP ${res.status}`);
  }
  return data;
}

/* ---------- Нормализация ---------- */

function clean(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function normalizeKey(value) {
  return clean(value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trackKey(track) {
  return `${normalizeKey(track.title)}|${normalizeKey(track.artist)}`;
}

const EXPLICIT_RE = /\bexplicit\b|\(explicit\)|\[explicit\]|parental advisory|ненорматив/i;

function looksExplicit(text) {
  return EXPLICIT_RE.test(String(text || ''));
}

// Эвристики для SoundCloud (у него нет жанровых фильтров и флага языка):
const CYRILLIC_RE = /[а-яё]/i;
const INSTRUMENTAL_HINT_RE = /instrumental|inst\.|beat|beats|lofi|lo-fi|jazz|piano|ambient|chill|cinematic|focus|study|sleep|meditation|classical|orchestral|soundtrack|guitar|synth|house|techno|downtempo|trip hop|idm|drone|acoustic|neoclassical|no vocals|без слов|эмбиент|инструментал|джаз|пианино|рояль|саундтрек|оркестр/i;
const VOCAL_HINT_RE = /(feat\.?|ft\.?|vocals?|вокал|поёт|поет|singer|lyrics|текст песни|перевод|караоке|karaoke)/i;

function matchesScFilter(track, filter) {
  if (!filter) return true;
  if (filter === 'latin') return !CYRILLIC_RE.test(`${track.title} ${track.artist}`);
  if (filter === 'instrumental') {
    const text = track._searchText || `${track.title} ${track.artist}`;
    return INSTRUMENTAL_HINT_RE.test(text) && !VOCAL_HINT_RE.test(text);
  }
  return true;
}

function providerSummary(tracks) {
  const counts = {};
  for (const t of tracks) {
    if (!t || !t.source) continue;
    counts[t.source] = (counts[t.source] || 0) + 1;
  }
  const sources = Object.keys(counts);
  if (!sources.length) return { provider: null, providers: counts };
  if (sources.length === 1) return { provider: sources[0], providers: counts };
  return { provider: 'mixed', providers: counts };
}

/* ============================================================
   SoundCloud — полные треки (HLS)
   ============================================================ */

let scClientCache = { id: '', expiresAt: 0 };
let scClientPromise = null;

async function loadSoundCloudClientId() {
  const { res, body } = await fetchTimed(SC_HOME, {
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent': BROWSER_UA
    }
  }, 12000);
  if (!res.ok) throw new Error(`SoundCloud home HTTP ${res.status}`);
  const html = body.toString('utf8');
  const next = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  const source = next ? next[1] : html;
  const m = source.match(/"clientId"\s*:\s*"([^"]+)"/);
  if (!m) throw new Error('SoundCloud: client_id не найден');
  scClientCache = { id: m[1], expiresAt: Date.now() + CACHE_TTL.scClient };
  return m[1];
}

async function getSoundCloudClientId(force = false) {
  if (force) {
    scClientCache = { id: '', expiresAt: 0 };
    scClientPromise = null;
  }
  if (!force && scClientCache.id && scClientCache.expiresAt > Date.now()) return scClientCache.id;
  if (!scClientPromise) {
    scClientPromise = loadSoundCloudClientId().finally(() => { scClientPromise = null; });
  }
  return scClientPromise;
}

async function scApiGet(path, params = {}, options = {}) {
  const timeout = options.timeout || 10000;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const cid = await getSoundCloudClientId(attempt > 0);
    const qs = new URLSearchParams();
    Object.keys(params || {}).forEach((key) => {
      const value = params[key];
      if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
    });
    qs.set('client_id', cid);
    const { res, body } = await fetchTimed(`${SC_API}${path}?${qs.toString()}`, {
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA }
    }, timeout);
    let data = null;
    try { data = JSON.parse(body.toString('utf8')); } catch (err) { data = null; }
    if (res.ok && data) return data;
    lastErr = new Error(`SoundCloud HTTP ${res.status}`);
    // 401/403 — скорее всего протух client_id: обновляем и пробуем ещё раз
    if (attempt === 0 && (res.status === 401 || res.status === 403)) continue;
    throw lastErr;
  }
  throw lastErr || new Error('SoundCloud недоступен');
}

// Выбираем транскодинг. Приоритет — HLS AAC (audio/mp4, 160k → 96k): он отдаётся
// с playback.media-streaming.soundcloud.cloud и стабильно играется в браузере.
// Progressive MP3 (cf-media.sndcdn.com) — только если HLS почему-то нет.
function scPickTranscoding(raw) {
  const list = (raw && raw.media && Array.isArray(raw.media.transcodings)) ? raw.media.transcodings : [];
  const usable = list.filter((t) => t && t.url && t.format && !t.snipped &&
    (t.format.protocol === 'hls' || t.format.protocol === 'progressive'));
  if (!usable.length) return null;
  const score = (t) => {
    const mime = String(t.format.mime_type || '');
    const preset = `${t.preset || ''} ${t.quality || ''}`;
    let s = 0;
    if (t.format.protocol === 'hls') s += 50;
    if (/audio\/mp4/i.test(mime)) s += 30;
    if (/aac_160k|aac_256k/.test(preset)) s += 12;
    else if (/aac_96k/.test(preset)) s += 6;
    if (/mpeg/i.test(mime)) s += 2;
    return s;
  };
  return usable.slice().sort((a, b) => score(b) - score(a))[0];
}

function normalizeSoundCloudTrack(raw) {
  if (!raw || !raw.id) return null;
  if (raw.streamable === false) return null;
  const policy = String(raw.policy || '').toUpperCase();
  if (policy === 'SNIP' || policy === 'BLOCK') return null;
  const duration = Math.round((Number(raw.duration) || 0) / 1000);
  if (duration < 45 || duration > 20 * 60) return null;
  const tr = scPickTranscoding(raw);
  if (!tr) return null;

  const pm = raw.publisher_metadata || {};
  const title = clean(raw.title) || 'Без названия';
  const artist = clean(pm.artist) || clean(raw.user && (raw.user.username || raw.user.full_name)) || 'Неизвестный исполнитель';
  let thumb = String(raw.artwork_url || (raw.user && raw.user.avatar_url) || '');
  // Крупную обложку (-t500x500) отдаёт только artwork_url; у аватаров
  // пользователей часто есть лишь -large, поэтому аватары не трогаем.
  if (raw.artwork_url) thumb = thumb.replace(/-large\.(jpg|jpeg|png)/i, '-t500x500.$1');
  if (!/^https?:\/\//i.test(thumb)) thumb = '';
  // Обложки SoundCloud лежат на i1–i4.sndcdn.com, которые в некоторых сетях
  // недоступны напрямую — проксируем их через /api/music/art (сервер + wsrv.nl).
  if (/^https:\/\/i[1-4]\.sndcdn\.com\//i.test(thumb)) {
    thumb = '/api/music/art?u=' + encodeURIComponent(thumb);
  }
  const id = String(raw.id);
  const isHls = tr.format.protocol === 'hls';

  const track = {
    id: `sc:${id}`,
    source: 'soundcloud',
    sourceId: id,
    title,
    artist,
    album: clean(pm.album_title || pm.release_title || ''),
    thumbnail: thumb,
    duration,
    // HLS идёт через локальный плейлист и чанковый прокси сегментов,
    // progressive MP3 — через 302 на подписанный URL.
    streamUrl: isHls
      ? `/api/music/stream/soundcloud/${encodeURIComponent(id)}/hls/playlist.m3u8`
      : `/api/music/stream/soundcloud/${encodeURIComponent(id)}`,
    hls: isHls,
    fullTrack: true,
    explicit: Boolean(pm.explicit) || looksExplicit(`${title} ${raw.tag_list || ''}`),
    link: clean(raw.permalink_url || '')
  };
  // Служебный текст для эвристик (не попадает в JSON-ответ)
  Object.defineProperty(track, '_searchText', {
    value: `${title} ${raw.tag_list || ''} ${raw.genre || ''}`.toLowerCase(),
    enumerable: false
  });
  return track;
}

async function scSearch(rawQuery, limit = 30, options = {}) {
  const q = clean(rawQuery).slice(0, 140);
  if (!q) return [];
  const lim = Math.max(1, Math.min(Number(limit) || 30, 50));
  const filter = options.filter === 'latin' || options.filter === 'instrumental' ? options.filter : '';
  const key = `sc:search:${filter}:${lim}:${q.toLowerCase()}`;
  return withCache(key, CACHE_TTL.search, async () => {
    // Просим с запасом: часть выдачи может оказаться 30-секундными обрывками (SNIP)
    const ask = Math.min(50, Math.max(lim + 15, 30));
    const data = await scApiGet('/search/tracks', { q, limit: ask, linked_partitioning: 1 });
    const coll = Array.isArray(data.collection) ? data.collection : [];
    const seen = new Set();
    const out = [];
    for (const raw of coll) {
      const t = normalizeSoundCloudTrack(raw);
      if (!t || seen.has(t.id)) continue;
      if (!matchesScFilter(t, filter)) continue;
      seen.add(t.id);
      out.push(t);
      if (out.length >= lim) break;
    }
    return out;
  });
}

function artistRank(track, wanted) {
  const name = normalizeKey(track.artist);
  const title = normalizeKey(track.title);
  if (name && (name === wanted || name.includes(wanted) || wanted.includes(name))) return 0;
  if (new RegExp('^' + escapeRegExp(wanted) + '\\s+').test(title)) return 1;
  if (title.includes(wanted)) return 2;
  return 3;
}

async function scArtistTracks(artist, limit = 5) {
  const wanted = normalizeKey(artist);
  const lim = Math.max(1, Math.min(Number(limit) || 5, 10));
  const list = await scSearch(artist, Math.max(lim * 4, 16));
  if (!wanted || !list.length) return list.slice(0, lim);
  const ranked = list.map((t, i) => ({ t, i, r: artistRank(t, wanted) }));
  const matched = ranked.filter((x) => x.r <= 2).sort((a, b) => (a.r - b.r) || (a.i - b.i)).map((x) => x.t);
  if (!matched.length) return list.slice(0, lim);
  return matched.slice(0, lim);
}

async function scResolveStream(trackId) {
  const id = String(trackId || '').replace(/[^\d]/g, '');
  if (!id) throw new Error('Некорректный идентификатор трека');
  return withCache(`sc:stream:${id}`, CACHE_TTL.scStream, async () => {
    const data = await scApiGet(`/tracks/${id}`, {}, { timeout: 9000 });
    if (!data || data.streamable === false) throw new Error('Трек недоступен');
    const policy = String(data.policy || '').toUpperCase();
    if (policy === 'SNIP' || policy === 'BLOCK') throw new Error('Полная версия трека недоступна');
    const tr = scPickTranscoding(data);
    if (!tr) throw new Error('Нет доступного потока');

    const base = tr.url.indexOf('//') === 0 ? 'https:' + tr.url : tr.url;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const cid = await getSoundCloudClientId(attempt > 0);
      const url = base + (base.indexOf('?') >= 0 ? '&' : '?') + 'client_id=' + encodeURIComponent(cid);
      try {
        const { res, body } = await fetchTimed(url, { headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA } }, 9000);
        let json = null;
        try { json = JSON.parse(body.toString('utf8')); } catch (e) { json = null; }
        if (res.ok && json && json.url) return { url: json.url, hls: tr.format.protocol === 'hls' };
        lastErr = new Error(`SoundCloud stream HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('SoundCloud не выдал ссылку на поток');
  });
}

/* ---------- HLS-плейлист SoundCloud через локальный прокси ----------
   Подписанный плейлист отдаётся с playback.media-streaming.soundcloud.cloud
   (AAC) или cf-hls-media.sndcdn.com (старые MP3-треки). Мы забираем его,
   переписываем ссылки init/сегментов на /api/music/stream/soundcloud/:id/hls/:name
   и отдаём браузеру. Сегменты сервер скачивает Range-чанками по 16 КБ:
   это надёжно работает даже там, где крупные ответы CDN обрываются. */

const SC_HLS_TTL = 4 * 60 * 1000;

function scHlsId(rawId) {
  const id = String(rawId || '').replace(/[^\d]/g, '');
  if (!id) throw new Error('Некорректный идентификатор трека');
  return id;
}

// Забирает подписанный m3u8 у SoundCloud. Ошибка помечается статусом,
// чтобы вызывающий код мог переразрешить поток при истёкшей подписи.
async function fetchScPlaylist(id) {
  const stream = await scResolveStream(id);
  if (!stream.hls) throw new Error('Трек не является HLS-потоком');
  const { res, body } = await fetchTimed(stream.url, {
    headers: { Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, */*', 'User-Agent': BROWSER_UA }
  }, 10000);
  if (!res.ok) {
    const e = new Error(`SoundCloud playlist HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return { text: body.toString('utf8'), base: stream.url };
}

function loadScHlsPlaylist(id) {
  return withCache(`sc:hlspl:${id}`, SC_HLS_TTL, async () => {
    let got;
    try {
      got = await fetchScPlaylist(id);
    } catch (err) {
      // Подпись на плейлист живёт недолго: если CDN ответил 401/403/404,
      // сбрасываем и поток, и плейлист и пробуем получить свежие ссылки.
      if (err && (err.status === 401 || err.status === 403 || err.status === 404)) {
        invalidateSoundCloudHls(id);
        got = await fetchScPlaylist(id);
      } else {
        throw err;
      }
    }
    const { text, base } = got;
    const map = new Map();
    const used = new Set();
    const localUrl = (name) => `/api/music/stream/soundcloud/${id}/hls/${encodeURIComponent(name)}`;

    const register = (uri) => {
      const abs = new URL(uri, base).toString();
      const pathname = new URL(abs).pathname;
      let name = pathname.split('/').filter(Boolean).pop() || 'segment';
      name = name.replace(/[^A-Za-z0-9._-]/g, '_');
      if (used.has(name)) {
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let k = 2;
        while (used.has(`${stem}-${k}${ext}`)) k++;
        name = `${stem}-${k}${ext}`;
      }
      used.add(name);
      map.set(name, abs);
      return localUrl(name);
    };

    const lines = text.split(/\r?\n/).map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        if (/URI="/.test(trimmed)) return line.replace(/URI="([^"]+)"/g, (m, uri) => 'URI="' + register(uri) + '"');
        return line;
      }
      return register(trimmed);
    });

    return { text: lines.join('\n'), map };
  });
}

async function getSoundCloudHlsPlaylist(rawId) {
  const id = scHlsId(rawId);
  const entry = await loadScHlsPlaylist(id);
  return entry.text;
}

function invalidateSoundCloudHls(rawId) {
  const id = String(rawId || '').replace(/[^\d]/g, '');
  if (!id) return;
  // Плейлист и подписанный поток получаем заново: их подписи истекают вместе.
  cache.delete(`sc:hlspl:${id}`);
  cache.delete(`sc:stream:${id}`);
}

async function getSoundCloudHlsSegmentUrl(rawId, rawName) {
  const id = scHlsId(rawId);
  const name = String(rawName || '');
  if (!name) throw new Error('Не указан сегмент');
  let entry = await loadScHlsPlaylist(id);
  let url = entry.map.get(name);
  if (!url) {
    // Плейлист мог протухнуть (истекла подпись) — перезагружаем принудительно.
    invalidateSoundCloudHls(id);
    entry = await loadScHlsPlaylist(id);
    url = entry.map.get(name);
  }
  if (!url) throw new Error('Сегмент не найден в плейлисте');
  return url;
}

// Подписанные URL следующих сегментов после name — для фоновой предзагрузки.
async function getSoundCloudHlsNextSegments(rawId, rawName, ahead = 2) {
  const id = scHlsId(rawId);
  const name = String(rawName || '');
  const entry = await loadScHlsPlaylist(id);
  const names = Array.from(entry.map.keys());
  const idx = names.indexOf(name);
  if (idx < 0) return [];
  const n = Math.max(1, Math.min(Number(ahead) || 2, 4));
  return names.slice(idx + 1, idx + 1 + n).map((key) => entry.map.get(key)).filter(Boolean);
}

/* ---------- Обложки SoundCloud (кэш + wsrv.nl) ---------- */

async function fetchArtwork(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!/^https:\/\/i[1-4]\.sndcdn\.com\/[^\s]+$/i.test(url)) throw new Error('Домен изображения не разрешён');
  return withCache(`art:${url}`, 30 * 60 * 1000, async () => {
    // Варианты размера: у части картинок нет -t500x500, у других — только он.
    const candidates = [url];
    for (const [from, to] of [['-t500x500.', '-large.'], ['-large.', '-t500x500.']]) {
      if (url.includes(from)) {
        const alt = url.replace(from, to);
        if (!candidates.includes(alt)) candidates.push(alt);
      }
    }
    // 1) Пробуем через wsrv.nl — он доступен даже там, где i1.sndcdn.com не открывается.
    for (const cand of candidates) {
      try {
        // 300×300 (~9 КБ) — хватает для карточек и плеера, и такие ответы приходят стабильнее крупных.
        const wsrv = 'https://wsrv.nl/?url=' + encodeURIComponent(cand) + '&w=300&h=300&fit=cover&output=jpg';
        const { res, body } = await fetchTimed(wsrv, { headers: { Accept: 'image/*', 'User-Agent': BROWSER_UA } }, 4500);
        if (res.ok) {
          const type = String(res.headers.get('content-type') || '');
          if (/^image\//i.test(type) && body.length > 100 && body.length < 3 * 1024 * 1024) return { type, data: body };
        }
      } catch (err) { /* пробуем следующий вариант */ }
    }
    // 2) Напрямую (сработает в сетях без блокировки sndcdn).
    const { res, body } = await fetchTimed(url, { headers: { Accept: 'image/*', 'User-Agent': BROWSER_UA } }, 2500);
    if (!res.ok) throw new Error(`Artwork HTTP ${res.status}`);
    const type = String(res.headers.get('content-type') || 'image/jpeg');
    if (!/^image\//i.test(type) || !body.length) throw new Error('Некорректное изображение');
    return { type, data: body };
  });
}

/* ---------- Обложки Internet Archive (через сервер: стабильнее и без CORS для canvas) ---------- */

async function fetchArchiveArtwork(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!/^https:\/\/archive\.org\/services\/img\/[A-Za-z0-9._%\-]+$/i.test(url)) throw new Error('Домен изображения не разрешён');
  return withCache(`art:ia:${url}`, 30 * 60 * 1000, async () => {
    const { res, body } = await fetchTimed(url, { headers: { Accept: 'image/*', 'User-Agent': BROWSER_UA } }, 7000);
    if (!res.ok) throw new Error(`Artwork HTTP ${res.status}`);
    if (res.url && /notfound/i.test(res.url)) throw new Error('Обложка не найдена');
    const type = String(res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    if (!/^image\//i.test(type) || body.length < 100 || body.length > 4 * 1024 * 1024) throw new Error('Некорректное изображение');
    return { type, data: body };
  });
}

/* ---------- Текст песни: LRCLIB (с синхронизацией) + lyrics.ovh, кэш ---------- */

const LYRICS_UA = 'SpotifyRemaster/1.0 (local music player)';

function tidyLyricsTitle(raw) {
  let t = clean(raw);
  t = t.replace(/\s*[\(\[][^\)\]]*(remaster|remastered|lyrics|audio|official|video|hd|hq|prod\.?|free|download|bonus|deluxe|explicit|clean|mono|stereo|anniversary|edition|version|live|acoustic|instrumental)[^\)\]]*[\)\]]/gi, ' ');
  t = t.replace(/\s*[-–—]\s*(official\s*(video|audio|lyrics)?|lyrics|audio|remaster(ed)?|hd|hq|prod\.?.*)$/i, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t || clean(raw);
}

function tidyLyricsArtist(raw) {
  let a = clean(raw);
  a = a.replace(/\s*[\(\[][^\)\]]*(official|topic|vevo|records?|music|audio)[^\)\]]*[\)\]]/gi, ' ');
  a = a.replace(/\s*[-–—]\s*(official|topic|music|vevo|records?).*$/i, ' ');
  a = a.replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, ' ');
  a = a.replace(/\s+/g, ' ').trim();
  return a || clean(raw);
}

function simpleLyricsArtist(raw) {
  return tidyLyricsArtist(raw).replace(/\s*[,&]\s*.*$/, '').trim();
}

function lyricsNorm(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s*[-–—]\s*(remaster(ed)?|official.*|lyrics.*|audio.*|hd|hq|prod\.?.*)$/i, ' ')
    .replace(/\b(feat\.?|ft\.?|featuring)\b.*$/i, ' ')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim();
}

function lrclibSearch(params) {
  const qs = new URLSearchParams(params).toString();
  return fetchJson('https://lrclib.net/api/search?' + qs, {
    timeout: 6500,
    headers: { Accept: 'application/json', 'User-Agent': LYRICS_UA }
  }).then((data) => (Array.isArray(data) ? data : []));
}

function scoreLyricsCandidate(candidate, artistRaw, titleRaw, duration) {
  if (!candidate) return -Infinity;
  const titleN = lyricsNorm(tidyLyricsTitle(titleRaw));
  const candTitleN = lyricsNorm(candidate.trackName || candidate.name);
  const artistN = lyricsNorm(tidyLyricsArtist(artistRaw));
  const candArtistN = lyricsNorm(candidate.artistName);
  if (!candTitleN) return -Infinity;

  let titleScore;
  if (titleN && candTitleN === titleN) titleScore = 60;
  else if (titleN && candTitleN.includes(titleN)) titleScore = 46;
  else if (titleN && titleN.includes(candTitleN)) titleScore = 36;
  else {
    const a = titleN.split(' ').filter(Boolean);
    const b = new Set(candTitleN.split(' ').filter(Boolean));
    let inter = 0;
    a.forEach((w) => { if (b.has(w)) inter++; });
    titleScore = a.length ? (inter / a.length) * 38 : 0;
  }
  if (titleScore < 14) return -Infinity;

  let artistScore = 0;
  if (artistN && candArtistN) {
    if (candArtistN.includes(artistN) || artistN.includes(candArtistN)) artistScore = 20;
    else {
      const a = artistN.split(' ').filter(Boolean);
      const b = new Set(candArtistN.split(' ').filter(Boolean));
      let inter = 0;
      a.forEach((w) => { if (b.has(w)) inter++; });
      artistScore = a.length ? Math.min(16, (inter / a.length) * 18) : 0;
    }
  }

  let durScore = 4;
  const want = Number(duration) || 0;
  const got = Number(candidate.duration) || 0;
  if (want > 0 && got > 0) {
    const diff = Math.abs(want - got);
    if (diff <= 4) durScore = 16;
    else if (diff <= 12) durScore = 10;
    else if (diff <= 30) durScore = 4;
    else if (diff > 80) durScore = -8;
  }

  const synced = Boolean(candidate.syncedLyrics && String(candidate.syncedLyrics).trim());
  const plain = Boolean(candidate.plainLyrics && String(candidate.plainLyrics).trim());
  const extra = (synced ? 10 : 0) + (plain ? 4 : 0) + (candidate.instrumental ? -35 : 0);
  return titleScore + artistScore + durScore + extra;
}

function pickLyricsCandidate(pool, artistRaw, titleRaw, duration) {
  let best = null;
  let bestScore = 40;
  pool.forEach((candidate) => {
    const score = scoreLyricsCandidate(candidate, artistRaw, titleRaw, duration);
    if (score > bestScore) { best = candidate; bestScore = score; }
  });
  return best;
}

function lrcToPlain(lrc) {
  return String(lrc || '').split(/\r?\n/).map((line) =>
    line.replace(/\[[^\]]*\]/g, '').replace(/<[^>]*>/g, '').trim()
  ).filter(Boolean).join('\n');
}

async function fetchFromLyricsOvh(artist, title) {
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
  const data = await fetchJson(url, { timeout: 6000, headers: { Accept: 'application/json' } });
  const text = String((data && data.lyrics) || '')
    .replace(/\r\n/g, '\n')
    .replace(/^Paroles de la chanson[^\n]*\n/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text || text.length < 20) throw new Error('Текст не найден');
  return {
    lyrics: text.slice(0, 20000),
    synced: '',
    artist,
    title,
    source: 'lyrics.ovh',
    instrumental: false
  };
}

async function fetchLyrics(rawArtist, rawTitle, rawDuration) {
  const artistRaw = clean(rawArtist);
  const titleRaw = clean(rawTitle);
  if (!artistRaw || !titleRaw) throw new Error('Не указаны исполнитель и название');
  const title = tidyLyricsTitle(titleRaw);
  const artist = tidyLyricsArtist(artistRaw);
  const artistSimple = simpleLyricsArtist(artistRaw);
  const duration = Math.max(0, Math.round(Number(rawDuration) || 0));
  const key = `lyrics:v2:${artist.toLowerCase()}|${title.toLowerCase()}|${Math.round(duration / 5) * 5}`;

  return withCache(key, 6 * 60 * 60 * 1000, async () => {
    // 1) LRCLIB — открытая база с обычными и синхронизированными (LRC) текстами.
    const pool = [];
    const seen = new Set();
    const add = (list) => {
      (list || []).forEach((item) => {
        if (!item) return;
        const id = item.id || `${item.artistName}|${item.trackName}|${item.duration}`;
        if (seen.has(id)) return;
        seen.add(id);
        pool.push(item);
      });
    };
    const queries = [
      { artist_name: artist, track_name: title },
      { q: (artist + ' ' + title).trim() }
    ];
    if (artistSimple && artistSimple !== artist) {
      queries.push({ artist_name: artistSimple, track_name: title });
    }
    const settled = await Promise.allSettled(queries.map((q) => lrclibSearch(q)));
    settled.forEach((r) => { if (r.status === 'fulfilled') add(r.value); });

    let best = pickLyricsCandidate(pool, artistRaw, titleRaw, duration);
    if (!best) {
      // Вторая попытка — свободный поиск по названию (иногда исполнитель в теге указан иначе).
      try {
        const more = await lrclibSearch({ q: title });
        add(more);
        if (artistSimple) add(await lrclibSearch({ q: (artistSimple + ' ' + title).trim() }));
        best = pickLyricsCandidate(pool, artistRaw, titleRaw, duration);
      } catch (err) { /* переходим к резервному источнику */ }
    }

    if (best) {
      const synced = String(best.syncedLyrics || '').trim();
      let plain = String(best.plainLyrics || '').trim();
      if (!plain && synced) plain = lrcToPlain(synced);
      const instrumental = Boolean(best.instrumental) || (!plain && !synced);
      return {
        lyrics: plain.replace(/\r\n/g, '\n').slice(0, 20000),
        synced: synced.slice(0, 30000),
        artist,
        title,
        source: 'LRCLIB',
        instrumental,
        matched: {
          artist: best.artistName || '',
          title: best.trackName || best.name || '',
          duration: Number(best.duration) || 0
        }
      };
    }

    // 2) Резерв — lyrics.ovh (обычный текст без таймкодов).
    try {
      return await fetchFromLyricsOvh(artist, title);
    } catch (err) {
      throw new Error('Текст не найден: LRCLIB и lyrics.ovh не дали результата');
    }
  });
}

/* ============================================================
   Internet Archive — открытые релизы netlabel'ов, полные MP3
   ============================================================ */

function parseClockDuration(value) {
  if (value == null) return 0;
  const s = String(value).trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !isFinite(n))) return 0;
  if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1]);
  if (parts.length === 3) return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  return 0;
}

function iaCleanQuery(text) {
  return clean(text)
    .replace(/[^\p{L}\p{N}\s'-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

async function iaSearchItems(query, rows = 5) {
  const q = iaCleanQuery(query);
  if (!q) return [];
  const lim = Math.max(1, Math.min(Number(rows) || 5, 12));
  const key = `ia:search:${lim}:${q.toLowerCase()}`;
  return withCache(key, CACHE_TTL.ia, async () => {
    const params = new URLSearchParams();
    params.set('q', `mediatype:audio AND collection:(netlabels OR audio_music) AND (${q})`);
    params.append('fl[]', 'identifier');
    params.append('fl[]', 'title');
    params.append('fl[]', 'creator');
    params.append('fl[]', 'downloads');
    params.append('sort[]', 'downloads desc');
    params.set('rows', String(lim));
    params.set('page', '1');
    params.set('output', 'json');
    const data = await fetchJson(`${IA_SEARCH}?${params.toString()}`, { timeout: 12000 });
    const docs = (data && data.response && Array.isArray(data.response.docs)) ? data.response.docs : [];
    return docs
      .map((d) => ({
        identifier: clean(d.identifier),
        title: clean(Array.isArray(d.title) ? d.title[0] : d.title),
        creator: clean(Array.isArray(d.creator) ? d.creator[0] : d.creator),
        downloads: Number(d.downloads) || 0
      }))
      .filter((d) => d.identifier);
  });
}

function iaMetadata(identifier) {
  return withCache(`ia:meta:${identifier}`, CACHE_TTL.ia, () => fetchJson(IA_METADATA + encodeURIComponent(identifier), { timeout: 12000 }));
}

function prettyFileTitle(name) {
  return clean(String(name || '')
    .replace(/^.*\//, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/_(64kb|128|192|256|vbr)$/i, '')
    .replace(/_/g, ' ')
    .replace(/^\d+\s*[-.]\s*/, ''));
}

async function iaItemTracks(identifier, maxTracks = 4) {
  const id = String(identifier || '').trim();
  if (!id) return [];
  const data = await iaMetadata(id);
  const md = (data && data.metadata) || {};
  const files = Array.isArray(data && data.files) ? data.files : [];
  const itemTitle = clean(Array.isArray(md.title) ? md.title[0] : md.title);
  const itemCreator = clean(Array.isArray(md.creator) ? md.creator[0] : md.creator);

  const candidates = [];
  for (const f of files) {
    if (!f || !f.name || !/\.mp3$/i.test(f.name)) continue;
    if (/_sample\.mp3$/i.test(f.name)) continue;
    const format = String(f.format || '');
    if (!/mp3/i.test(format)) continue;
    if (/64kbps|32kbps/i.test(format)) continue;
    const seconds = parseClockDuration(f.length);
    if (seconds < 45 || seconds > 20 * 60) continue;
    let score = 0;
    if (/vbr/i.test(format)) score += 10;
    if (/128|192|256|320/.test(format)) score += 5;
    if (f.original === 'true' || f.original === true) score += 3;
    candidates.push({ f, seconds, score });
  }

  // Один и тот же трек может лежать в нескольких битрейтах — оставляем лучший
  const byBase = new Map();
  for (const item of candidates) {
    const base = String(item.f.name).replace(/^.*\//, '').replace(/\.mp3$/i, '').replace(/_(64kb|128|192|256|vbr)$/i, '').toLowerCase();
    const prev = byBase.get(base);
    if (!prev || item.score > prev.score) byBase.set(base, item);
  }

  const picked = Array.from(byBase.values())
    .sort((a, b) => {
      const ta = parseFloat(a.f.track);
      const tb = parseFloat(b.f.track);
      const na = isFinite(ta) ? ta : 1e6;
      const nb = isFinite(tb) ? tb : 1e6;
      if (na !== nb) return na - nb;
      return String(a.f.name).localeCompare(String(b.f.name));
    })
    .slice(0, Math.max(1, Math.min(Number(maxTracks) || 4, 8)));

  return picked.map(({ f, seconds }) => {
    const fileName = String(f.name);
    const baseName = fileName.replace(/^.*\//, '').replace(/\.mp3$/i, '');
    let title = clean(f.title);
    if (!title || /\.mp3$/i.test(title) || normalizeKey(title) === normalizeKey(baseName)) {
      title = prettyFileTitle(fileName);
    }
    const artist = clean(f.artist) || itemCreator || 'Неизвестный исполнитель';
    return {
      id: `ia:${id}:${fileName}`,
      source: 'archive',
      sourceId: `${id}/${fileName}`,
      title: title || 'Без названия',
      artist,
      album: itemTitle.slice(0, 90),
      thumbnail: '/api/music/art?u=' + encodeURIComponent(`https://archive.org/services/img/${encodeURIComponent(id)}`),
      duration: seconds,
      streamUrl: `https://archive.org/download/${encodeURIComponent(id)}/${fileName.split('/').map(encodeURIComponent).join('/')}`,
      hls: false,
      fullTrack: true,
      explicit: looksExplicit(`${title} ${itemTitle}`),
      link: `https://archive.org/details/${encodeURIComponent(id)}`
    };
  });
}

async function iaSearch(rawQuery, limit = 12) {
  const q = iaCleanQuery(rawQuery);
  if (!q) return [];
  const lim = Math.max(1, Math.min(Number(limit) || 12, 30));
  const key = `ia:tracks:${lim}:${q.toLowerCase()}`;
  return withCache(key, CACHE_TTL.ia, async () => {
    const itemCount = Math.max(2, Math.min(6, Math.ceil(lim / 3) + 1));
    const items = await iaSearchItems(q, itemCount);
    if (!items.length) return [];
    const perItem = Math.max(2, Math.min(5, Math.ceil(lim / items.length) + 1));
    const lists = await Promise.all(items.map((it) => iaItemTracks(it.identifier, perItem).catch(() => [])));

    const out = [];
    const seen = new Set();
    const maxLen = lists.reduce((m, l) => Math.max(m, l.length), 0);
    for (let i = 0; i < maxLen && out.length < lim; i++) {
      for (const list of lists) {
        const t = list[i];
        if (!t || seen.has(t.id)) continue;
        seen.add(t.id);
        out.push(t);
        if (out.length >= lim) break;
      }
    }
    return out;
  });
}

/* ============================================================
   ccMixter — Creative Commons ремиксы и инструменталы (полные MP3)
   ============================================================ */

function ccPickMp3(files) {
  const list = Array.isArray(files) ? files : [];
  const mp3 = list.filter((f) => {
    if (!f || !f.download_url) return false;
    const info = f.file_format_info || {};
    const media = String(info['media-type'] || 'audio').toLowerCase();
    return media === 'audio' && (/\.mp3(\?|$)/i.test(f.download_url) || String(f.file_nicname || '').toLowerCase() === 'mp3');
  });
  if (!mp3.length) return null;
  const score = (f) => {
    const fmt = String((f.file_format_info || {})['format-name'] || '');
    let s = 0;
    if (String(f.file_nicname || '').toLowerCase() === 'mp3') s += 3;
    if (/mp3/i.test(fmt)) s += 2;
    if (/vbr|256|192|320|128/.test(fmt)) s += 1;
    return s;
  };
  return mp3.slice().sort((a, b) => score(b) - score(a))[0];
}

function normalizeCcTrack(raw) {
  if (!raw || !raw.upload_id) return null;
  const f = ccPickMp3(raw.files);
  if (!f) return null;
  const duration = parseClockDuration(f.file_format_info && f.file_format_info.ps);
  if (duration < 45 || duration > 20 * 60) return null;
  const id = String(raw.upload_id);
  const title = clean(raw.upload_name) || 'Без названия';
  return {
    id: `cc:${id}`,
    source: 'ccmixter',
    sourceId: id,
    title,
    artist: clean(raw.user_name) || 'ccMixter',
    album: 'ccMixter',
    thumbnail: '',
    duration,
    streamUrl: `/api/music/stream/ccmixter/${encodeURIComponent(id)}`,
    hls: false,
    fullTrack: true,
    explicit: looksExplicit(`${title} ${raw.upload_tags || ''}`),
    link: clean(raw.file_page_url || '')
  };
}

async function ccQuery(params) {
  const qs = new URLSearchParams({ f: 'json', ...params });
  return fetchJson(`${CCMIXTER_API}?${qs.toString()}`, { timeout: 12000 });
}

async function ccSearch(rawQuery, limit = 8, options = {}) {
  const q = clean(rawQuery).slice(0, 80);
  if (!q) return [];
  const lim = Math.max(1, Math.min(Number(limit) || 8, 20));
  const mode = options.mode === 'tags' ? 'tags' : 'search';
  const key = `cc:${mode}:${lim}:${q.toLowerCase()}`;
  return withCache(key, CACHE_TTL.cc, async () => {
    const ask = Math.min(40, Math.max(lim + 10, 16));
    const params = { limit: String(ask), sort: 'rank' };
    params[mode] = q;
    const data = await ccQuery(params);
    const list = Array.isArray(data) ? data : [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
      const t = normalizeCcTrack(raw);
      if (!t || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
      if (out.length >= lim) break;
    }
    return out;
  });
}

async function ccResolveStream(uploadId) {
  const id = String(uploadId || '').replace(/[^\d]/g, '');
  if (!id) throw new Error('Некорректный идентификатор трека');
  return withCache(`cc:stream:${id}`, CACHE_TTL.cc, async () => {
    const data = await ccQuery({ ids: id });
    const raw = Array.isArray(data) ? data[0] : null;
    const f = ccPickMp3(raw && raw.files);
    if (!f || !f.download_url) throw new Error('Поток не найден');
    // ccMixter отдаёт аудио только с собственным Referer'ом
    return { url: f.download_url, headers: { Referer: CCMIXTER_REFERER }, hls: false };
  });
}

/* ---------- Единый резолвер потоков для /api/music/stream ---------- */

async function resolveStream(source, id) {
  const src = clean(source).toLowerCase();
  if (src === 'soundcloud') return scResolveStream(id);
  if (src === 'ccmixter') return ccResolveStream(id);
  throw new Error('Неизвестный источник потока');
}

/* ============================================================
   Поиск по всем источникам
   ============================================================ */

async function searchTracks(rawQuery, rawLimit) {
  const query = clean(rawQuery).slice(0, 140);
  const limit = Math.max(1, Math.min(Number(rawLimit) || 30, 50));
  if (!query) return { tracks: [], provider: null, fullTrack: true };

  return withCache(`search:${limit}:${query.toLowerCase()}`, CACHE_TTL.search, async () => {
    const [scRes, ccRes, iaRes] = await Promise.allSettled([
      scSearch(query, limit),
      ccSearch(query, Math.min(8, limit)),
      iaSearch(query, Math.min(12, limit))
    ]);
    if (scRes.status === 'rejected') console.warn('[music] SoundCloud search failed:', scRes.reason && scRes.reason.message);
    if (ccRes.status === 'rejected') console.warn('[music] ccMixter search failed:', ccRes.reason && ccRes.reason.message);
    if (iaRes.status === 'rejected') console.warn('[music] Internet Archive search failed:', iaRes.reason && iaRes.reason.message);

    if (scRes.status === 'rejected' && ccRes.status === 'rejected' && iaRes.status === 'rejected') {
      throw new Error('Поиск временно недоступен: источники не отвечают');
    }

    const sc = scRes.status === 'fulfilled' ? scRes.value : [];
    const cc = ccRes.status === 'fulfilled' ? ccRes.value : [];
    const ia = iaRes.status === 'fulfilled' ? iaRes.value : [];

    const out = [];
    const seenIds = new Set();
    const seenKeys = new Set();
    const add = (list, max) => {
      let n = 0;
      for (const t of list) {
        if (n >= max || out.length >= limit) break;
        const key = trackKey(t);
        if (seenIds.has(t.id) || seenKeys.has(key)) continue;
        seenIds.add(t.id);
        seenKeys.add(key);
        out.push(t);
        n++;
      }
    };
    add(sc, limit);
    add(cc, Math.max(4, Math.round(limit * 0.25)));
    add(ia, limit);

    const summary = providerSummary(out);
    return { tracks: out, provider: summary.provider, providers: summary.providers, fullTrack: true };
  });
}

/* ============================================================
   Настройки волны
   ============================================================ */

const DEFAULTS = {
  activity: 'road',
  character: 'popular',
  mood: 'cheerful',
  language: 'instrumental'
};
const ALLOWED = {
  activity: ['morning', 'road', 'work'],
  character: ['favorite', 'unfamiliar', 'popular'],
  mood: ['cheerful', 'fun', 'calm', 'sad'],
  language: ['ru', 'foreign', 'instrumental']
};

function pickAllowed(value, list, fallback) {
  const v = clean(value).toLowerCase();
  return list.includes(v) ? v : fallback;
}

function normalizeWaveConfig(raw = {}) {
  return {
    activity: pickAllowed(raw.activity, ALLOWED.activity, DEFAULTS.activity),
    character: pickAllowed(raw.character, ALLOWED.character, DEFAULTS.character),
    mood: pickAllowed(raw.mood, ALLOWED.mood, DEFAULTS.mood),
    language: pickAllowed(raw.language, ALLOWED.language, DEFAULTS.language)
  };
}

function parseSeeds(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw || '').split('|');
  const out = [];
  for (const part of parts) {
    const name = clean(part).slice(0, 80);
    if (name && !out.some((x) => x.toLowerCase() === name.toLowerCase())) out.push(name);
    if (out.length >= 10) break;
  }
  return out;
}

const SEASONAL_RE = /(christmas|xmas|santa claus|\bsanta\b|jingle bell|feliz navidad|last christmas|my only wish|underneath the tree|carol of the bells|sleigh|wonderful time of the year|let it snow|winter wonderland|mistletoe|frosty the snowman|merry christmas|happy xmas|have yourself a merry|little drummer boy|deck the halls|we wish you|silver bells|o holy night|joy to the world|away in a manger|the first noel|holiday season|happy holiday|new year'?s? day|auld lang syne|hanukkah|channukah|рождеств|нов(ый|ого) год|с новым годом|ёлочк|елочк|снегурочк|праздничн)/i;

function isSeasonal(track) {
  return SEASONAL_RE.test(`${track.title} ${track.album}`);
}

/* ---------- Музыкальные подсказки для источников ---------- */

// «Без слов»: только инструментальные запросы (лоу-фай, джаз, неоклассика, эмбиент).
const INSTRUMENTAL_QUERIES = {
  morning: {
    cheerful: ['lofi hip hop instrumental', 'happy instrumental', 'piano instrumental'],
    fun: ['electro swing instrumental', 'instrumental funk', 'happy instrumental'],
    calm: ['lofi instrumental', 'chill instrumental', 'piano instrumental'],
    sad: ['sad piano instrumental', 'cinematic instrumental', 'piano instrumental']
  },
  road: {
    cheerful: ['road trip instrumental', 'instrumental rock', 'instrumental acoustic guitar'],
    fun: ['instrumental rock', 'electro swing instrumental', 'instrumental funk'],
    calm: ['chill instrumental', 'downtempo', 'instrumental acoustic guitar'],
    sad: ['cinematic instrumental', 'sad piano instrumental', 'downtempo']
  },
  work: {
    cheerful: ['lofi hip hop instrumental', 'chillhop', 'instrumental'],
    fun: ['instrumental hip hop', 'electro swing instrumental', 'instrumental funk'],
    calm: ['lofi instrumental', 'lofi hip hop instrumental', 'instrumental'],
    sad: ['sad piano instrumental', 'ambient focus', 'cinematic instrumental']
  }
};

// Иностранная волна: запросы к SoundCloud по занятию и настроению.
const SC_MOOD_QUERIES = {
  morning: {
    cheerful: ['happy morning', 'feel good', 'sunrise acoustic', 'upbeat indie'],
    fun: ['dance pop', 'electro swing', 'summer vibes', 'funky'],
    calm: ['chill acoustic', 'indie folk', 'soft morning', 'acoustic chill'],
    sad: ['sad acoustic', 'melancholic indie', 'slow ballad', 'sad piano']
  },
  road: {
    cheerful: ['road trip', 'indie rock', 'upbeat rock', 'driving rock'],
    fun: ['party rock', 'dance rock', 'electro pop', 'funky rock'],
    calm: ['chillout', 'downtempo', 'dream pop', 'acoustic road'],
    sad: ['sad rock', 'post rock', 'slow rock', 'melancholic']
  },
  work: {
    cheerful: ['upbeat pop', 'indie pop', 'feel good', 'disco'],
    fun: ['funk', 'electro swing', 'dance', 'hip hop'],
    calm: ['lofi', 'chillhop', 'focus', 'ambient'],
    sad: ['sad piano', 'cinematic', 'ambient', 'slow indie']
  }
};

// «Незнакомое»: более нишевые запросы, чтобы волна удивляла.
const NICHE_QUERIES = {
  cheerful: ['bedroom pop', 'tropical house', 'nu disco', 'synthpop'],
  fun: ['electro swing', 'vaporwave', 'future funk', 'dance punk'],
  calm: ['dream pop', 'shoegaze', 'downtempo', 'ambient guitar'],
  sad: ['slowcore', 'post rock', 'dark cabaret', 'indie folk']
};

// Русскоязычные исполнители: поиск по имени артиста в SoundCloud.
const RU_ARTISTS = {
  cheerful: ['Макс Корж', 'Zivert', 'Клава Кока', 'IOWA', 'Мот', 'Егор Крид', 'Artik & Asti', 'Руки Вверх', 'Тима Белорусских', 'Xcho', 'Rauf & Faik', 'Элджей'],
  fun: ['Ленинград', 'Макс Корж', 'Руки Вверх', 'Клава Кока', 'Zivert', 'IOWA', 'Artik & Asti', 'Егор Крид', 'Тима Белорусских', 'Xcho', 'Rauf & Faik', 'Элджей'],
  calm: ['Земфира', 'Сплин', 'Би-2', 'Мумий Тролль', 'Кино', 'Нервы', 'Монеточка', 'Ундервуд', 'Мураками', 'Танцы Минус', '7Б', 'Сурганова и Оркестр'],
  sad: ['Земфира', 'Сплин', 'Би-2', 'Мумий Тролль', 'Кино', 'Нервы', 'Три дня дождя', 'Монеточка', 'Наутилус Помпилиус', 'Валентин Стрыкало', 'Ундервуд', 'ДДТ']
};

const RU_UNFAMILIAR = ['Пошлая Молли', 'Папин Олимпос', 'Валентин Стрыкало', 'Элизиум', 'Танцы Минус', 'Ундервуд', 'Мураками', 'Скриптонит', 'Хаски', 'Каспийский Груз', 'Наутилус Помпилиус', 'Король и Шут', 'Ария', '7Б', 'Сурганова и Оркестр', 'Animal ДжаZ', 'Мачете', 'Бумбокс', 'Ляпис Трубецкой'];

const RU_WAVE_QUERIES = {
  morning: {
    cheerful: ['русский поп', 'русский инди', 'русский рэп'],
    fun: ['русский рэп', 'русский поп', 'русский рок'],
    calm: ['русский рок', 'русский инди', 'русский рэп'],
    sad: ['грустные песни', 'русский рок', 'русский инди']
  },
  road: {
    cheerful: ['русский рок', 'русский поп', 'русский рэп'],
    fun: ['русский рэп', 'русский рок', 'русский поп'],
    calm: ['русский рок', 'русский инди', 'грустные песни'],
    sad: ['русский рок', 'грустные песни', 'русский инди']
  },
  work: {
    cheerful: ['русский поп', 'русский инди', 'русский рэп'],
    fun: ['русский рэп', 'русский поп', 'русский рок'],
    calm: ['русский инди', 'русский рок', 'русский рэп'],
    sad: ['грустные песни', 'русский рок', 'русский инди']
  }
};

// Internet Archive: жанры для открытых netlabel-релизов.
const IA_GENRES = {
  cheerful: ['funk', 'disco', 'pop', 'jazz', 'indie pop'],
  fun: ['funk', 'electro swing', 'dance', 'electronic', 'hip hop'],
  calm: ['ambient', 'chillout', 'downtempo', 'jazz', 'acoustic'],
  sad: ['blues', 'piano', 'indie folk', 'post rock', 'slowcore']
};
const IA_INSTRUMENTAL = {
  cheerful: ['jazz', 'funk', 'electronic', 'piano'],
  fun: ['electro swing', 'funk', 'electronic', 'jazz'],
  calm: ['ambient', 'jazz', 'piano', 'chillout'],
  sad: ['piano', 'ambient', 'classical', 'blues']
};

// ccMixter: теги/поисковые запросы.
const CC_GENRES = {
  cheerful: [{ q: 'pop', mode: 'tags' }, { q: 'funk', mode: 'tags' }, { q: 'dance', mode: 'tags' }],
  fun: [{ q: 'funk', mode: 'tags' }, { q: 'dance', mode: 'tags' }, { q: 'hip hop', mode: 'tags' }],
  calm: [{ q: 'ambient', mode: 'tags' }, { q: 'chill', mode: 'tags' }, { q: 'piano', mode: 'tags' }],
  sad: [{ q: 'blues', mode: 'tags' }, { q: 'piano', mode: 'tags' }, { q: 'sad', mode: 'search' }]
};
const CC_INSTRUMENTAL = {
  cheerful: [{ q: 'instrumental', mode: 'tags' }, { q: 'jazz', mode: 'tags' }],
  fun: [{ q: 'instrumental', mode: 'tags' }, { q: 'funk', mode: 'tags' }],
  calm: [{ q: 'instrumental', mode: 'tags' }, { q: 'ambient', mode: 'tags' }, { q: 'piano', mode: 'tags' }],
  sad: [{ q: 'instrumental', mode: 'tags' }, { q: 'piano', mode: 'tags' }]
};

/* ---------- Миксы (подборки) ---------- */

const MIX_DEFS = [
  {
    id: 'premiere',
    title: 'Премьера',
    subtitle: 'Свежие находки и громкие новинки',
    scQueries: ['new music', 'new release', 'fresh music', 'electro pop', 'indie pop'],
    iaQueries: ['new music', 'pop'],
    ccQueries: [{ q: 'pop', mode: 'tags' }],
    accent: '#ff6b8b'
  },
  {
    id: 'focus',
    title: 'Фокус и работа',
    subtitle: 'Инструментальная электроника и джаз',
    scQueries: ['lofi focus', 'focus music', 'instrumental jazz', 'chillhop'],
    iaQueries: ['electronic', 'jazz', 'ambient'],
    ccQueries: [{ q: 'instrumental', mode: 'tags' }, { q: 'jazz', mode: 'tags' }],
    accent: '#b8ff4d'
  },
  {
    id: 'jazz',
    title: 'Джаз и соул',
    subtitle: 'Тёплые вечера, живые инструменты',
    scQueries: ['jazz', 'smooth jazz', 'nu jazz', 'jazz funk'],
    iaQueries: ['jazz', 'blues', 'soul'],
    ccQueries: [{ q: 'jazz', mode: 'tags' }, { q: 'blues', mode: 'tags' }],
    accent: '#ffcf6e'
  },
  {
    id: 'rock',
    title: 'Рок-классика',
    subtitle: 'Гитарные гимны и дорожные хиты',
    scQueries: ['rock classics', 'classic rock', 'indie rock', 'garage rock'],
    iaQueries: ['rock', 'garage rock', 'punk'],
    ccQueries: [{ q: 'rock', mode: 'tags' }],
    accent: '#ff8a5c'
  },
  {
    id: 'indie',
    title: 'Инди и альтернатива',
    subtitle: 'Новая волна и свежие имена',
    scQueries: ['indie', 'indie rock', 'dream pop', 'bedroom pop', 'post punk'],
    iaQueries: ['indie pop', 'dream pop', 'shoegaze'],
    ccQueries: [{ q: 'indie', mode: 'search' }],
    accent: '#6fd6ff'
  },
  {
    id: 'dance',
    title: 'Танцы и электроника',
    subtitle: 'Хаус, EDM и электро-свинг',
    scQueries: ['deep house', 'electro house', 'electro swing', 'techno', 'dance'],
    iaQueries: ['electronic', 'house', 'techno', 'electro swing'],
    ccQueries: [{ q: 'electronic', mode: 'tags' }, { q: 'dance', mode: 'tags' }],
    accent: '#b59bff'
  },
  {
    id: 'relax',
    title: 'Тихий вечер',
    subtitle: 'Спокойные песни и акустика',
    scQueries: ['chill acoustic', 'ambient', 'lofi chill', 'indie folk', 'soft rock'],
    iaQueries: ['ambient', 'acoustic', 'chillout'],
    ccQueries: [{ q: 'ambient', mode: 'tags' }, { q: 'piano', mode: 'tags' }],
    accent: '#7dffb2'
  }
];

/* ---------- Сборка очередей ---------- */

function rotate(list, shift) {
  if (!Array.isArray(list) || !list.length) return [];
  const n = list.length;
  const s = ((Math.floor(Number(shift) || 0) % n) + n) % n;
  return list.slice(s).concat(list.slice(0, s));
}

function prepareList(list, variant, index, max) {
  let out = (Array.isArray(list) ? list : []).filter((t) => t && t.streamUrl && !isSeasonal(t));
  if (!out.length) return [];
  out = rotate(out, (variant * 3 + index * 2) % Math.max(out.length, 1));
  return max ? out.slice(0, max) : out;
}

function interleave(lists, limit) {
  const result = [];
  const seenIds = new Set();
  const seenKeys = new Set();
  const deferred = [];
  const maxLen = lists.reduce((m, l) => Math.max(m, l.length), 0);
  const accepted = (t) => !seenIds.has(t.id) && !seenKeys.has(trackKey(t));
  const remember = (t) => {
    seenIds.add(t.id);
    seenKeys.add(trackKey(t));
    result.push(t);
  };

  for (let i = 0; i < maxLen && result.length < limit; i++) {
    for (const list of lists) {
      if (i >= list.length) continue;
      const t = list[i];
      if (!accepted(t)) continue;
      const lastName = result.length ? normalizeKey(result[result.length - 1].artist) : '';
      const prevName = result.length > 1 ? normalizeKey(result[result.length - 2].artist) : '';
      if (result.length && normalizeKey(t.artist) === lastName && lastName === prevName) {
        deferred.push(t);
        continue;
      }
      remember(t);
      if (result.length >= limit) break;
    }
  }

  for (const t of deferred) {
    if (result.length >= limit) break;
    if (accepted(t)) remember(t);
  }
  return result;
}

function buildWaveSources(cfg, seeds, variant) {
  const sources = [];
  const addSc = (query, limit = 24, filter = '') => {
    if (query) sources.push({ run: () => scSearch(query, limit, filter ? { filter } : {}), max: limit });
  };
  const addScArtist = (name, limit = 5) => {
    if (name) sources.push({ run: () => scArtistTracks(name, limit), max: limit });
  };
  const addIa = (query, limit = 12) => {
    if (query) sources.push({ run: () => iaSearch(query, limit), max: limit });
  };
  const addCc = (query, limit = 8, opts) => {
    if (query) sources.push({ run: () => ccSearch(query, limit, opts), max: limit });
  };

  if (cfg.language === 'ru') {
    const activityShift = { morning: 0, road: 2, work: 5 }[cfg.activity] || 0;
    const moodShift = { cheerful: 0, fun: 1, calm: 2, sad: 3 }[cfg.mood] || 0;
    let pool = RU_ARTISTS[cfg.mood] || RU_ARTISTS.cheerful;
    if (cfg.character === 'unfamiliar') pool = RU_UNFAMILIAR;
    const usingFavorites = cfg.character === 'favorite' && seeds.length > 0;
    if (usingFavorites) pool = seeds;
    const shift = variant + activityShift + (cfg.character === 'unfamiliar' ? moodShift : 0);
    const chosen = rotate(pool, shift).slice(0, 7);

    if (usingFavorites && chosen.length < 7) {
      // Если в избранном мало артистов — добираем волну исполнителями под настроение
      const extra = rotate(RU_ARTISTS[cfg.mood] || RU_ARTISTS.cheerful, variant + 3 + activityShift)
        .filter((name) => !chosen.some((x) => normalizeKey(x) === normalizeKey(name)));
      chosen.push(...extra.slice(0, 7 - chosen.length));
    }

    for (const artist of chosen) addScArtist(artist, usingFavorites ? 4 : 5);

    const rq = (RU_WAVE_QUERIES[cfg.activity] || RU_WAVE_QUERIES.road)[cfg.mood] || RU_WAVE_QUERIES.road.cheerful;
    addSc(rotate(rq, variant)[0], 24);
    if (cfg.character === 'unfamiliar') addSc(rotate(rq, variant + 1)[0], 24);
    return sources;
  }

  // «Без слов» — только инструментальные запросы (лоу-фай, джаз, неоклассика, эмбиент).
  if (cfg.language === 'instrumental') {
    const block = INSTRUMENTAL_QUERIES[cfg.activity] || INSTRUMENTAL_QUERIES.work;
    const queries = block[cfg.mood] || block.calm || [];
    for (const query of rotate(queries, variant).slice(0, 3)) addSc(query, 24, 'instrumental');
    if (cfg.character === 'unfamiliar') {
      addSc(rotate(['cinematic instrumental', 'instrumental hip hop', 'instrumental acoustic guitar', 'instrumental rock', 'ambient focus'], variant + 1)[0], 24, 'instrumental');
    }
    if (cfg.character === 'favorite' && seeds.length) {
      for (const artist of rotate(seeds, variant).slice(0, 3)) addScArtist(artist, 4);
    }
    const iaPool = IA_INSTRUMENTAL[cfg.mood] || IA_INSTRUMENTAL.calm;
    addIa(rotate(iaPool, variant + (cfg.activity === 'work' ? 1 : 0))[0], 12);
    const ccPool = CC_INSTRUMENTAL[cfg.mood] || CC_INSTRUMENTAL.calm;
    const ccPick = rotate(ccPool, variant)[0];
    if (ccPick) addCc(ccPick.q, 8, { mode: ccPick.mode });
    return sources;
  }

  // Иностранная волна
  if (cfg.character === 'favorite' && seeds.length) {
    for (const artist of rotate(seeds, variant).slice(0, 5)) addScArtist(artist, 4);
  }

  const moodBlock = SC_MOOD_QUERIES[cfg.activity] || SC_MOOD_QUERIES.road;
  const queries = moodBlock[cfg.mood] || moodBlock.cheerful;
  for (const query of rotate(queries, variant).slice(0, 3)) addSc(query, 24, 'latin');

  if (cfg.character === 'unfamiliar') {
    const niche = NICHE_QUERIES[cfg.mood] || NICHE_QUERIES.calm;
    for (const query of rotate(niche, variant + 1).slice(0, 2)) addSc(query, 20, 'latin');
  }

  const iaPool = IA_GENRES[cfg.mood] || IA_GENRES.cheerful;
  addIa(rotate(iaPool, variant + (cfg.activity === 'morning' ? 1 : 0))[0], 12);

  const ccPool = CC_GENRES[cfg.mood] || CC_GENRES.cheerful;
  const ccPick = rotate(ccPool, variant)[0];
  if (ccPick) addCc(ccPick.q, 8, { mode: ccPick.mode });

  return sources;
}

function waveFallbackQuery(cfg) {
  if (cfg.language === 'ru') return 'русский рок';
  if (cfg.language === 'instrumental') return 'lofi';
  if (cfg.activity === 'road') return 'road trip';
  if (cfg.mood === 'sad') return 'sad acoustic';
  return 'chill morning';
}

async function buildWave(raw = {}) {
  const cfg = normalizeWaveConfig(raw);
  const seeds = parseSeeds(raw.seeds);
  const variant = Math.abs(Math.floor(Number(raw.variant) || 0));
  const cacheKey = `wave:${cfg.activity}:${cfg.character}:${cfg.mood}:${cfg.language}:${variant}:${seeds.join('|').toLowerCase()}`;

  return withCache(cacheKey, CACHE_TTL.wave, async () => {
    const sources = buildWaveSources(cfg, seeds, variant);
    const results = await Promise.all(sources.map(async (src) => {
      try {
        return await src.run();
      } catch (err) {
        console.warn('[music] wave source failed:', err.message);
        return [];
      }
    }));

    const lists = results
      .map((list, i) => prepareList(list, variant, i, sources[i].max))
      .filter((list) => list.length);

    let tracks = interleave(lists, 34);

    if (!tracks.length) {
      const q = waveFallbackQuery(cfg);
      const scFilter = cfg.language === 'instrumental' ? 'instrumental' : (cfg.language === 'foreign' ? 'latin' : '');
      const settled = await Promise.allSettled([scSearch(q, 30, scFilter ? { filter: scFilter } : {}), iaSearch(q, 12), ccSearch(q, 8)]);
      const fallbackLists = settled
        .map((r) => (r.status === 'fulfilled' ? prepareList(r.value, variant, 0, 30) : []))
        .filter((l) => l.length);
      tracks = interleave(fallbackLists, 30);
    }

    const summary = providerSummary(tracks);
    return {
      tracks,
      provider: summary.provider,
      providers: summary.providers,
      fullTrack: true,
      config: cfg,
      generatedAt: new Date().toISOString()
    };
  });
}

/* ---------- Миксы ---------- */

function mixInfo(def) {
  return { id: def.id, title: def.title, subtitle: def.subtitle, accent: def.accent };
}

async function listMixes() {
  return withCache('mixes:list', CACHE_TTL.mixes, async () => {
    const items = await Promise.all(MIX_DEFS.map(async (def) => {
      let image = '';
      try {
        const first = await scSearch(def.scQueries[0], 6, { filter: 'latin' });
        const withArt = first.find((t) => t.thumbnail);
        image = withArt ? withArt.thumbnail : '';
      } catch (err) {
        // Картинка не критична — карточка получит градиентный фон
      }
      return { ...mixInfo(def), image };
    }));
    return { mixes: items, fullTrack: true };
  });
}

async function getMix(id, rawVariant = 0) {
  const def = MIX_DEFS.find((m) => m.id === String(id || '').toLowerCase());
  if (!def) return null;
  const variant = Math.abs(Math.floor(Number(rawVariant) || 0));

  return withCache(`mix:${def.id}:${variant}`, CACHE_TTL.wave, async () => {
    const sources = [];
    for (const query of rotate(def.scQueries, variant).slice(0, 4)) {
      sources.push({ run: () => scSearch(query, 24, { filter: 'latin' }), max: 24 });
    }
    for (const query of rotate(def.iaQueries, variant).slice(0, 1)) {
      sources.push({ run: () => iaSearch(query, 12), max: 12 });
    }
    for (const ccDef of rotate(def.ccQueries, variant).slice(0, 1)) {
      sources.push({ run: () => ccSearch(ccDef.q, 8, { mode: ccDef.mode }), max: 8 });
    }

    const results = await Promise.all(sources.map(async (src) => {
      try {
        return await src.run();
      } catch (err) {
        console.warn('[music] mix source failed:', err.message);
        return [];
      }
    }));

    const lists = results
      .map((list, i) => prepareList(list, variant, i, sources[i].max))
      .filter((list) => list.length);

    let tracks = interleave(lists, 30);

    if (!tracks.length) {
      const q = def.scQueries[0] || def.title;
      const settled = await Promise.allSettled([scSearch(q, 30, { filter: 'latin' }), iaSearch(def.iaQueries[0] || q, 12), ccSearch(q, 8)]);
      const fallbackLists = settled
        .map((r) => (r.status === 'fulfilled' ? prepareList(r.value, variant, 0, 30) : []))
        .filter((l) => l.length);
      tracks = interleave(fallbackLists, 30);
    }

    const withArt = tracks.find((t) => t.thumbnail);
    const summary = providerSummary(tracks);
    return {
      mix: { ...mixInfo(def), image: withArt ? withArt.thumbnail : '' },
      tracks,
      provider: summary.provider,
      providers: summary.providers,
      fullTrack: true
    };
  });
}

/* ---------- Проверка источников ---------- */

async function health() {
  const check = async (fn) => {
    try {
      const list = await fn();
      return Array.isArray(list) && list.length > 0;
    } catch (err) {
      return false;
    }
  };
  const [soundcloudOk, archiveOk, ccmixterOk] = await Promise.all([
    check(() => scSearch('jazz', 1)),
    check(() => iaSearch('jazz', 1)),
    check(() => ccSearch('jazz', 1, { mode: 'tags' }))
  ]);
  return {
    ok: soundcloudOk || archiveOk || ccmixterOk,
    fullTrack: true,
    sources: { soundcloud: soundcloudOk, archive: archiveOk, ccmixter: ccmixterOk },
    note: 'Полные треки из SoundCloud, Internet Archive и ccMixter. 30-секундные обрывки (SNIP) отсекаются, explicit-треки не фильтруются — только помечаются.'
  };
}

module.exports = {
  searchTracks,
  buildWave,
  listMixes,
  getMix,
  health,
  resolveStream,
  getSoundCloudHlsPlaylist,
  getSoundCloudHlsSegmentUrl,
  getSoundCloudHlsNextSegments,
  invalidateSoundCloudHls,
  fetchArtwork,
  fetchArchiveArtwork,
  fetchLyrics,
  normalizeWaveConfig,
  isSeasonal
};
