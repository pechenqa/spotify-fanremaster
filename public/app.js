/* ============================================================
   Spotify Remaster — «Моя волна»
   Логика интерфейса: настройка волны, подборки, поиск,
   избранное, очередь и управление плеером.
   ============================================================ */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const LS = {
    config: 'sr_wave_config_v1',
    favorites: 'sr_favorites_v1',
    volume: 'sr_volume_v1',
    muted: 'sr_muted_v1',
    playback: 'sr_playback_v1'
  };

  const DEFAULTS = { activity: 'road', character: 'popular', mood: 'cheerful', language: 'instrumental' };
  const ALLOWED = {
    activity: ['morning', 'road', 'work'],
    character: ['favorite', 'unfamiliar', 'popular'],
    mood: ['cheerful', 'fun', 'calm', 'sad'],
    language: ['ru', 'foreign', 'instrumental']
  };
  const LABELS = {
    activity: { morning: 'Просыпаюсь', road: 'В дороге', work: 'Работаю' },
    character: { favorite: 'Любимое', unfamiliar: 'Незнакомое', popular: 'Популярное' },
    mood: { cheerful: 'Бодрое', fun: 'Весёлое', calm: 'Спокойное', sad: 'Грустное' },
    language: { ru: 'Русский', foreign: 'Иностранный', instrumental: 'Без слов' }
  };
  const FALLBACK_COVER = './images/cover.svg';
  const MIX_COVERS = {
    premiere: './images/mixes/premiere.jpg',
    focus: './images/mixes/focus.jpg',
    jazz: './images/mixes/jazz.jpg',
    rock: './images/mixes/rock.jpg',
    indie: './images/mixes/indie.jpg',
    dance: './images/mixes/dance.jpg',
    relax: './images/mixes/relax.jpg'
  };
  const MAX_TRACK_ERRORS = 5;

  /* ---------- Мелкие утилиты ---------- */

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw == null) return fallback;
      const value = JSON.parse(raw);
      return value == null ? fallback : value;
    } catch (err) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* приватный режим / нет места */ }
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function safeUrl(url, fallback) {
    const s = String(url || '').trim();
    // Обложки Internet Archive проксируем через свой сервер — тогда canvas читает пиксели без CORS.
    if (/^https?:\/\/archive\.org\/services\/img\//i.test(s)) {
      return '/api/music/art?u=' + encodeURIComponent(s);
    }
    if (/^https?:\/\//i.test(s)) return s;
    if (/^\.\//.test(s)) return s;
    // Обложки SoundCloud идут через серверный прокси /api/music/art?u=...
    if (/^\/api\/music\/art\?/i.test(s)) return s;
    return fallback || '';
  }

  function truncate(text, max) {
    const s = String(text == null ? '' : text);
    if (s.length <= max) return s;
    return s.slice(0, Math.max(1, max - 1)).trimEnd() + '…';
  }

  function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) seconds = 0;
    seconds = Math.floor(seconds);
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  function plural(n, one, few, many) {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function formatCount(n) {
    return n + ' ' + plural(n, 'трек', 'трека', 'треков');
  }

  function normText(value) {
    return String(value == null ? '' : value)
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[^a-zа-я0-9]+/g, ' ')
      .trim();
  }

  function setIcon(svgEl, name) {
    if (!svgEl) return;
    const use = svgEl.querySelector('use');
    if (!use) return;
    const raw = String(name || '');
    const id = raw.charAt(0) === '#' ? raw.slice(1) : (raw.indexOf('i-') === 0 ? raw : 'i-' + raw);
    use.setAttribute('href', '#' + id);
  }

  /* ---------- Палитра обложки (для цветов полноэкранного плеера) ---------- */

  const paletteCache = new Map();

  function clamp(value, min, max) {
    return value < min ? min : (value > max ? max : value);
  }

  function hashString(text) {
    const s = String(text || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function rgbToHsl(r, g, b) {
    const rr = r / 255, gg = g / 255, bb = b / 255;
    const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === rr) h = ((gg - bb) / d) % 6;
      else if (max === gg) h = (bb - rr) / d + 2;
      else h = (rr - gg) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return [h, s * 100, l * 100];
  }

  function hsl(h, s, l, a) {
    const hh = ((Math.round(h) % 360) + 360) % 360;
    const ss = Math.round(clamp(s, 0, 100));
    const ll = Math.round(clamp(l, 0, 100));
    if (a == null) return 'hsl(' + hh + ' ' + ss + '% ' + ll + '%)';
    return 'hsla(' + hh + ', ' + ss + '%, ' + ll + '%, ' + a + ')';
  }

  function buildPalette(h1, s1, h2, s2, seedHue) {
    const hueA = ((h1 % 360) + 360) % 360;
    let hueB = ((h2 % 360) + 360) % 360;
    let dh = Math.abs(hueA - hueB);
    dh = Math.min(dh, 360 - dh);
    if (dh < 24) hueB = (hueA + 38 + ((seedHue || 0) % 46)) % 360;
    const satA = clamp(s1, 34, 78);
    const satB = clamp(s2, 30, 72);
    const midHue = hueA + (((hueB - hueA + 540) % 360) - 180) * 0.38;
    return {
      // Тонированная поверхность как в референсе: светлее сверху, глубже к низу.
      top: hsl(hueA, clamp(satA, 30, 64), 37),
      mid: hsl(midHue, clamp((satA + satB) / 2 - 4, 26, 54), 26),
      bot: hsl(hueB, clamp(satB - 6, 22, 46), 13),
      accent: hsl(hueA, clamp(satA + 10, 58, 90), 60),
      accent2: hsl(hueB, clamp(satB + 10, 56, 88), 63),
      accentSoft: hsl(hueA, clamp(satA + 6, 55, 88), 58, 0.5),
      accentGlow: hsl(hueA, clamp(satA + 8, 56, 90), 56, 0.42),
      ink: '#ffffff',
      inkSoft: 'rgba(255, 255, 255, 0.72)',
      dark: false
    };
  }

  function fallbackPalette(seed) {
    const h = hashString(seed || 'spotify-remaster');
    const hueA = h % 360;
    const hueB = (hueA + 42 + ((h >>> 9) % 70)) % 360;
    const sat = 46 + ((h >>> 5) % 20);
    return buildPalette(hueA, sat, hueB, sat - 4, (h >>> 13) % 360);
  }

  function paletteFromPixels(data, seed) {
    const BINS = 24;
    const bins = new Array(BINS).fill(null);
    let total = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      if (alpha < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const hslColor = rgbToHsl(r, g, b);
      const h = hslColor[0], s = hslColor[1] / 100, l = hslColor[2] / 100;
      if (l < 0.07 || l > 0.94) continue;
      const weight = 0.06 + (s * s) * (0.45 + l) + s * 0.35;
      total += weight;
      if (s < 0.14) continue; // серые и почти белые пиксели не задают тон
      const idx = Math.min(BINS - 1, Math.floor(h / (360 / BINS)));
      const bin = bins[idx] || (bins[idx] = { w: 0, r: 0, g: 0, b: 0, s: 0 });
      bin.w += weight;
      bin.r += r * weight;
      bin.g += g * weight;
      bin.b += b * weight;
      bin.s += s * weight;
    }
    const ranked = [];
    for (let i = 0; i < BINS; i++) if (bins[i] && bins[i].w > 0) ranked.push({ idx: i, ...bins[i] });
    ranked.sort((a, b) => b.w - a.w);
    const seedHash = hashString(seed || '');
    const seedHue = seedHash % 360;

    const first = ranked[0];
    if (!first || first.w < total * 0.035) {
      return fallbackPalette(seed);
    }
    const c1 = rgbToHsl(first.r / first.w, first.g / first.w, first.b / first.w);
    let second = null;
    for (let i = 1; i < ranked.length; i++) {
      const b = ranked[i];
      const diff = Math.abs(b.idx - first.idx);
      if (Math.min(diff, BINS - diff) >= 3) { second = b; break; }
    }
    let h1 = c1[0], s1 = c1[1];
    let h2, s2;
    if (second) {
      const c2 = rgbToHsl(second.r / second.w, second.g / second.w, second.b / second.w);
      h2 = c2[0]; s2 = c2[1];
    } else {
      h2 = (h1 + 44 + (seedHue % 48)) % 360;
      s2 = Math.max(40, c1[1] - 8);
    }
    if (s1 < 16) { h1 = seedHue; s1 = 44; }
    if (s2 < 16) { h2 = (h1 + 52 + (seedHue % 30)) % 360; s2 = 42; }
    return buildPalette(h1, s1, h2, s2, seedHue);
  }

  function extractPaletteFromImage(url, seed) {
    if (!url) return Promise.resolve(fallbackPalette(seed));
    if (paletteCache.has(url)) return paletteCache.get(url);
    const promise = new Promise((resolve) => {
      let settled = false;
      const finish = (palette) => {
        if (settled) return;
        settled = true;
        resolve(palette || fallbackPalette(seed));
      };
      try {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          try {
            const SIZE = 48;
            const canvas = document.createElement('canvas');
            canvas.width = SIZE;
            canvas.height = SIZE;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const iw = img.naturalWidth || SIZE;
            const ih = img.naturalHeight || SIZE;
            const side = Math.min(iw, ih);
            ctx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, SIZE, SIZE);
            const pixels = ctx.getImageData(0, 0, SIZE, SIZE).data;
            finish(paletteFromPixels(pixels, seed));
          } catch (err) {
            finish(fallbackPalette(seed));
          }
        };
        img.onerror = () => finish(fallbackPalette(seed));
        img.src = url;
      } catch (err) {
        finish(fallbackPalette(seed));
      }
    });
    paletteCache.set(url, promise);
    return promise;
  }

  /* ---------- Загрузка сохранённого ---------- */

  function loadConfig() {
    const raw = readJson(LS.config, {});
    const cfg = { variant: 0 };
    Object.keys(DEFAULTS).forEach((key) => {
      const value = raw && typeof raw === 'object' ? String(raw[key] || '').toLowerCase() : '';
      cfg[key] = ALLOWED[key].includes(value) ? value : DEFAULTS[key];
    });
    return cfg;
  }

  function saveConfig() {
    writeJson(LS.config, {
      activity: state.config.activity,
      character: state.config.character,
      mood: state.config.mood,
      language: state.config.language
    });
  }

  function cleanTrack(t) {
    return {
      id: String(t.id),
      source: String(t.source || ''),
      sourceId: String(t.sourceId || ''),
      title: String(t.title || 'Без названия'),
      artist: String(t.artist || 'Неизвестный исполнитель'),
      album: String(t.album || ''),
      thumbnail: String(t.thumbnail || ''),
      duration: Number(t.duration) || 0,
      streamUrl: String(t.streamUrl || ''),
      hls: Boolean(t.hls),
      fullTrack: !t.preview && t.fullTrack !== false,
      explicit: Boolean(t.explicit),
      link: String(t.link || '')
    };
  }

  function sourceName(source) {
    switch (String(source || '')) {
      case 'soundcloud': return 'SoundCloud';
      case 'archive': return 'Internet Archive';
      case 'ccmixter': return 'ccMixter';
      case 'deezer': return 'Deezer';
      case 'itunes': return 'iTunes';
      default: return source ? String(source) : 'Открытый каталог';
    }
  }

  function waveProviderLabel(provider) {
    switch (provider) {
      case 'archive': return 'Internet Archive · персональный поток';
      case 'ccmixter': return 'ccMixter · персональный поток';
      case 'mixed': return 'Открытые источники · персональный поток';
      case 'soundcloud':
      default: return 'SoundCloud · персональный поток';
    }
  }

  function loadFavorites() {
    const raw = readJson(LS.favorites, []);
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (!item || !item.id || !item.title || !item.streamUrl) continue;
      const id = String(item.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(cleanTrack(item));
      if (out.length >= 200) break;
    }
    return out;
  }

  function persistFavorites() {
    writeJson(LS.favorites, state.favorites.map(cleanTrack));
  }

  function loadVolume() {
    const raw = Number(readJson(LS.volume, 80));
    if (!isFinite(raw)) return 80;
    return Math.max(0, Math.min(100, Math.round(raw)));
  }

  function loadMuted() {
    return readJson(LS.muted, false) === true;
  }

  function loadPlayback() {
    const raw = readJson(LS.playback, {});
    return {
      shuffle: Boolean(raw && raw.shuffle),
      repeatMode: raw && ['off', 'all', 'one'].includes(raw.repeatMode) ? raw.repeatMode : 'off'
    };
  }

  function savePlayback() {
    writeJson(LS.playback, { shuffle: state.shuffle, repeatMode: state.repeatMode });
  }

  /* ---------- Состояние ---------- */

  const state = {
    config: loadConfig(),
    favorites: loadFavorites(),
    volume: loadVolume(),
    muted: loadMuted(),
    shuffle: loadPlayback().shuffle,
    repeatMode: loadPlayback().repeatMode,

    wave: null,
    waveLoading: false,
    waveError: null,
    waveReq: 0,

    list: { mode: 'wave', tracks: [] },

    mixes: null,
    mixesLoading: false,
    mixesError: null,
    mixLoadingId: null,
    mixVariants: {},

    searchReq: 0,
    searchDebounce: null,

    playerContext: null,
    playerPlaylist: null,
    currentTrack: null,
    loading: false,
    audioDuration: 0,
    dragging: false,
    dragValue: 0,

    consecutiveErrors: 0,
    lastErrorKey: null,
    toastTimer: null
  };

  const el = {};
  let player = null;
  let water = null;

  const fsState = {
    open: false,
    sheet: null,
    sheetTrigger: null,
    lastFocus: null,
    palette: null,
    paletteUrl: '',
    paletteToken: 0,
    bgIndex: 0,
    dragging: false,
    dragValue: 0,
    closeTimer: 0,
    lyrics: {},
    lyricsSyncKey: '',
    sleep: { mode: 'off', endsAt: 0 },
    sleepTick: 0
  };

  /* ---------- Плеер (AudioController) ---------- */

  function initPlayer() {
    player = new AudioController({
      audio: 'audio-player',
      onTrackChange: handleTrackChange,
      onTimeUpdate: handleTimeUpdate,
      onPlayStateChange: handlePlayStateChange,
      onLoading: handleLoading,
      onError: handlePlaybackError,
      onEnded: handleTrackEnded,
      shouldEndNow: () => fsState.sleep.mode === 'track'
    });

    player.setShuffle(state.shuffle);
    player.setRepeat(state.repeatMode === 'all');
    player.setRepeatOne(state.repeatMode === 'one');
    player.setVolume(state.volume);
    player.audio.muted = state.muted;
    player.audio.volume = state.volume / 100;
  }

  function handleTrackChange(track) {
    state.currentTrack = track || null;
    state.lastErrorKey = null;
    state.audioDuration = 0;
    state.dragging = false;
    state.dragValue = 0;

    updatePlayerTrackUI();
    syncFsTrack(track);
    updateProgressUI(0, 0);
    updatePlayButtons();
    renderRowStates();
    updateWaveUI();
  }

  function handleTrackEnded(track, index) {
    // Полноэкранный «таймер сна: до конца трека» останавливает воспроизведение здесь.
    if (fsState.sleep.mode === 'track') {
      finishSleepTimer();
      return;
    }
    if (player && player.playlist.length) player.next();
  }

  function handleTimeUpdate(currentTime, duration) {
    if (typeof duration === 'number' && isFinite(duration) && duration > 0) {
      state.audioDuration = duration;
    }
    if (state.dragging) return;
    updateProgressUI(currentTime || 0, state.audioDuration);
  }

  function handlePlayStateChange(isPlaying) {
    if (isPlaying) state.consecutiveErrors = 0;
    updatePlayButtons();
    renderRowStates();
    updateWaveNext();
  }

  function handleLoading(flag) {
    state.loading = Boolean(flag);
    updatePlayButtons();
  }

  function handlePlaybackError(err, track, index) {
    if (!track) return;
    const key = track.id + ':' + index;
    if (state.lastErrorKey === key) return;
    state.lastErrorKey = key;

    // Поток мог не открыться из-за сети или трек переехал — один раз пробуем найти его заново.
    if (!track._streamRetried) {
      track._streamRetried = true;
      refreshTrackStream(track)
        .then(() => {
          if (player.getCurrentTrack() === track) {
            state.lastErrorKey = null;
            player.playTrack(index);
          }
        })
        .catch(() => scheduleSkip(track, index));
      return;
    }
    scheduleSkip(track, index);
  }

  function scheduleSkip(track, index) {
    state.consecutiveErrors += 1;
    if (state.consecutiveErrors > MAX_TRACK_ERRORS) {
      state.consecutiveErrors = 0;
      player.stop();
      showToast('Не получилось воспроизвести несколько треков подряд. Проверьте подключение к интернету и попробуйте снова.', { error: true, duration: 4500 });
      return;
    }
    showToast('Не удалось включить «' + truncate(track.title, 34) + '» — пропускаем', { error: true, duration: 2000 });
    setTimeout(() => {
      if (player.getCurrentTrack() === track && player.currentIndex === index && !player.isPlaying) {
        player.next();
      }
    }, 550);
  }

  async function refreshTrackStream(track) {
    const query = (track.artist + ' ' + track.title).trim();
    const res = await MusicApi.search(query, 10);
    const list = Array.isArray(res.tracks) ? res.tracks : [];
    const nTitle = normText(track.title);
    const nArtist = normText(track.artist);
    const match = list.find((t) => t.id === track.id)
      || list.find((t) => normText(t.title) === nTitle && (normText(t.artist).includes(nArtist) || nArtist.includes(normText(t.artist))))
      || list.find((t) => normText(t.title) === nTitle);
    if (!match || !match.streamUrl) throw new Error('Поток не найден');
    track.streamUrl = match.streamUrl;
    track.source = match.source || track.source;
    track.sourceId = match.sourceId || track.sourceId;
    track.hls = Boolean(match.hls);
    track.fullTrack = match.fullTrack !== false && !match.preview;
    if (match.thumbnail) track.thumbnail = match.thumbnail;
    if (match.duration) track.duration = match.duration;
    persistFavorites();
    return track;
  }

  /* ---------- Воспроизведение ---------- */

  function playFromList(tracks, index) {
    const track = tracks && tracks[index];
    if (!track) return false;
    if (!track.streamUrl) {
      showToast('У этого трека нет доступного потока', { error: true });
      return false;
    }
    // Клик по уже играющему треку — пауза/продолжить, а не перезапуск.
    if (state.playerPlaylist === tracks && player.currentIndex === index) {
      const current = player.getCurrentTrack();
      if (current && current.id === track.id) {
        player.togglePlay();
        return true;
      }
    }
    state.consecutiveErrors = 0;
    state.lastErrorKey = null;
    state.playerContext = state.list.mode;
    state.playerPlaylist = tracks;
    player.setPlaylist(tracks, index, true, true);
    updateFavoriteUI();
    return true;
  }

  function isWaveActive() {
    return Boolean(
      state.playerContext === 'wave' &&
      state.currentTrack &&
      state.wave &&
      state.wave.tracks.some((t) => t.id === state.currentTrack.id)
    );
  }

  function toggleWave() {
    if (state.waveLoading) return;
    if (!state.wave) {
      if (state.waveError) loadWave({ activate: true, autoplay: false });
      return;
    }
    if (isWaveActive()) {
      if (player.isPlaying) player.pause();
      else player.togglePlay();
      return;
    }
    if (state.list.mode !== 'wave' || state.list.tracks !== state.wave.tracks) {
      state.list = makeWaveList();
      renderList();
    }
    if (!state.wave.tracks.length) {
      showToast('В волне пока нет треков — попробуйте обновить её', { error: true });
      return;
    }
    playFromList(state.list.tracks, 0);
  }

  function handleMainPlay() {
    if (state.currentTrack) {
      player.togglePlay();
      return;
    }
    if (state.list.tracks && state.list.tracks.length) {
      playFromList(state.list.tracks, 0);
      return;
    }
    toggleWave();
  }

  function seekBy(delta) {
    if (!state.currentTrack) return;
    const total = state.audioDuration || 0;
    if (!total) return;
    const cur = player.getCurrentTime() || 0;
    player.seekTo(Math.max(0, Math.min(total, cur + delta)));
  }

  /* ---------- Настройка волны ---------- */

  function favoriteArtists() {
    const seen = [];
    for (const track of state.favorites) {
      const name = String(track.artist || '').trim();
      if (!name) continue;
      if (!seen.some((x) => normText(x) === normText(name))) seen.push(name);
      if (seen.length >= 8) break;
    }
    return seen.join('|');
  }

  function makeWaveList() {
    const tracks = state.wave ? state.wave.tracks : [];
    return {
      mode: 'wave',
      tracks,
      emptyTitle: state.waveError ? 'Не удалось собрать волну' : 'В волне пока нет треков',
      emptyText: state.waveError
        ? state.waveError + '. Нажмите «Обновить» или измените настройки волны.'
        : 'Попробуйте изменить настройки волны или обновить подборку.'
    };
  }

  async function loadWave(options) {
    const opts = options || {};
    const activate = Boolean(opts.activate);
    const autoplay = Boolean(opts.autoplay);
    const token = ++state.waveReq;

    state.waveLoading = true;
    state.waveError = null;

    if (activate || (state.list.mode === 'wave' && !state.wave)) {
      state.list = makeWaveList();
      renderWaveListState();
    }
    updateWaveUI();
    updatePlayButtons();

    let res = null;
    let error = null;
    try {
      const seeds = state.config.character === 'favorite' ? favoriteArtists() : '';
      res = await MusicApi.wave({
        activity: state.config.activity,
        character: state.config.character,
        mood: state.config.mood,
        language: state.config.language,
        seeds,
        variant: state.config.variant || 0
      });
    } catch (err) {
      error = err;
    }

    if (token !== state.waveReq) return null;

    state.waveLoading = false;
    if (error) {
      state.waveError = error.message || 'Ошибка сети';
      showToast('Не удалось собрать волну: ' + state.waveError, { error: true, duration: 3800 });
    } else {
      state.wave = {
        tracks: Array.isArray(res && res.tracks) ? res.tracks : [],
        provider: (res && res.provider) || 'soundcloud',
        providers: (res && res.providers) || null
      };
      state.waveError = null;
    }

    const showInList = activate || state.list.mode === 'wave';
    if (showInList) {
      state.list = makeWaveList();
      renderWaveListState();
    }
    updateWaveUI();
    updatePlayButtons();
    updateFavoriteUI();

    if (!error && autoplay && state.list.mode === 'wave' && state.list.tracks.length) {
      playFromList(state.list.tracks, 0);
    }
    return error ? null : state.wave;
  }

  function refreshWave() {
    if (state.waveLoading) return;
    const wasPlayingWave = isWaveActive() && player.isPlaying;
    state.config.variant = (state.config.variant || 0) + 1;
    loadWave({ activate: true, autoplay: wasPlayingWave });
  }

  function setConfigValue(group, value) {
    if (!ALLOWED[group] || !ALLOWED[group].includes(value)) return;
    if (state.config[group] === value) return;
    state.config[group] = value;
    state.config.variant = 0;
    saveConfig();
    renderConfigUI();

    const wasPlayingWave = isWaveActive() && player.isPlaying;
    loadWave({ activate: state.list.mode === 'wave', autoplay: wasPlayingWave });
  }

  function resetConfig() {
    const changed = Object.keys(DEFAULTS).some((key) => state.config[key] !== DEFAULTS[key]);
    state.config = Object.assign({ variant: 0 }, DEFAULTS);
    saveConfig();
    renderConfigUI();
    const wasPlayingWave = isWaveActive() && player.isPlaying;
    loadWave({ activate: state.list.mode === 'wave', autoplay: wasPlayingWave });
    showToast(changed ? 'Настройки волны сброшены' : 'Уже выбраны стандартные настройки', { duration: 2000 });
  }

  function renderConfigUI() {
    el.panel.querySelectorAll('[data-config-group]').forEach((group) => {
      const key = group.dataset.configGroup;
      const current = state.config[key];
      group.querySelectorAll('button[data-value]').forEach((btn) => {
        const active = btn.dataset.value === current;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  }

  /* ---------- Подборки ---------- */

  async function loadMixes() {
    state.mixesLoading = true;
    state.mixesError = null;
    renderMixes();
    try {
      const res = await MusicApi.mixes();
      state.mixes = Array.isArray(res && res.mixes) ? res.mixes : [];
    } catch (err) {
      state.mixesError = err.message || 'Ошибка сети';
    } finally {
      state.mixesLoading = false;
      renderMixes();
    }
  }

  function mixCardHtml(mix) {
    const accent = /^#[0-9a-f]{3,8}$/i.test(String(mix.accent || '')) ? mix.accent : '#c9ff4f';
    const id = String(mix.id || '').toLowerCase();
    const image = safeUrl(MIX_COVERS[id] || mix.image);
    return '<button class="mix-card" type="button" data-mix-id="' + esc(mix.id) + '" style="--mix-accent:' + esc(accent) + '" aria-label="Слушать подборку: ' + esc(mix.title) + '">' +
      '<span class="mix-media">' + (image ? '<img src="' + esc(image) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '') + '</span>' +
      '<span class="mix-shade"></span>' +
      '<span class="mix-bottom"><span class="mix-title">' + esc(mix.title) + '</span><span class="mix-sub">' + esc(mix.subtitle || '') + '</span></span>' +
      '<span class="mix-play" aria-hidden="true"><svg class="icon"><use href="#i-play"></use></svg></span>' +
      '</button>';
  }

  function renderMixes() {
    if (state.mixesLoading) {
      let skeleton = '';
      for (let i = 0; i < 6; i++) skeleton += '<div class="mix-skeleton"></div>';
      el.mixesGrid.innerHTML = skeleton;
      return;
    }
    if (state.mixesError) {
      el.mixesGrid.innerHTML = '<div class="mixes-error"><span>Не удалось загрузить подборки: ' + esc(state.mixesError) + '</span>' +
        '<button class="btn btn--ghost" type="button" data-retry-mixes><svg class="icon"><use href="#i-refresh"></use></svg><span>Повторить</span></button></div>';
      return;
    }
    const mixes = state.mixes || [];
    if (!mixes.length) {
      el.mixesGrid.innerHTML = '<div class="mixes-error"><span>Подборки пока недоступны.</span>' +
        '<button class="btn btn--ghost" type="button" data-retry-mixes><svg class="icon"><use href="#i-refresh"></use></svg><span>Повторить</span></button></div>';
      return;
    }
    el.mixesGrid.innerHTML = mixes.map(mixCardHtml).join('');
  }

  function updateMixLoadingUI() {
    el.mixesGrid.querySelectorAll('.mix-card').forEach((card) => {
      const loading = card.dataset.mixId === state.mixLoadingId;
      card.classList.toggle('is-loading', loading);
      const use = card.querySelector('.mix-play use');
      if (use) use.setAttribute('href', loading ? '#i-loader' : '#i-play');
    });
  }

  async function playMix(id) {
    if (!id || state.mixLoadingId) return;
    const variant = state.mixVariants[id] || 0;
    state.mixLoadingId = id;
    updateMixLoadingUI();
    try {
      const res = await MusicApi.mix(id, variant);
      if (!res || !res.mix) throw new Error('Подборка не найдена');
      if (!Array.isArray(res.tracks) || !res.tracks.length) throw new Error('В подборке пока нет треков');
      state.mixVariants[id] = variant + 1;

      state.list = {
        mode: 'mix',
        mixId: id,
        title: res.mix.title || 'Подборка',
        subtitle: res.mix.subtitle || '',
        tracks: res.tracks,
        emptyTitle: 'В подборке пока нет треков',
        emptyText: 'Попробуйте открыть другую подборку.'
      };
      renderList();
      updatePlayButtons();
      scrollToList();
      playFromList(state.list.tracks, 0);
    } catch (err) {
      showToast('Не удалось открыть подборку: ' + (err.message || 'ошибка сети'), { error: true, duration: 3400 });
    } finally {
      state.mixLoadingId = null;
      updateMixLoadingUI();
    }
  }

  /* ---------- Поиск ---------- */

  function isSearchPanelOpen() {
    return Boolean(el.topbar && el.topbar.classList.contains('search-open'));
  }

  function openSearchPanel() {
    if (!el.topbar) return;
    el.topbar.classList.add('search-open');
    if (el.searchToggle) el.searchToggle.setAttribute('aria-expanded', 'true');
    setTimeout(() => {
      try {
        el.searchInput.focus();
        el.searchInput.select();
      } catch (err) { /* noop */ }
    }, 40);
  }

  function focusSearch() {
    if (fsState.open) closeFs();
    if (el.app.classList.contains('drawer-open')) closeDrawer();
    openSearchPanel();
  }

  function clearSearchInput() {
    el.searchInput.value = '';
    el.searchClear.hidden = true;
  }

  function collapseSearchPanel(options) {
    const opts = options || {};
    const hadFocus = Boolean(el.searchBox && el.searchBox.contains(document.activeElement));
    if (el.topbar) el.topbar.classList.remove('search-open');
    if (el.searchToggle) el.searchToggle.setAttribute('aria-expanded', 'false');
    clearTimeout(state.searchDebounce);
    clearSearchInput();
    if (hadFocus && el.searchToggle) {
      try { el.searchToggle.focus({ preventScroll: true }); } catch (err) { /* noop */ }
    }
    if (opts.restore && state.list.mode === 'search') restoreWaveList();
  }

  function onSearchInput() {
    const value = el.searchInput.value;
    el.searchClear.hidden = !value;
    clearTimeout(state.searchDebounce);
    if (!value.trim()) {
      state.searchReq++;
      restoreWaveList();
      return;
    }
    if (!isSearchPanelOpen()) openSearchPanel();
    state.searchDebounce = setTimeout(() => runSearch(value), 380);
  }

  function renderSearchLoading(query) {
    setListHeader('Поиск по каталогу', 'Ищем «' + query + '»…', '');
    el.trackList.innerHTML = '';
    el.trackList.hidden = true;
    showEmptyState('Ищем треки…', 'Запрашиваем SoundCloud и открытые архивы. Обычно это занимает пару секунд.', { loading: true });
    updateFavoriteUI();
  }

  async function runSearch(rawQuery) {
    const query = String(rawQuery || '').trim();
    if (!query) {
      restoreWaveList();
      return;
    }
    clearTimeout(state.searchDebounce);
    const token = ++state.searchReq;

    state.list = { mode: 'search', query, tracks: [], loading: true };
    renderSearchLoading(query);
    updatePlayButtons();

    let res = null;
    let error = null;
    try {
      res = await MusicApi.search(query, 30);
    } catch (err) {
      error = err;
    }
    if (token !== state.searchReq) return;

    if (error) {
      state.list = {
        mode: 'search',
        query,
        tracks: [],
        emptyTitle: 'Поиск не удался',
        emptyText: (error.message || 'Ошибка сети') + '. Проверьте подключение и попробуйте ещё раз.'
      };
      renderList();
      showToast('Поиск временно недоступен: ' + (error.message || 'ошибка сети'), { error: true, duration: 3400 });
    } else {
      state.list = {
        mode: 'search',
        query,
        tracks: Array.isArray(res && res.tracks) ? res.tracks : [],
        provider: res && res.provider
      };
      renderList();
    }
    updatePlayButtons();
  }

  /* ---------- Избранное ---------- */

  function isFavorite(id) {
    return state.favorites.some((t) => t.id === id);
  }

  function updateFavoriteUI() {
    el.favCount.textContent = String(state.favorites.length);
    const viewing = state.list.mode === 'favorites';
    el.favoritesBtn.classList.toggle('is-active', viewing);
    el.favoritesBtn.setAttribute('aria-pressed', viewing ? 'true' : 'false');
    updatePlayerLikeUI();
  }

  function updatePlayerLikeUI() {
    const track = state.currentTrack;
    const fav = Boolean(track && isFavorite(track.id));
    el.playerLike.classList.toggle('is-fav', fav);
    setIcon(el.playerLike.querySelector('svg'), fav ? 'i-heart-filled' : 'i-heart');
    el.playerLike.setAttribute('aria-pressed', fav ? 'true' : 'false');
    el.playerLike.setAttribute('aria-label', fav ? 'Убрать из избранного' : 'Добавить в избранное');
    el.playerLike.title = fav ? 'Убрать из избранного' : 'В избранное';

    updateFsLikeUI(fav);
  }

  function updateRowLikeButtons() {
    el.trackList.querySelectorAll('.track-row').forEach((row) => {
      const fav = isFavorite(row.dataset.trackId);
      const btn = row.querySelector('.row-like');
      if (!btn) return;
      btn.classList.toggle('is-fav', fav);
      btn.setAttribute('aria-pressed', fav ? 'true' : 'false');
      btn.setAttribute('aria-label', fav ? 'Убрать из избранного' : 'Добавить в избранное');
      btn.title = fav ? 'Убрать из избранного' : 'В избранное';
      setIcon(btn.querySelector('svg'), fav ? 'i-heart-filled' : 'i-heart');
    });
  }

  function toggleFavorite(trackOrId) {
    const id = typeof trackOrId === 'string' ? trackOrId : (trackOrId && trackOrId.id);
    if (!id) return;

    let track = null;
    if (typeof trackOrId === 'string') {
      if (state.currentTrack && state.currentTrack.id === id) track = state.currentTrack;
      if (!track) track = state.list.tracks.find((t) => t.id === id) || null;
      if (!track) track = state.favorites.find((t) => t.id === id) || null;
    } else {
      track = trackOrId;
    }

    const idx = state.favorites.findIndex((t) => t.id === id);
    if (idx >= 0) {
      state.favorites.splice(idx, 1);
      persistFavorites();
      showToast('Удалено из избранного' + (track ? ': ' + truncate(track.title, 36) : ''), { duration: 1800 });
    } else {
      if (!track || !track.streamUrl) return;
      const copy = cleanTrack(track);
      state.favorites.unshift(copy);
      persistFavorites();
      showToast('В избранном: ' + truncate(copy.artist, 22) + ' — ' + truncate(copy.title, 36), { duration: 1800 });
    }

    if (state.list.mode === 'favorites') {
      state.list.tracks = state.favorites.slice();
      renderList();
    }
    updateFavoriteUI();
    updateRowLikeButtons();
  }

  function toggleFavoritesView() {
    if (state.list.mode === 'favorites') {
      clearSearchInput();
      restoreWaveList();
      return;
    }
    clearSearchInput();
    clearTimeout(state.searchDebounce);
    state.searchReq++;
    state.list = {
      mode: 'favorites',
      tracks: state.favorites.slice(),
      emptyTitle: 'В избранном пока пусто',
      emptyText: 'Нажимайте на сердечко у трека или в плеере — он появится здесь. Артисты из избранного влияют на «Любимое» в волне.'
    };
    renderList();
    updatePlayButtons();
    scrollToList();
  }

  /* ---------- Список треков ---------- */

  function setListHeader(eyebrow, title, count) {
    el.listEyebrow.textContent = eyebrow;
    el.listHeading.textContent = title;
    el.listCount.textContent = count || '';
  }

  function showEmptyState(title, text, options) {
    const opts = options || {};
    const loading = Boolean(opts.loading);
    const iconWrap = el.emptyState.querySelector('.empty-icon');
    if (iconWrap) {
      iconWrap.classList.toggle('is-loading', loading);
      setIcon(iconWrap.querySelector('svg'), loading ? 'i-loader' : 'i-music');
    }
    el.emptyTitle.textContent = title;
    el.emptyText.textContent = text;
    el.emptyState.hidden = false;
    el.emptyState.setAttribute('aria-busy', loading ? 'true' : 'false');
  }

  function rowHtml(track, index) {
    const fav = isFavorite(track.id);
    const thumb = safeUrl(track.thumbnail);
    const isPreview = track.fullTrack === false || Boolean(track.preview);
    const durValue = track.duration ? formatTime(track.duration) : '';
    const durTitle = (isPreview ? '30-секундное превью' : 'Полный трек') +
      ' · ' + sourceName(track.source) + (durValue ? ' · ' + durValue : '');
    return '<div class="track-row" role="listitem" tabindex="0" data-index="' + index + '" data-track-id="' + esc(track.id) + '" data-source="' + esc(track.source || '') + '" aria-label="' + esc(track.title + ' — ' + track.artist) + '">' +
      '<div class="track-index" aria-hidden="true">' +
        '<span class="row-num">' + (index + 1) + '</span>' +
        '<span class="row-play"><svg class="icon"><use href="#i-play"></use></svg></span>' +
        '<span class="row-eq"><i></i><i></i><i></i><i></i></span>' +
      '</div>' +
      '<div class="track-main">' +
        '<div class="row-cover">' + (thumb ? '<img src="' + esc(thumb) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '') + '</div>' +
        '<div class="track-text">' +
          '<div class="row-title-line"><span class="row-title" title="' + esc(track.title) + '">' + esc(track.title) + '</span>' +
            (track.explicit ? '<span class="explicit-badge" title="Explicit — содержит ненормативную лексику">E</span>' : '') +
          '</div>' +
          '<span class="row-artist" title="' + esc(track.artist) + '">' + esc(track.artist) + '</span>' +
        '</div>' +
      '</div>' +
      '<span class="row-album" title="' + esc(track.album || '') + '">' + esc(track.album || '') + '</span>' +
      '<span class="row-duration" title="' + esc(durTitle) + '">' + durValue + '</span>' +
      '<button class="row-like' + (fav ? ' is-fav' : '') + '" type="button" aria-pressed="' + (fav ? 'true' : 'false') + '" aria-label="' + (fav ? 'Убрать из избранного' : 'Добавить в избранное') + '" title="' + (fav ? 'Убрать из избранного' : 'В избранное') + '">' +
        '<svg class="icon"><use href="#' + (fav ? 'i-heart-filled' : 'i-heart') + '"></use></svg>' +
      '</button>' +
    '</div>';
  }

  function listHeaderInfo() {
    const list = state.list;
    const tracks = Array.isArray(list.tracks) ? list.tracks : [];
    const count = tracks.length ? formatCount(tracks.length) : '';
    switch (list.mode) {
      case 'wave':
        return {
          eyebrow: 'Персональный поток',
          title: 'Очередь волны',
          count,
          emptyTitle: list.emptyTitle || 'В волне пока нет треков',
          emptyText: list.emptyText || 'Попробуйте изменить настройки волны или обновить подборку.'
        };
      case 'mix':
        return {
          eyebrow: list.subtitle ? 'Подборка · ' + list.subtitle : 'Подборка',
          title: list.title || 'Подборка',
          count,
          emptyTitle: list.emptyTitle || 'В подборке пока нет треков',
          emptyText: list.emptyText || 'Попробуйте открыть другую подборку.'
        };
      case 'search':
        return {
          eyebrow: 'Поиск по каталогу',
          title: 'Результаты: «' + list.query + '»',
          count: tracks.length ? 'Найдено: ' + tracks.length : '',
          emptyTitle: list.emptyTitle || 'По запросу «' + list.query + '» ничего не нашлось',
          emptyText: list.emptyText || 'Попробуйте изменить запрос или проверить раскладку клавиатуры.'
        };
      case 'favorites':
        return {
          eyebrow: 'Ваша коллекция',
          title: 'Избранное',
          count,
          emptyTitle: list.emptyTitle || 'В избранном пока пусто',
          emptyText: list.emptyText || 'Нажимайте на сердечко у трека или в плеере — он появится здесь. Артисты из избранного влияют на «Любимое» в волне.'
        };
      default:
        return { eyebrow: 'Музыка', title: 'Треки', count, emptyTitle: 'Пока пусто', emptyText: 'Запустите волну или выберите подборку.' };
    }
  }

  function renderList() {
    const info = listHeaderInfo();
    const tracks = Array.isArray(state.list.tracks) ? state.list.tracks : [];
    setListHeader(info.eyebrow, info.title, info.count);

    if (!tracks.length) {
      el.trackList.innerHTML = '';
      el.trackList.hidden = true;
      showEmptyState(info.emptyTitle, info.emptyText);
      updateFavoriteUI();
      return;
    }

    el.emptyState.hidden = true;
    el.trackList.hidden = false;
    el.trackList.innerHTML = tracks.map(rowHtml).join('');
    renderRowStates();
    updateFavoriteUI();
  }

  function renderWaveListState() {
    if (!state.wave && state.waveLoading) {
      setListHeader('Персональный поток', 'Очередь волны', '');
      el.trackList.innerHTML = '';
      el.trackList.hidden = true;
      showEmptyState('Собираем вашу волну…', 'Подбираем треки под ваши настройки: занятие, характер, настроение и язык.', { loading: true });
      updateFavoriteUI();
      return;
    }
    renderList();
  }

  function renderRowStates() {
    const currentId = state.currentTrack ? state.currentTrack.id : null;
    const playing = Boolean(player && player.isPlaying);
    el.trackList.querySelectorAll('.track-row').forEach((row) => {
      const isCurrent = Boolean(currentId && row.dataset.trackId === currentId);
      row.classList.toggle('is-current', isCurrent);
      row.classList.toggle('is-playing', isCurrent && playing);
      if (isCurrent) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    });
  }

  function restoreWaveList() {
    clearTimeout(state.searchDebounce);
    state.searchReq++;
    state.list = makeWaveList();
    renderWaveListState();
    updatePlayButtons();
    updateWaveUI();
  }

  function scrollToList() {
    if (!el.listSection) return;
    try { el.listSection.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    catch (err) { el.listSection.scrollIntoView(); }
  }

  /* ---------- Интерфейс волны ---------- */

  function getUpcomingWaveTracks() {
    const tracks = state.wave ? state.wave.tracks : [];
    if (!tracks.length) return [];
    if (isWaveActive()) {
      const idx = tracks.findIndex((t) => t.id === state.currentTrack.id);
      const next = [];
      for (let i = 1; i <= 2 && i < tracks.length; i++) next.push(tracks[(idx + i) % tracks.length]);
      return next;
    }
    return tracks.slice(0, 2);
  }

  function updateWaveNext() {
    if (state.waveLoading && !state.wave) {
      el.waveNext.textContent = 'Собираем вашу волну…';
      el.waveNext.removeAttribute('title');
      return;
    }
    if (!state.wave) {
      el.waveNext.textContent = state.waveError
        ? 'Не удалось собрать волну — попробуйте обновить.'
        : 'Собираем вашу волну…';
      el.waveNext.removeAttribute('title');
      return;
    }
    const upcoming = getUpcomingWaveTracks();
    if (!upcoming.length) {
      el.waveNext.textContent = 'В волне пока нет треков';
      el.waveNext.removeAttribute('title');
      return;
    }
    el.waveNext.innerHTML = 'Далее: ' + upcoming.map((t) =>
      '<strong>' + esc(truncate(t.artist, 22)) + '</strong> — ' + esc(truncate(t.title, 30))
    ).join(' · ');
    el.waveNext.title = 'Далее: ' + upcoming.map((t) => t.artist + ' — ' + t.title).join('; ');
  }

  function updateWaveUI() {
    const c = state.config;
    el.orbConfigText.textContent = 'Настроить';
    const configTitle = 'Настроить волну: ' + LABELS.activity[c.activity] + ', ' + LABELS.character[c.character] + ', ' + LABELS.mood[c.mood] + ', ' + LABELS.language[c.language];
    el.orbConfigTag.title = configTitle;
    el.orbConfigTag.setAttribute('aria-label', configTitle);
    el.orbLangTag.textContent = LABELS.activity[c.activity] + ' · ' + LABELS.mood[c.mood] + ' · ' + LABELS.language[c.language];
    el.orbLangTag.title = 'Занятие: ' + LABELS.activity[c.activity] + '. Характер: ' + LABELS.character[c.character] + '. Настроение: ' + LABELS.mood[c.mood] + '. Язык: ' + LABELS.language[c.language];

    if (state.waveLoading) {
      el.waveSourceLabel.textContent = state.wave ? 'Обновляем поток…' : 'Собираем волну…';
    } else if (state.wave) {
      el.waveSourceLabel.textContent = waveProviderLabel(state.wave.provider);
    } else {
      el.waveSourceLabel.textContent = 'Источник недоступен';
    }

    if (state.wave) {
      el.waveMeta.textContent = formatCount(state.wave.tracks.length) + ' · полные треки';
    } else {
      el.waveMeta.textContent = 'Полные треки';
    }

    updateWaveNext();
    updateOrbState();
  }

  function updateOrbState() {
    const waveActive = isWaveActive();
    const wavePlaying = waveActive && player.isPlaying;
    el.orb.classList.toggle('is-playing', wavePlaying);
    el.orb.classList.toggle('is-loading', state.waveLoading);
    if (el.waveSection) el.waveSection.classList.toggle('is-playing', wavePlaying);
    if (water) water.setEnergy(wavePlaying ? 1 : (state.waveLoading ? 0.65 : (waveActive ? 0.5 : 0.25)));
  }

  function updatePlayButtons() {
    if (!player) return;
    const waveActive = isWaveActive();
    const wavePlaying = waveActive && player.isPlaying;
    const loadingWave = state.waveLoading;
    const isPlaying = player.isPlaying;

    updateOrbState();

    // Кнопка на орбе
    setIcon(el.orbPlay.querySelector('svg'), loadingWave ? 'i-loader' : (wavePlaying ? 'i-pause' : 'i-play'));
    el.orbPlay.classList.toggle('is-playing', wavePlaying && !loadingWave);
    el.orbPlay.classList.toggle('is-loading', loadingWave);
    el.orbPlay.disabled = loadingWave;
    el.orbPlay.setAttribute('aria-label', wavePlaying ? 'Пауза' : 'Слушать волну');
    el.orbPlay.title = wavePlaying ? 'Пауза' : 'Слушать волну';

    // Основная кнопка под орбом
    setIcon(el.waveStartBtn.querySelector('svg'), loadingWave ? 'i-loader' : (wavePlaying ? 'i-pause' : 'i-play'));
    el.waveStartBtn.classList.toggle('is-loading', loadingWave);
    el.waveStartBtn.classList.toggle('is-playing', wavePlaying && !loadingWave);
    el.waveStartBtn.disabled = loadingWave;
    el.waveStartLabel.textContent = loadingWave ? 'Собираем…' : (wavePlaying ? 'Пауза' : 'Слушать волну');

    // Кнопка обновления
    el.waveRefreshBtn.disabled = loadingWave;
    el.waveRefreshBtn.classList.toggle('is-loading', loadingWave);

    // Нижний плеер
    const mainLoading = Boolean(state.loading) && !isPlaying;
    setIcon(el.playBtn.querySelector('svg'), mainLoading ? 'i-loader' : (isPlaying ? 'i-pause' : 'i-play'));
    el.playBtn.classList.toggle('is-playing', isPlaying);
    el.playBtn.classList.toggle('is-loading', mainLoading);
    el.playBtn.setAttribute('aria-label', isPlaying ? 'Пауза' : 'Играть');
    el.playBtn.title = isPlaying ? 'Пауза (Пробел)' : 'Играть (Пробел)';

    // Полноэкранный плеер
    updateFsPlayButton();
  }

  /* ---------- Нижний плеер ---------- */

  function updatePlayerTrackUI() {
    const track = state.currentTrack;
    if (track) {
      const cover = safeUrl(track.thumbnail, FALLBACK_COVER);
      delete el.playerCover.dataset.fallback;
      if (el.playerCover.getAttribute('src') !== cover) el.playerCover.src = cover;
      el.playerCover.alt = 'Обложка: ' + track.title + ' — ' + track.artist;
      el.playerTitle.textContent = track.title;
      el.playerTitle.title = track.title;
      const sub = [track.artist, track.album].filter(Boolean).join(' · ');
      el.playerArtist.textContent = sub;
      el.playerArtist.title = sub;
      el.playerExplicit.hidden = !track.explicit;
      const isPreview = track.fullTrack === false || Boolean(track.preview);
      el.playerSource.hidden = false;
      el.playerSource.textContent = sourceName(track.source) + (isPreview ? ' · превью' : '');
      el.playerSource.title = 'Источник: ' + sourceName(track.source) + (isPreview ? ' · 30-секундное превью' : ' · полный трек');
    } else {
      delete el.playerCover.dataset.fallback;
      el.playerCover.src = FALLBACK_COVER;
      el.playerCover.alt = 'Обложка трека';
      el.playerTitle.textContent = 'Выберите трек';
      el.playerTitle.removeAttribute('title');
      el.playerArtist.textContent = 'Запустите волну или откройте подборку';
      el.playerArtist.removeAttribute('title');
      el.playerExplicit.hidden = true;
      el.playerSource.hidden = true;
      el.playerSource.textContent = '';
      el.playerSource.removeAttribute('title');
    }
    updatePlayerLikeUI();
  }

  function updateProgressUI(current, total) {
    const cur = isFinite(current) && current > 0 ? current : 0;
    const dur = isFinite(total) && total > 0 ? total : 0;
    const ratio = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    const value = Math.round(ratio * 1000);
    el.progressBar.value = String(value);
    el.progressBar.style.setProperty('--fill', (ratio * 100).toFixed(2) + '%');
    el.progressBar.setAttribute('aria-valuetext', formatTime(cur) + ' из ' + formatTime(dur));
    el.currentTime.textContent = formatTime(cur);
    el.duration.textContent = formatTime(dur);

    // Дублируем прогресс в полноэкранном плеере, если пользователь не тянет его ползунок.
    if (el.fsProgress && !fsState.dragging) {
      el.fsProgress.value = String(value);
      el.fsProgress.style.setProperty('--fill', (ratio * 100).toFixed(2) + '%');
      el.fsProgress.setAttribute('aria-valuetext', formatTime(cur) + ' из ' + formatTime(dur));
      if (el.fsCurrent) el.fsCurrent.textContent = formatTime(cur);
      if (el.fsDuration) el.fsDuration.textContent = formatTime(dur);
    }
    // Синхронизированный текст: подсвечиваем текущую строку
    if (fsState.sheet === 'lyrics') updateLyricsSync(cur, false);
  }

  function onProgressInput() {
    const value = Math.max(0, Math.min(1000, Number(el.progressBar.value) || 0));
    state.dragging = true;
    state.dragValue = value;
    const total = state.audioDuration || 0;
    el.progressBar.style.setProperty('--fill', (value / 10).toFixed(1) + '%');
    el.currentTime.textContent = formatTime(total * value / 1000);
  }

  function onProgressChange() {
    if (!state.dragging) return;
    const value = Math.max(0, Math.min(1000, Number(el.progressBar.value) || 0));
    state.dragging = false;
    player.seekToProgress(value);
  }

  function updateVolumeUI() {
    el.volumeSlider.value = String(state.volume);
    el.volumeSlider.style.setProperty('--fill', state.volume + '%');
    const silent = state.muted || state.volume === 0;
    setIcon(el.muteBtn.querySelector('svg'), silent ? 'i-volume-x' : 'i-volume');
    el.muteBtn.classList.toggle('is-active', silent);
    el.muteBtn.setAttribute('aria-label', silent ? 'Включить звук' : 'Выключить звук');
    el.muteBtn.title = silent ? 'Включить звук (M)' : 'Выключить звук (M)';
  }

  function applyVolume() {
    if (!player) return;
    player.setVolume(state.volume);
    player.audio.muted = state.muted;
    updateVolumeUI();
  }

  function onVolumeInput() {
    const value = Math.max(0, Math.min(100, Math.round(Number(el.volumeSlider.value) || 0)));
    state.volume = value;
    if (state.muted && value > 0) state.muted = false;
    if (state.volume === 0) state.muted = true;
    applyVolume();
    writeJson(LS.volume, state.volume);
    writeJson(LS.muted, state.muted);
  }

  function toggleMute() {
    state.muted = !state.muted;
    if (!state.muted && state.volume === 0) state.volume = 70;
    applyVolume();
    writeJson(LS.volume, state.volume);
    writeJson(LS.muted, state.muted);
  }

  function updateModeButtons() {
    el.shuffleBtn.classList.toggle('is-active', state.shuffle);
    el.shuffleBtn.setAttribute('aria-pressed', state.shuffle ? 'true' : 'false');
    el.shuffleBtn.title = state.shuffle ? 'Перемешивание включено' : 'Перемешать';

    const repeatActive = state.repeatMode !== 'off';
    el.repeatBtn.classList.toggle('is-active', repeatActive);
    el.repeatBtn.setAttribute('aria-pressed', repeatActive ? 'true' : 'false');
    setIcon(el.repeatBtn.querySelector('svg'), state.repeatMode === 'one' ? 'i-repeat-one' : 'i-repeat');
    const title = state.repeatMode === 'one' ? 'Повтор одного трека' : (state.repeatMode === 'all' ? 'Повтор очереди' : 'Повтор');
    el.repeatBtn.title = title;
    el.repeatBtn.setAttribute('aria-label', title);

    updateFsModes();
  }

  function toggleShuffle() {
    state.shuffle = !state.shuffle;
    player.setShuffle(state.shuffle);
    savePlayback();
    updateModeButtons();
    showToast(state.shuffle ? 'Перемешивание включено' : 'Перемешивание выключено', { duration: 1500 });
  }

  function cycleRepeat() {
    state.repeatMode = state.repeatMode === 'off' ? 'all' : (state.repeatMode === 'all' ? 'one' : 'off');
    player.setRepeat(state.repeatMode === 'all');
    player.setRepeatOne(state.repeatMode === 'one');
    savePlayback();
    updateModeButtons();
    const text = state.repeatMode === 'one' ? 'Повтор одного трека' : (state.repeatMode === 'all' ? 'Повтор очереди' : 'Повтор выключен');
    showToast(text, { duration: 1500 });
  }

  /* ---------- Drawer / панель ---------- */

  function openDrawer() {
    if (fsState.open) return;
    el.app.classList.add('drawer-open');
    el.drawerBackdrop.setAttribute('aria-hidden', 'false');
    if (el.openConfig) el.openConfig.setAttribute('aria-expanded', 'true');
    if (el.orbConfigTag) el.orbConfigTag.setAttribute('aria-expanded', 'true');
    if (el.panel) el.panel.removeAttribute('inert');
    setTimeout(() => {
      if (el.app.classList.contains('drawer-open') && el.closeConfig) {
        try { el.closeConfig.focus({ preventScroll: true }); } catch (err) { /* noop */ }
      }
    }, 140);
  }

  function closeDrawer() {
    const wasOpen = el.app.classList.contains('drawer-open');
    el.app.classList.remove('drawer-open');
    el.drawerBackdrop.setAttribute('aria-hidden', 'true');
    if (el.openConfig) el.openConfig.setAttribute('aria-expanded', 'false');
    if (el.orbConfigTag) el.orbConfigTag.setAttribute('aria-expanded', 'false');
    if (wasOpen && el.orbConfigTag) {
      try { el.orbConfigTag.focus({ preventScroll: true }); } catch (err) { /* noop */ }
    }
  }

  function onOrbConfigTagClick() {
    openDrawer();
  }

  /* ---------- Полноэкранный плеер ---------- */

  const SLEEP_OPTIONS = [
    { value: 'off', label: 'Выключен', hint: 'Музыка играет без ограничений' },
    { value: '15', label: '15 минут', hint: 'Пауза через 15 минут' },
    { value: '30', label: '30 минут', hint: 'Пауза через полчаса' },
    { value: '60', label: '1 час', hint: 'Пауза через час' },
    { value: 'track', label: 'До конца трека', hint: 'Остановится, когда закончится текущий трек' }
  ];

  function updateFsPlayButton() {
    if (!el.fsPlay) return;
    const isPlaying = Boolean(player && player.isPlaying);
    const loading = Boolean(state.loading) && !isPlaying;
    setIcon(el.fsPlay.querySelector('svg'), loading ? 'i-loader' : (isPlaying ? 'i-pause' : 'i-play'));
    el.fsPlay.classList.toggle('is-playing', isPlaying);
    el.fsPlay.classList.toggle('is-loading', loading);
    el.fsPlay.setAttribute('aria-label', isPlaying ? 'Пауза' : 'Играть');
    el.fsPlay.title = isPlaying ? 'Пауза (Пробел)' : 'Играть (Пробел)';
  }

  function updateFsModes() {
    if (el.fsShuffle) {
      el.fsShuffle.classList.toggle('is-active', state.shuffle);
      el.fsShuffle.setAttribute('aria-pressed', state.shuffle ? 'true' : 'false');
      el.fsShuffle.title = state.shuffle ? 'Перемешивание включено' : 'Перемешать';
      el.fsShuffle.setAttribute('aria-label', el.fsShuffle.title);
    }
    if (el.fsRepeat) {
      const active = state.repeatMode !== 'off';
      el.fsRepeat.classList.toggle('is-active', active);
      el.fsRepeat.setAttribute('aria-pressed', active ? 'true' : 'false');
      setIcon(el.fsRepeat.querySelector('svg'), state.repeatMode === 'one' ? 'i-repeat-one' : 'i-repeat');
      const title = state.repeatMode === 'one' ? 'Повтор одного трека' : (state.repeatMode === 'all' ? 'Повтор очереди' : 'Повтор выключен');
      el.fsRepeat.title = title;
      el.fsRepeat.setAttribute('aria-label', title);
    }
  }

  function updateFsLikeUI(fav) {
    if (!el.fsLike) return;
    el.fsLike.classList.toggle('is-fav', fav);
    setIcon(el.fsLike.querySelector('svg'), fav ? 'i-heart-filled' : 'i-heart');
    el.fsLike.setAttribute('aria-pressed', fav ? 'true' : 'false');
    const label = fav ? 'Убрать из избранного' : 'Добавить в избранное';
    el.fsLike.setAttribute('aria-label', label);
    el.fsLike.title = label;
  }

  function applyFsPalette(palette, artUrl, layer) {
    if (!palette || !el.fsPlayer) return;
    fsState.palette = palette;
    const root = el.fsPlayer;
    root.style.setProperty('--fs-top', palette.top);
    root.style.setProperty('--fs-mid', palette.mid);
    root.style.setProperty('--fs-bot', palette.bot);
    root.style.setProperty('--fs-accent', palette.accent);
    root.style.setProperty('--fs-accent-2', palette.accent2);
    root.style.setProperty('--fs-accent-soft', palette.accentSoft);
    root.style.setProperty('--fs-accent-glow', palette.accentGlow);
    root.style.setProperty('--fs-ink', palette.ink);
    root.style.setProperty('--fs-ink-soft', palette.inkSoft);
    root.dataset.ink = palette.dark ? 'dark' : 'light';

    // Слои 0 и 1 чередуются: мгновенный оттенок — на слой 0, цвета обложки — на слой 1.
    let next;
    if (layer === 0 || layer === 1) {
      next = layer;
    } else {
      fsState.bgIndex = fsState.bgIndex ? 0 : 1;
      next = fsState.bgIndex;
    }
    fsState.bgIndex = next;
    const tints = [el.fsTintA, el.fsTintB];
    const arts = [el.fsArtA, el.fsArtB];
    const safeArt = artUrl ? String(artUrl).replace(/["\\]/g, '\\$&') : '';
    tints.forEach((node, i) => {
      if (!node) return;
      if (i === next) {
        node.style.background = 'radial-gradient(105% 60% at 50% -6%, ' + palette.accentSoft + ' 0%, rgba(0, 0, 0, 0) 62%), ' +
          'linear-gradient(178deg, ' + palette.top + ' 0%, ' + palette.mid + ' 46%, ' + palette.bot + ' 100%)';
      }
      node.classList.toggle('is-on', i === next);
    });
    arts.forEach((node, i) => {
      if (!node) return;
      if (i === next) node.style.backgroundImage = safeArt ? 'url("' + safeArt + '")' : 'none';
      node.classList.toggle('is-on', i === next);
    });
    if (el.fsArtGlow) el.fsArtGlow.style.background = 'linear-gradient(140deg, ' + palette.accent + ', ' + palette.accent2 + ')';
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', palette.bot);
  }

  function syncFsTrack(track) {
    if (!el.fsPlayer) return;
    const hasTrack = Boolean(track);
    const cover = hasTrack ? safeUrl(track.thumbnail, FALLBACK_COVER) : FALLBACK_COVER;
    if (el.fsCover && el.fsCover.getAttribute('src') !== cover) {
      delete el.fsCover.dataset.fallback;
      el.fsCover.src = cover;
    }
    if (el.fsCover) el.fsCover.alt = hasTrack ? 'Обложка: ' + track.title + ' — ' + track.artist : 'Обложка трека';
    if (el.fsMiniCover) {
      if (el.fsMiniCover.getAttribute('src') !== cover) el.fsMiniCover.src = cover;
      el.fsMiniCover.alt = '';
    }
    if (el.fsTitle) {
      el.fsTitle.textContent = hasTrack ? track.title : 'Выберите трек';
      el.fsTitle.title = hasTrack ? track.title : '';
    }
    if (el.fsArtist) el.fsArtist.textContent = hasTrack ? track.artist : 'Spotify Remaster';
    if (el.fsAlbum) {
      const album = hasTrack && track.album ? track.album : '';
      el.fsAlbum.textContent = hasTrack
        ? (album ? 'Альбом · ' + album : 'Spotify Remaster · Моя волна')
        : '—';
      el.fsAlbum.title = album;
    }
    if (el.fsExplicit) el.fsExplicit.hidden = !(hasTrack && track.explicit);
    if (fsState.sheet) closeSheet(true);

    if (fsState.paletteUrl === cover && fsState.palette) return;
    fsState.paletteUrl = cover;
    const seed = hasTrack ? (track.id + '|' + (track.thumbnail || '')) : 'spotify-remaster';
    const token = ++fsState.paletteToken;
    // Сначала мгновенно применяем оттенок по треку (слой 0), затем подменяем его цветами обложки (слой 1).
    applyFsPalette(fallbackPalette(seed), cover, 0);
    extractPaletteFromImage(cover, seed).then((palette) => {
      if (token !== fsState.paletteToken) return;
      applyFsPalette(palette, cover, 1);
    });
  }

  function openFs() {
    if (!el.fsPlayer || fsState.open) return;
    if (!state.currentTrack) {
      showToast('Сначала включите трек', { duration: 1700 });
      return;
    }
    fsState.open = true;
    clearTimeout(fsState.closeTimer);
    fsState.lastFocus = document.activeElement && document.activeElement.focus ? document.activeElement : null;
    syncFsTrack(state.currentTrack);
    el.fsPlayer.hidden = false;
    void el.fsPlayer.offsetWidth;
    el.fsPlayer.classList.add('is-open');
    document.body.classList.add('fs-open');
    if (el.app) el.app.inert = true;
    if (water) water.setActive(false);

    const total = state.audioDuration || (player ? player.getDuration() : 0);
    updateProgressUI(player ? player.getCurrentTime() : 0, total);
    updateFsPlayButton();
    updateFsModes();
    updateSleepUI();

    setTimeout(() => {
      if (fsState.open && !fsState.sheet && el.fsPlay) {
        try { el.fsPlay.focus({ preventScroll: true }); } catch (err) { /* noop */ }
      }
    }, 90);
  }

  function closeFs() {
    if (!fsState.open) return;
    if (fsState.sheet) closeSheet(true);
    fsState.open = false;
    el.fsPlayer.classList.remove('is-open');
    resetFsDragVisual();
    document.body.classList.remove('fs-open');
    if (el.app) el.app.inert = false;
    if (water) water.setActive(true);
    clearTimeout(fsState.closeTimer);
    fsState.closeTimer = setTimeout(() => {
      if (!fsState.open && el.fsPlayer) el.fsPlayer.hidden = true;
    }, 420);
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', '#020504');
    const prev = fsState.lastFocus;
    fsState.lastFocus = null;
    let focusTarget = prev;
    if (!focusTarget || !document.contains(focusTarget) || focusTarget === document.body || el.fsPlayer.contains(focusTarget)) {
      focusTarget = el.playerExpand;
    }
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch (err) { /* noop */ }
    }
  }

  /* ---------- Шторки (очередь, качество, текст, таймер, действия) ---------- */

  function sheetTitle(kind) {
    switch (kind) {
      case 'queue': return 'Очередь воспроизведения';
      case 'quality': return 'Качество и источник';
      case 'lyrics': return 'Текст песни';
      case 'timer': return 'Таймер сна';
      default: return 'Действия с треком';
    }
  }

  function openSheet(kind) {
    if (!fsState.open || !el.fsSheet) return;
    if (!fsState.sheet) {
      fsState.sheetTrigger = (document.activeElement && el.fsPlayer.contains(document.activeElement)) ? document.activeElement : null;
    }
    fsState.sheet = kind;
    if (kind === 'lyrics') loadLyricsForCurrent(false);
    renderSheet();
    el.fsSheet.hidden = false;
    void el.fsSheet.offsetWidth;
    el.fsSheet.classList.add('is-open');
    if (el.fsShell) el.fsShell.classList.add('is-behind-sheet');
    setTimeout(() => {
      if (fsState.sheet !== kind) return;
      const panel = el.fsSheet.querySelector('.fs-sheet-panel');
      const target = panel && (panel.querySelector('[data-autofocus]') || el.fsSheetClose);
      if (target) { try { target.focus({ preventScroll: true }); } catch (err) { /* noop */ } }
    }, 60);
  }

  function closeSheet(silent) {
    if (!el.fsSheet) return;
    const wasOpen = Boolean(fsState.sheet);
    fsState.sheet = null;
    el.fsSheet.classList.remove('is-open');
    el.fsSheet.hidden = true;
    if (el.fsShell) el.fsShell.classList.remove('is-behind-sheet');
    const trigger = fsState.sheetTrigger;
    fsState.sheetTrigger = null;
    if (!silent && wasOpen && trigger && document.contains(trigger)) {
      try { trigger.focus({ preventScroll: true }); } catch (err) { /* noop */ }
    }
  }

  function sourceLink(track) {
    const link = String((track && track.link) || '').trim();
    return /^https?:\/\//i.test(link) ? link : '';
  }

  function queueSheetHtml() {
    const list = (player && Array.isArray(player.playlist)) ? player.playlist : [];
    const current = player ? player.currentIndex : -1;
    const playing = Boolean(player && player.isPlaying);
    if (!list.length) {
      return '<div class="fs-sheet-empty"><p>Очередь пока пуста. Включите волну, подборку или найдите трек через поиск.</p></div>';
    }
    const head = '<div class="fs-queue-info">В очереди ' + list.length + ' ' + plural(list.length, 'трек', 'трека', 'треков') + ' · нажмите, чтобы включить</div>';
    const rows = list.map((t, i) => {
      const isCurrent = i === current;
      const thumb = safeUrl(t.thumbnail);
      return '<button class="fs-qitem' + (isCurrent ? ' is-current' : '') + (isCurrent && playing ? ' is-playing' : '') + '" type="button" role="option" aria-selected="' + (isCurrent ? 'true' : 'false') + '" data-queue-index="' + i + '">' +
        '<span class="fs-qnum" aria-hidden="true">' + (isCurrent ? '<span class="row-eq"><i></i><i></i><i></i><i></i></span>' : (i + 1)) + '</span>' +
        '<span class="fs-qcover" aria-hidden="true">' + (thumb ? '<img src="' + esc(thumb) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '') + '</span>' +
        '<span class="fs-qmeta"><strong>' + esc(t.title) + '</strong><small>' + esc(t.artist) + '</small></span>' +
        '<span class="fs-qdur">' + (t.duration ? formatTime(t.duration) : '') + '</span>' +
        '</button>';
    }).join('');
    return head + '<div class="fs-queue-list" role="listbox" aria-label="Очередь воспроизведения">' + rows + '</div>';
  }

  function qualitySheetHtml() {
    const t = state.currentTrack;
    if (!t) return '<div class="fs-sheet-empty"><p>Трек ещё не выбран.</p></div>';
    const isPreview = t.fullTrack === false || Boolean(t.preview);
    const stream = String(t.streamUrl || '');
    const transport = (t.hls || /\.m3u8(\?|#|$)/i.test(stream))
      ? 'HLS — адаптивный поток'
      : (/\.mp3(\?|#|$)/i.test(stream) ? 'MP3 — прогрессивный поток' : 'Потоковый аудиопоток');
    const rows = [
      ['Источник', sourceName(t.source)],
      ['Формат', transport],
      ['Длительность', t.duration ? formatTime(t.duration) : '—'],
      ['Тип записи', isPreview ? '30-секундное превью' : 'Полный трек']
    ];
    const link = sourceLink(t);
    return '<div class="fs-quality-card">' +
        '<span class="fs-quality-badge' + (isPreview ? ' is-preview' : '') + '">' + (isPreview ? 'PREVIEW' : 'HQ') + '</span>' +
        '<div class="fs-quality-title"><strong>' + esc(t.title) + '</strong><span>' + esc(t.artist) + '</span></div>' +
      '</div>' +
      '<dl class="fs-quality-list">' + rows.map((row) => '<div><dt>' + esc(row[0]) + '</dt><dd>' + esc(row[1]) + '</dd></div>').join('') + '</dl>' +
      '<p class="fs-sheet-note">Звук воспроизводится в том качестве, которое отдаёт источник. Мы не пережимаем поток: HLS-сегменты SoundCloud идут через локальный прокси, открытые архивы — напрямую.</p>' +
      (link ? '<a class="fs-btn fs-btn--soft" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer"><svg class="icon"><use href="#i-share"></use></svg><span>Открыть страницу трека</span></a>' : '');
  }

  function parseSyncedLyrics(raw) {
    const lines = [];
    const source = String(raw || '').replace(/\r\n/g, '\n');
    if (!source.trim()) return lines;
    const tagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    source.split('\n').forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      const times = [];
      let match;
      tagRe.lastIndex = 0;
      while ((match = tagRe.exec(line))) {
        const min = Number(match[1]) || 0;
        const sec = Number(match[2]) || 0;
        let frac = match[3] || '0';
        if (frac.length === 1) frac += '00';
        else if (frac.length === 2) frac += '0';
        times.push(min * 60 + sec + Number(frac.slice(0, 3)) / 1000);
      }
      if (!times.length) return;
      tagRe.lastIndex = 0;
      const content = line
        .replace(tagRe, '')
        .replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!content) return;
      times.forEach((time) => lines.push({ time, text: content }));
    });
    lines.sort((a, b) => a.time - b.time);
    return lines.filter((l, i) => i === 0 || l.time !== lines[i - 1].time || l.text !== lines[i - 1].text);
  }

  function loadLyricsForCurrent(force) {
    const track = state.currentTrack;
    if (!track) return;
    const key = track.id;
    const cached = fsState.lyrics[key];
    if (cached && cached.loading && !force) return;
    if (cached && !cached.error && !cached.loading && !force && (cached.text || cached.instrumental)) return;
    fsState.lyrics[key] = { loading: true };
    fsState.lyricsSyncKey = '';
    const duration = track.duration || state.audioDuration || player.getDuration() || 0;
    MusicApi.lyrics(track.artist, track.title, duration).then((res) => {
      const syncedRaw = String((res && res.synced) || '').trim();
      const syncedLines = parseSyncedLyrics(syncedRaw);
      let text = String((res && res.lyrics) || '').trim();
      if (!text && syncedLines.length) text = syncedLines.map((l) => l.text).join('\n');
      const instrumental = Boolean(res && res.instrumental) && !text && !syncedLines.length;
      if (!text && !syncedLines.length && !instrumental) {
        fsState.lyrics[key] = { loading: false, error: 'Пустой ответ сервера с текстом' };
      } else {
        fsState.lyrics[key] = {
          loading: false,
          text,
          syncedLines,
          instrumental,
          source: String((res && res.source) || ''),
          synced: syncedLines.length > 0
        };
      }
      if (fsState.sheet === 'lyrics' && state.currentTrack && state.currentTrack.id === key) {
        renderSheet();
        updateLyricsSync(player ? player.getCurrentTime() : 0, true);
      }
    }).catch((err) => {
      fsState.lyrics[key] = { loading: false, error: (err && err.message) || 'Текст не найден' };
      if (fsState.sheet === 'lyrics' && state.currentTrack && state.currentTrack.id === key) renderSheet();
    });
  }

  function lyricsSheetHtml() {
    const track = state.currentTrack;
    if (!track) return '<div class="fs-sheet-empty"><p>Сначала включите трек.</p></div>';
    const data = fsState.lyrics[track.id];
    if (!data || data.loading) {
      return '<div class="fs-sheet-empty is-loading fs-lyrics-empty"><span class="fs-spinner" aria-hidden="true"></span><p>Ищем текст для «' + esc(track.title) + '»…</p><p class="fs-lyrics-loading-note">Проверяем LRCLIB (с таймкодами) и резервные источники</p></div>';
    }
    if (data.error) {
      return '<div class="fs-sheet-empty fs-lyrics-empty"><p class="fs-sheet-error-title">Текст не найден</p>' +
        '<p>Мы искали по исполнителю, названию и длительности в LRCLIB и lyrics.ovh, но подходящей записи нет. Часто так бывает с инструментальной музыкой, ремиксами и нестандартными названиями.</p>' +
        '<button class="fs-btn fs-btn--soft" type="button" data-action="lyrics-retry"><svg class="icon"><use href="#i-refresh"></use></svg><span>Попробовать снова</span></button></div>';
    }
    if (data.instrumental) {
      return '<div class="fs-sheet-empty fs-lyrics-empty"><p class="fs-sheet-error-title">Инструментальная композиция</p>' +
        '<p>Для этого трека текст не предусмотрен — можно просто слушать музыку.</p></div>';
    }
    const synced = Array.isArray(data.syncedLines) && data.syncedLines.length > 0;
    const source = data.source ? '<span class="fs-lyrics-source">' + esc(data.source) + '</span>' : '';
    const head = '<div class="fs-lyrics-head">' +
      '<div class="fs-lyrics-heading"><strong>' + esc(track.title) + '</strong><span>' + esc(track.artist) + '</span></div>' +
      '<div class="fs-lyrics-badges">' +
        (synced ? '<span class="fs-lyrics-badge is-sync">Синхронизировано</span>' : '<span class="fs-lyrics-badge">Текст</span>') + source +
      '</div>' +
    '</div>';
    if (synced) {
      const rows = data.syncedLines.map((line, i) =>
        '<button class="fs-lyric-line" type="button" data-lyric-index="' + i + '" data-start="' + line.time.toFixed(2) + '" title="Перейти к ' + formatTime(line.time) + '">' + esc(line.text) + '</button>'
      ).join('');
      return head + '<div class="fs-lyrics-lines" data-lyrics-synced>' + rows + '</div>' +
        '<p class="fs-lyrics-hint">Строки подсвечиваются по ходу трека. Нажмите на строку, чтобы перейти к ней.</p>';
    }
    return head + '<pre class="fs-lyrics-text">' + esc(data.text) + '</pre>';
  }

  function updateLyricsSync(current, force) {
    if (fsState.sheet !== 'lyrics' || !el.fsSheetBody) return;
    const track = state.currentTrack;
    const data = track && fsState.lyrics[track.id];
    if (!data || !Array.isArray(data.syncedLines) || !data.syncedLines.length) return;
    const nodes = el.fsSheetBody.querySelectorAll('.fs-lyric-line');
    if (!nodes.length) return;
    const lines = data.syncedLines;
    const at = Math.max(0, Number(current) || 0) + 0.12;
    let active = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time <= at) active = i;
      else break;
    }
    const key = track.id + ':' + active + ':' + nodes.length;
    if (!force && fsState.lyricsSyncKey === key) return;
    fsState.lyricsSyncKey = key;
    nodes.forEach((node, i) => {
      const on = i === active;
      node.classList.toggle('is-active', on);
      node.classList.toggle('is-past', i < active);
      if (on) node.setAttribute('aria-current', 'true'); else node.removeAttribute('aria-current');
    });
    const target = nodes[active];
    if (target) {
      const body = el.fsSheetBody;
      const delta = target.getBoundingClientRect().top - body.getBoundingClientRect().top;
      const top = Math.max(0, body.scrollTop + delta - body.clientHeight * 0.34);
      try { body.scrollTo({ top, behavior: force ? 'auto' : 'smooth' }); }
      catch (err) { body.scrollTop = top; }
    }
  }

  function actionsSheetHtml() {
    const t = state.currentTrack;
    if (!t) return '<div class="fs-sheet-empty"><p>Трек ещё не выбран.</p></div>';
    const fav = isFavorite(t.id);
    const link = sourceLink(t);
    return '<div class="fs-actions-track">' +
        '<span class="fs-actions-cover" aria-hidden="true">' + (t.thumbnail ? '<img src="' + esc(safeUrl(t.thumbnail)) + '" alt="" onerror="this.remove()">' : '') + '</span>' +
        '<span class="fs-actions-meta"><strong>' + esc(t.title) + '</strong><small>' + esc(t.artist) + ' · ' + esc(sourceName(t.source)) + '</small></span>' +
      '</div>' +
      '<div class="fs-actions">' +
        '<button class="fs-action" type="button" data-action="share"><svg class="icon"><use href="#i-share"></use></svg><span>Поделиться треком</span></button>' +
        '<button class="fs-action" type="button" data-action="favorite"><svg class="icon"><use href="#' + (fav ? 'i-heart-filled' : 'i-heart') + '"></use></svg><span>' + (fav ? 'Убрать из избранного' : 'Добавить в избранное') + '</span></button>' +
        '<button class="fs-action" type="button" data-action="queue"><svg class="icon"><use href="#i-queue"></use></svg><span>Очередь воспроизведения</span></button>' +
        '<button class="fs-action" type="button" data-action="quality"><span class="fs-hq" aria-hidden="true">HQ</span><span>Качество и источник</span></button>' +
        (link ? '<a class="fs-action" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer"><svg class="icon"><use href="#i-music"></use></svg><span>Открыть страницу трека</span></a>' : '') +
        '<button class="fs-action" type="button" data-action="close-player"><svg class="icon"><use href="#i-chevron-down"></use></svg><span>Свернуть плеер</span></button>' +
      '</div>';
  }

  function sleepStatusText() {
    const sleep = fsState.sleep;
    if (sleep.mode === 'off') return 'Таймер выключен — музыка будет играть, пока вы её не остановите.';
    if (sleep.mode === 'track') {
      const t = state.currentTrack;
      return t ? 'Остановится, когда закончится трек «' + truncate(t.title, 38) + '».' : 'Остановится, когда закончится текущий трек.';
    }
    const left = Math.max(0, sleep.endsAt - Date.now());
    const total = Math.ceil(left / 1000);
    const mm = Math.floor(total / 60);
    const ss = total % 60;
    return 'Осталось ' + mm + ':' + String(ss).padStart(2, '0') + ' — затем воспроизведение встанет на паузу.';
  }

  function timerSheetHtml() {
    const current = fsState.sleep.mode;
    const options = SLEEP_OPTIONS.map((opt) =>
      '<button class="fs-sleep-option' + (opt.value === current ? ' is-active' : '') + '" type="button" role="radio" aria-checked="' + (opt.value === current ? 'true' : 'false') + '" data-sleep="' + opt.value + '">' +
        '<span class="fs-sleep-radio" aria-hidden="true"></span>' +
        '<span class="fs-sleep-text"><strong>' + esc(opt.label) + '</strong><small>' + esc(opt.hint) + '</small></span>' +
      '</button>'
    ).join('');
    return '<div class="fs-sleep-status" data-sleep-status>' + esc(sleepStatusText()) + '</div>' +
      '<div class="fs-sheet-options" role="radiogroup" aria-label="Таймер сна">' + options + '</div>' +
      '<p class="fs-sheet-note">Таймер работает, пока открыта эта вкладка. Когда время выйдет, воспроизведение просто встанет на паузу.</p>';
  }

  function renderSheet() {
    if (!el.fsSheet || !el.fsSheetBody) return;
    const kind = fsState.sheet || 'actions';
    const panel = el.fsSheet.querySelector('.fs-sheet-panel');
    if (panel) panel.dataset.kind = kind;
    if (el.fsSheetTitle) el.fsSheetTitle.textContent = sheetTitle(kind);
    switch (kind) {
      case 'queue': el.fsSheetBody.innerHTML = queueSheetHtml(); break;
      case 'quality': el.fsSheetBody.innerHTML = qualitySheetHtml(); break;
      case 'lyrics': el.fsSheetBody.innerHTML = lyricsSheetHtml(); break;
      case 'timer': el.fsSheetBody.innerHTML = timerSheetHtml(); break;
      default: el.fsSheetBody.innerHTML = actionsSheetHtml(); break;
    }
    el.fsSheetBody.scrollTop = 0;
    if (kind === 'lyrics') updateLyricsSync(player ? player.getCurrentTime() : 0, true);
  }

  function setSleepMode(value) {
    clearInterval(fsState.sleepTick);
    fsState.sleepTick = 0;
    if (value === 'off') {
      fsState.sleep = { mode: 'off', endsAt: 0 };
      showToast('Таймер сна выключен', { duration: 1700 });
    } else if (value === 'track') {
      fsState.sleep = { mode: 'track', endsAt: 0 };
      showToast('Таймер сна: остановка в конце трека', { duration: 2200 });
    } else {
      const mins = Number(value) || 30;
      fsState.sleep = { mode: String(value), endsAt: Date.now() + mins * 60000 };
      fsState.sleepTick = setInterval(() => {
        if (fsState.sleep.mode === 'off' || fsState.sleep.mode === 'track') return;
        if (Date.now() >= fsState.sleep.endsAt) finishSleepTimer();
        else updateSleepUI();
      }, 1000);
      showToast('Таймер сна: ' + (mins === 60 ? '1 час' : mins + ' мин'), { duration: 2000 });
    }
    updateSleepUI();
  }

  function finishSleepTimer() {
    clearInterval(fsState.sleepTick);
    fsState.sleepTick = 0;
    fsState.sleep = { mode: 'off', endsAt: 0 };
    if (player && player.isPlaying) player.pause();
    updateSleepUI();
    if (fsState.sheet === 'timer') renderSheet();
    showToast('Таймер сна: воспроизведение остановлено', { duration: 3000 });
  }

  function updateSleepUI() {
    if (!el.fsTimer) return;
    const sleep = fsState.sleep;
    const active = sleep.mode !== 'off';
    el.fsTimer.classList.toggle('is-active', active);
    let label = 'Таймер сна';
    if (sleep.mode === 'track') label = 'Таймер сна: до конца трека';
    else if (sleep.mode !== 'off') {
      const leftMin = Math.max(1, Math.ceil((sleep.endsAt - Date.now()) / 60000));
      label = 'Таймер сна: осталось ' + leftMin + ' мин';
    }
    el.fsTimer.title = label;
    el.fsTimer.setAttribute('aria-label', label);

    if (el.fsTimerBadge) {
      if (!active) {
        el.fsTimerBadge.hidden = true;
        el.fsTimerBadge.textContent = '';
      } else if (sleep.mode === 'track') {
        el.fsTimerBadge.hidden = false;
        el.fsTimerBadge.textContent = 'END';
      } else {
        const left = Math.max(0, sleep.endsAt - Date.now());
        el.fsTimerBadge.hidden = false;
        el.fsTimerBadge.textContent = left >= 60000
          ? Math.ceil(left / 60000) + 'м'
          : Math.max(1, Math.ceil(left / 1000)) + 'с';
      }
    }
    if (el.fsSheetBody && fsState.sheet === 'timer') {
      const status = el.fsSheetBody.querySelector('[data-sleep-status]');
      if (status) status.textContent = sleepStatusText();
      el.fsSheetBody.querySelectorAll('[data-sleep]').forEach((btn) => {
        const on = btn.dataset.sleep === sleep.mode;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
  }

  function copyTextFallback(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
      return true;
    } catch (err) {
      return false;
    }
  }

  function shareCurrentTrack() {
    const t = state.currentTrack;
    if (!t) {
      showToast('Сначала включите трек', { duration: 1600 });
      return;
    }
    const title = t.artist + ' — ' + t.title;
    const url = sourceLink(t) || window.location.href.split('#')[0];
    const payload = { title, text: title + ' · Spotify Remaster', url };
    if (navigator.share) {
      navigator.share(payload).then(() => {
        showToast('Спасибо, что делитесь музыкой!', { duration: 1800 });
      }).catch((err) => {
        if (err && err.name === 'AbortError') return; // пользователь закрыл системное окно
        copyShareLink(title, url);
      });
      return;
    }
    copyShareLink(title, url);
  }

  function copyShareLink(title, url) {
    const text = title + ' — ' + url;
    const done = () => showToast('Ссылка на трек скопирована', { duration: 2000 });
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => {
        if (copyTextFallback(text)) done();
        else showToast('Не удалось скопировать ссылку', { error: true, duration: 2200 });
      });
      return;
    }
    if (copyTextFallback(text)) done();
    else showToast('Не удалось скопировать ссылку', { error: true, duration: 2200 });
  }

  /* ---------- Жесты и фокус полноэкранного плеера ---------- */

  let fsDrag = null;

  function resetFsDragVisual() {
    if (el.fsShell) {
      el.fsShell.classList.remove('is-dragging');
      el.fsShell.style.setProperty('--fs-drag', '0px');
      el.fsShell.style.setProperty('--fs-drag-op', '1');
    }
    fsDrag = null;
  }

  function onFsDragMove(e) {
    if (!fsDrag || e.pointerId !== fsDrag.id) return;
    const dx = e.clientX - fsDrag.x;
    const dy = e.clientY - fsDrag.y;
    if (!fsDrag.active) {
      if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx) * 1.15) return;
      fsDrag.active = true;
      el.fsShell.classList.add('is-dragging');
    }
    fsDrag.dy = Math.max(0, dy);
    el.fsShell.style.setProperty('--fs-drag', fsDrag.dy.toFixed(1) + 'px');
    el.fsShell.style.setProperty('--fs-drag-op', String(Math.max(0.55, 1 - fsDrag.dy / 620)));
  }

  function onFsDragEnd(e) {
    if (!fsDrag || (e && e.pointerId != null && e.pointerId !== fsDrag.id)) return;
    const d = fsDrag;
    const shouldClose = d.active && (d.dy > 96 || (d.dy > 44 && (Date.now() - d.t) < 260));
    resetFsDragVisual();
    if (shouldClose) closeFs();
  }

  function trapFsFocus(e) {
    const container = fsState.sheet ? el.fsSheet.querySelector('.fs-sheet-panel') : el.fsShell;
    if (!container) return;
    const nodes = Array.prototype.slice.call(
      container.querySelectorAll('button, a[href], input, [tabindex]:not([tabindex="-1"])')
    ).filter((node) => !node.hidden && !node.disabled && node.offsetParent !== null);
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !container.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !container.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }

  /* ---------- Toast ---------- */

  function showToast(message, options) {
    const opts = options || {};
    clearTimeout(state.toastTimer);
    el.toast.textContent = message;
    el.toast.classList.toggle('is-error', Boolean(opts.error));
    el.toast.classList.add('is-visible');
    state.toastTimer = setTimeout(() => {
      el.toast.classList.remove('is-visible');
    }, opts.duration || 2600);
  }

  /* ---------- События ---------- */

  function bindEvents() {
    // Настройки волны
    el.panel.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-value]');
      if (!btn) return;
      const group = btn.closest('[data-config-group]');
      if (!group) return;
      setConfigValue(group.dataset.configGroup, btn.dataset.value);
    });
    el.resetBtn.addEventListener('click', resetConfig);
    el.openConfig.addEventListener('click', openDrawer);
    el.closeConfig.addEventListener('click', closeDrawer);
    el.drawerBackdrop.addEventListener('click', closeDrawer);
    el.orbConfigTag.addEventListener('click', onOrbConfigTagClick);

    // Волна
    el.orbStage.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      toggleWave();
    });
    el.orbPlay.addEventListener('click', toggleWave);
    el.waveStartBtn.addEventListener('click', toggleWave);
    el.waveRefreshBtn.addEventListener('click', refreshWave);

    // Поиск (сворачиваемая лупа в топбаре)
    el.searchInput.addEventListener('input', onSearchInput);
    el.searchInput.addEventListener('focus', () => {
      if (!isSearchPanelOpen()) openSearchPanel();
    });
    el.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(state.searchDebounce);
        const value = el.searchInput.value.trim();
        if (value) {
          runSearch(value).then(() => {
            if (state.list.mode === 'search') scrollToList();
          });
        } else {
          restoreWaveList();
        }
      } else if (e.key === 'Escape') {
        el.searchInput.blur();
      }
    });
    el.searchToggle.addEventListener('click', () => {
      if (isSearchPanelOpen()) collapseSearchPanel({ restore: true });
      else openSearchPanel();
    });
    el.searchBack.addEventListener('click', () => {
      collapseSearchPanel({ restore: true });
    });
    el.searchClear.addEventListener('click', () => {
      clearSearchInput();
      restoreWaveList();
      el.searchInput.focus();
    });
    el.searchKbd.addEventListener('click', focusSearch);
    el.brandHome.addEventListener('click', (e) => {
      e.preventDefault();
      if (el.mainScroll) {
        try { el.mainScroll.scrollTo({ top: 0, behavior: 'smooth' }); }
        catch (err) { el.mainScroll.scrollTop = 0; }
      }
    });

    // Избранное
    el.favoritesBtn.addEventListener('click', toggleFavoritesView);
    el.playerLike.addEventListener('click', () => {
      if (!state.currentTrack) {
        showToast('Сначала включите трек', { duration: 1600 });
        return;
      }
      toggleFavorite(state.currentTrack);
    });

    // Список треков
    el.trackList.addEventListener('click', (e) => {
      const likeBtn = e.target.closest('.row-like');
      if (likeBtn) {
        e.stopPropagation();
        const row = likeBtn.closest('.track-row');
        if (row) toggleFavorite(row.dataset.trackId);
        return;
      }
      const row = e.target.closest('.track-row');
      if (!row) return;
      const index = Number(row.dataset.index);
      if (!Number.isInteger(index)) return;
      if (playFromList(state.list.tracks, index)) openFs();
    });
    el.trackList.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const row = e.target.closest('.track-row');
      if (!row || e.target !== row) return;
      e.preventDefault();
      e.stopPropagation();
      const index = Number(row.dataset.index);
      if (Number.isInteger(index) && playFromList(state.list.tracks, index)) openFs();
    });

    // Подборки
    el.mixesGrid.addEventListener('click', (e) => {
      const retry = e.target.closest('[data-retry-mixes]');
      if (retry) {
        loadMixes();
        return;
      }
      const card = e.target.closest('.mix-card');
      if (card) playMix(card.dataset.mixId);
    });

    // Нижний плеер
    el.playBtn.addEventListener('click', handleMainPlay);
    el.prevBtn.addEventListener('click', () => { if (player.playlist.length) player.prev(); });
    el.nextBtn.addEventListener('click', () => { if (player.playlist.length) player.next(); });
    el.shuffleBtn.addEventListener('click', toggleShuffle);
    el.repeatBtn.addEventListener('click', cycleRepeat);
    el.muteBtn.addEventListener('click', toggleMute);
    el.volumeSlider.addEventListener('input', onVolumeInput);
    el.progressBar.addEventListener('input', onProgressInput);
    el.progressBar.addEventListener('change', onProgressChange);
    el.queueBtn.addEventListener('click', () => {
      if (state.list.mode === 'wave' && state.list.tracks !== (state.wave && state.wave.tracks)) {
        state.list = makeWaveList();
        renderList();
      }
      scrollToList();
    });

    // Открытие полноэкранного плеера из мини-плеера
    [el.playerMeta, el.playerCoverWrap, el.playerExpand].forEach((node) => {
      if (node) node.addEventListener('click', openFs);
    });

    // Обложка плеера: запасная картинка при ошибке загрузки
    el.playerCover.addEventListener('error', () => {
      if (el.playerCover.dataset.fallback === '1') return;
      el.playerCover.dataset.fallback = '1';
      el.playerCover.src = FALLBACK_COVER;
    });

    // Горячие клавиши
    document.addEventListener('keydown', onGlobalKeydown);

    bindFsEvents();
  }

  function bindFsEvents() {
    if (!el.fsPlayer) return;

    el.fsClose.addEventListener('click', closeFs);
    el.fsHandle.addEventListener('click', closeFs);
    el.fsPlay.addEventListener('click', handleMainPlay);
    el.fsPrev.addEventListener('click', () => { if (player && player.playlist.length) player.prev(); });
    el.fsNext.addEventListener('click', () => { if (player && player.playlist.length) player.next(); });
    el.fsRepeat.addEventListener('click', cycleRepeat);
    el.fsShuffle.addEventListener('click', toggleShuffle);
    el.fsLike.addEventListener('click', () => {
      if (!state.currentTrack) {
        showToast('Сначала включите трек', { duration: 1600 });
        return;
      }
      toggleFavorite(state.currentTrack);
    });
    el.fsShare.addEventListener('click', shareCurrentTrack);
    el.fsMenu.addEventListener('click', () => openSheet('actions'));
    el.fsMore.addEventListener('click', () => openSheet('actions'));
    el.fsQueue.addEventListener('click', () => openSheet('queue'));
    el.fsQuality.addEventListener('click', () => openSheet('quality'));
    el.fsLyrics.addEventListener('click', () => openSheet('lyrics'));
    el.fsTimer.addEventListener('click', () => openSheet('timer'));

    // Прогресс в полноэкранном плеере
    el.fsProgress.addEventListener('input', () => {
      const value = Math.max(0, Math.min(1000, Number(el.fsProgress.value) || 0));
      fsState.dragging = true;
      fsState.dragValue = value;
      el.fsProgress.style.setProperty('--fill', (value / 10).toFixed(1) + '%');
      if (el.fsCurrent) el.fsCurrent.textContent = formatTime((state.audioDuration || 0) * value / 1000);
    });
    el.fsProgress.addEventListener('change', () => {
      if (!fsState.dragging) return;
      const value = Math.max(0, Math.min(1000, Number(el.fsProgress.value) || 0));
      fsState.dragging = false;
      if (player && state.currentTrack) player.seekToProgress(value);
    });

    // Обложка в полноэкранном плеере
    el.fsCover.addEventListener('error', () => {
      if (el.fsCover.dataset.fallback === '1') return;
      el.fsCover.dataset.fallback = '1';
      el.fsCover.src = FALLBACK_COVER;
    });

    // Шторка
    el.fsSheetClose.addEventListener('click', () => closeSheet());
    el.fsSheetBackdrop.addEventListener('click', () => closeSheet());
    el.fsSheet.addEventListener('click', (e) => {
      const sleepBtn = e.target.closest('[data-sleep]');
      if (sleepBtn) {
        setSleepMode(sleepBtn.dataset.sleep);
        return;
      }
      const queueBtn = e.target.closest('[data-queue-index]');
      if (queueBtn) {
        const idx = Number(queueBtn.dataset.queueIndex);
        if (Number.isInteger(idx) && player && idx >= 0 && idx < player.playlist.length) {
          closeSheet(true);
          if (idx === player.currentIndex) {
            if (!player.isPlaying) player.togglePlay();
          } else {
            player.playAtIndex(idx);
          }
        }
        return;
      }
      const lyricBtn = e.target.closest('[data-start]');
      if (lyricBtn && fsState.sheet === 'lyrics') {
        const time = Number(lyricBtn.dataset.start);
        if (isFinite(time) && time >= 0 && player && player.audio) {
          try { player.audio.currentTime = time; } catch (err) { /* noop */ }
          updateLyricsSync(time, false);
        }
        return;
      }
      const actionBtn = e.target.closest('[data-action]');
      if (!actionBtn) return;
      const action = actionBtn.dataset.action;
      if (action === 'share') {
        closeSheet();
        shareCurrentTrack();
      } else if (action === 'favorite') {
        if (state.currentTrack) {
          toggleFavorite(state.currentTrack);
          renderSheet();
        }
      } else if (action === 'queue') {
        openSheet('queue');
      } else if (action === 'quality') {
        openSheet('quality');
      } else if (action === 'lyrics-retry') {
        const t = state.currentTrack;
        if (t) {
          delete fsState.lyrics[t.id];
          loadLyricsForCurrent(true);
          renderSheet();
        }
      } else if (action === 'close-player') {
        closeSheet(true);
        closeFs();
      }
    });

    // Свайп вниз по полноэкранному плееру (тач и стилус)
    el.fsShell.addEventListener('pointerdown', (e) => {
      if (!fsState.open || fsState.sheet) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('input, button, a')) return;
      fsDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), dy: 0, active: false };
    });
    window.addEventListener('pointermove', onFsDragMove, { passive: true });
    window.addEventListener('pointerup', onFsDragEnd);
    window.addEventListener('pointercancel', onFsDragEnd);
  }

  function onGlobalKeydown(e) {
    const target = e.target;
    const tag = target && target.tagName ? target.tagName.toLowerCase() : '';
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target && target.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;

    // Ctrl/Cmd + K — фокус в поиск (работает всегда)
    if (mod && !e.altKey && (e.key === 'k' || e.key === 'K' || e.code === 'KeyK')) {
      e.preventDefault();
      focusSearch();
      return;
    }

    // Полноэкранный плеер перехватывает клавиатуру, пока открыт
    if (fsState.open) {
      if (e.key === 'Tab') {
        trapFsFocus(e);
        return;
      }
      if (fsState.sheet) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeSheet();
        }
        return;
      }
      if (typing) return;
      if (e.altKey || mod) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        closeFs();
        return;
      }
      const onFsControl = Boolean(target && target.closest && target.closest('button, a, [role="button"]'));
      if (e.code === 'Space' || e.key === ' ') {
        if (e.repeat || onFsControl) return;
        e.preventDefault();
        handleMainPlay();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) {
          if (player.playlist.length) player.next();
        } else {
          seekBy(5);
        }
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) {
          if (player.playlist.length) player.prev();
        } else {
          seekBy(-5);
        }
        return;
      }
      if (e.key === 'm' || e.key === 'M' || e.key === 'ь' || e.key === 'Ь') {
        if (!e.repeat) toggleMute();
      }
      return;
    }

    if (typing) {
      if (e.key === 'Escape' && target === el.searchInput) target.blur();
      return;
    }
    if (e.altKey || mod) return;

    if (e.key === 'Escape') {
      if (el.app.classList.contains('drawer-open')) {
        closeDrawer();
      } else if (isSearchPanelOpen()) {
        collapseSearchPanel({ restore: true });
      } else if (state.list.mode === 'search' || state.list.mode === 'favorites') {
        clearSearchInput();
        restoreWaveList();
      }
      return;
    }

    const onControl = Boolean(target && target.closest && target.closest('button, a, [role="button"], .track-row'));

    if (e.code === 'Space' || e.key === ' ') {
      if (e.repeat || onControl) return;
      e.preventDefault();
      handleMainPlay();
      return;
    }
    if (e.key === 'ArrowRight') {
      if (e.shiftKey) {
        e.preventDefault();
        if (player.playlist.length) player.next();
      } else if (state.currentTrack && !onControl) {
        e.preventDefault();
        seekBy(5);
      }
      return;
    }
    if (e.key === 'ArrowLeft') {
      if (e.shiftKey) {
        e.preventDefault();
        if (player.playlist.length) player.prev();
      } else if (state.currentTrack && !onControl) {
        e.preventDefault();
        seekBy(-5);
      }
      return;
    }
    if (e.key === 'm' || e.key === 'M' || e.key === 'ь' || e.key === 'Ь') {
      if (e.repeat) return;
      toggleMute();
      return;
    }
    if (e.key === '/') {
      e.preventDefault();
      focusSearch();
    }
  }

  /* ---------- Инициализация ---------- */

  function cacheElements() {
    const ids = [
      'app', 'drawer-backdrop', 'config-panel', 'close-config', 'open-config', 'reset-config',
      'topbar', 'brand-home', 'main-scroll',
      'search-box', 'search-input', 'search-clear', 'search-kbd', 'search-toggle', 'search-back',
      'favorites-btn', 'fav-count',
      'wave-section', 'water-canvas', 'wave-source-label', 'wave-meta', 'orb-stage', 'orb', 'orb-play',
      'wave-heading', 'orb-config-tag', 'orb-config-text', 'orb-lang-tag', 'wave-next',
      'wave-start-btn', 'wave-start-label', 'wave-refresh-btn',
      'mixes-grid', 'list-section', 'list-eyebrow', 'list-heading', 'list-count',
      'track-list', 'list-empty', 'empty-title', 'empty-text',
      'player-bar', 'player-cover-wrap', 'player-cover', 'player-meta', 'player-title', 'player-artist',
      'player-explicit', 'player-like', 'player-expand',
      'shuffle-btn', 'prev-btn', 'play-btn', 'next-btn', 'repeat-btn',
      'current-time', 'progress-bar', 'duration', 'player-source', 'mute-btn', 'volume-slider', 'queue-btn',
      'toast', 'audio-player',
      'fs-player', 'fs-shell', 'fs-tint-a', 'fs-tint-b', 'fs-art-a', 'fs-art-b', 'fs-close', 'fs-album', 'fs-menu',
      'fs-art-wrap', 'fs-art-glow', 'fs-art', 'fs-cover', 'fs-mini-cover', 'fs-explicit', 'fs-title', 'fs-artist', 'fs-share', 'fs-more',
      'fs-progress', 'fs-current', 'fs-duration', 'fs-repeat', 'fs-prev', 'fs-play', 'fs-next', 'fs-like',
      'fs-queue', 'fs-quality', 'fs-lyrics', 'fs-timer', 'fs-timer-badge', 'fs-shuffle', 'fs-handle',
      'fs-sheet', 'fs-sheet-backdrop', 'fs-sheet-title', 'fs-sheet-close', 'fs-sheet-body'
    ];
    const missing = [];
    ids.forEach((id) => {
      const node = $(id);
      if (!node) missing.push(id);
      el[toCamel(id)] = node;
    });
    // Особые ссылки
    el.panel = el.configPanel;
    el.resetBtn = el.resetConfig;
    el.closeConfigBtn = el.closeConfig;
    el.openConfigBtn = el.openConfig;
    el.searchInputEl = el.searchInput;
    el.emptyState = el.listEmpty;
    return missing;
  }

  function toCamel(id) {
    return id.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
  }

  function init() {
    const missing = cacheElements();
    if (missing.length) {
      console.warn('[app] Не найдены элементы разметки:', missing);
    }

    initPlayer();

    // Подписи горячих клавиш под платформу
    try {
      if (/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '')) {
        el.searchKbd.textContent = '⌘ K';
      }
    } catch (err) { /* noop */ }

    // Живая «вода» на главном экране
    if (window.WaterFX && el.waterCanvas && el.waveSection) {
      try { water = window.WaterFX.init(el.waterCanvas, el.waveSection); }
      catch (err) { water = null; }
    }

    renderConfigUI();
    updatePlayerTrackUI();
    updateVolumeUI();
    updateModeButtons();
    updatePlayButtons();
    updateWaveUI();
    updateFavoriteUI();
    updateProgressUI(0, 0);
    syncFsTrack(null);
    updateSleepUI();

    state.list = makeWaveList();
    bindEvents();

    loadMixes();
    loadWave({ activate: true, autoplay: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
