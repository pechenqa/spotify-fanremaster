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

  /* ---------- Плеер (AudioController) ---------- */

  function initPlayer() {
    player = new AudioController({
      audio: 'audio-player',
      onTrackChange: handleTrackChange,
      onTimeUpdate: handleTimeUpdate,
      onPlayStateChange: handlePlayStateChange,
      onLoading: handleLoading,
      onError: handlePlaybackError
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
    updateProgressUI(0, 0);
    updatePlayButtons();
    renderRowStates();
    updateWaveUI();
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
    if (!track) return;
    if (!track.streamUrl) {
      showToast('У этого трека нет доступного потока', { error: true });
      return;
    }
    // Клик по уже играющему треку — пауза/продолжить, а не перезапуск.
    if (state.playerPlaylist === tracks && player.currentIndex === index) {
      const current = player.getCurrentTrack();
      if (current && current.id === track.id) {
        player.togglePlay();
        return;
      }
    }
    state.consecutiveErrors = 0;
    state.lastErrorKey = null;
    state.playerContext = state.list.mode;
    state.playerPlaylist = tracks;
    player.setPlaylist(tracks, index, true, true);
    updateFavoriteUI();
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
    const image = safeUrl(mix.image);
    return '<button class="mix-card" type="button" data-mix-id="' + esc(mix.id) + '" style="--mix-accent:' + esc(accent) + '" aria-label="Слушать подборку: ' + esc(mix.title) + '">' +
      '<span class="mix-media">' + (image ? '<img src="' + esc(image) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '') + '</span>' +
      '<span class="mix-shade"></span>' +
      '<span class="mix-top"><span class="mix-kicker">Подборка</span><span class="mix-play" aria-hidden="true"><svg class="icon"><use href="#i-play"></use></svg></span></span>' +
      '<span class="mix-bottom"><span class="mix-title">' + esc(mix.title) + '</span><span class="mix-sub">' + esc(mix.subtitle || '') + '</span></span>' +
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

  function focusSearch() {
    el.searchInput.focus();
    el.searchInput.select();
  }

  function clearSearchInput() {
    el.searchInput.value = '';
    el.searchClear.hidden = true;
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
    el.waveNext.innerHTML = 'Далее будут: ' + upcoming.map((t) =>
      '<strong>' + esc(truncate(t.artist, 24)) + '</strong> — ' + esc(truncate(t.title, 34))
    ).join(', ');
    el.waveNext.title = 'Далее будут: ' + upcoming.map((t) => t.artist + ' — ' + t.title).join('; ');
  }

  function updateWaveUI() {
    const c = state.config;
    el.orbConfigText.textContent = LABELS.activity[c.activity] + ' · ' + LABELS.character[c.character];
    el.orbConfigTag.title = 'Настроить волну: ' + LABELS.activity[c.activity] + ', ' + LABELS.character[c.character] + ', ' + LABELS.mood[c.mood] + ', ' + LABELS.language[c.language];
    el.orbLangTag.textContent = LABELS.language[c.language] + ' · ' + LABELS.mood[c.mood];
    el.orbLangTag.title = 'Язык: ' + LABELS.language[c.language] + '. Настроение: ' + LABELS.mood[c.mood];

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
      el.playerSource.textContent = '—';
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

  function isNarrow() {
    try { return window.matchMedia('(max-width: 1120px)').matches; } catch (err) { return window.innerWidth <= 1120; }
  }

  function openDrawer() {
    el.app.classList.add('drawer-open');
    el.drawerBackdrop.setAttribute('aria-hidden', 'false');
    el.openConfig.setAttribute('aria-expanded', 'true');
  }

  function closeDrawer() {
    el.app.classList.remove('drawer-open');
    el.drawerBackdrop.setAttribute('aria-hidden', 'true');
    el.openConfig.setAttribute('aria-expanded', 'false');
  }

  function flashPanel() {
    el.panel.classList.remove('is-flashing');
    void el.panel.offsetWidth;
    el.panel.classList.add('is-flashing');
    setTimeout(() => el.panel.classList.remove('is-flashing'), 800);
  }

  function onOrbConfigTagClick() {
    if (isNarrow()) openDrawer();
    else flashPanel();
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

    // Поиск
    el.searchInput.addEventListener('input', onSearchInput);
    el.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(state.searchDebounce);
        const value = el.searchInput.value.trim();
        if (value) runSearch(value);
        else restoreWaveList();
      } else if (e.key === 'Escape') {
        el.searchInput.blur();
      }
    });
    el.searchClear.addEventListener('click', () => {
      clearSearchInput();
      restoreWaveList();
      el.searchInput.focus();
    });
    el.searchKbd.addEventListener('click', focusSearch);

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
      if (Number.isInteger(index)) playFromList(state.list.tracks, index);
    });
    el.trackList.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const row = e.target.closest('.track-row');
      if (!row || e.target !== row) return;
      e.preventDefault();
      e.stopPropagation();
      const index = Number(row.dataset.index);
      if (Number.isInteger(index)) playFromList(state.list.tracks, index);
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

    // Обложка плеера: запасная картинка при ошибке загрузки
    el.playerCover.addEventListener('error', () => {
      if (el.playerCover.dataset.fallback === '1') return;
      el.playerCover.dataset.fallback = '1';
      el.playerCover.src = FALLBACK_COVER;
    });

    // Горячие клавиши
    document.addEventListener('keydown', onGlobalKeydown);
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

    if (typing) {
      if (e.key === 'Escape' && target === el.searchInput) target.blur();
      return;
    }
    if (e.altKey || mod) return;

    if (e.key === 'Escape') {
      if (el.app.classList.contains('drawer-open')) {
        closeDrawer();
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
      'search-input', 'search-clear', 'search-kbd', 'favorites-btn', 'fav-count',
      'wave-section', 'wave-source-label', 'wave-meta', 'orb-stage', 'orb', 'orb-eq', 'orb-play',
      'wave-heading', 'orb-config-tag', 'orb-config-text', 'orb-lang-tag', 'wave-next',
      'wave-start-btn', 'wave-start-label', 'wave-refresh-btn',
      'mixes-grid', 'list-section', 'list-eyebrow', 'list-heading', 'list-count',
      'track-list', 'list-empty', 'empty-title', 'empty-text',
      'player-bar', 'player-cover', 'player-title', 'player-artist', 'player-explicit', 'player-like',
      'shuffle-btn', 'prev-btn', 'play-btn', 'next-btn', 'repeat-btn',
      'current-time', 'progress-bar', 'duration', 'player-source', 'mute-btn', 'volume-slider', 'queue-btn',
      'toast', 'audio-player'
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

    renderConfigUI();
    updatePlayerTrackUI();
    updateVolumeUI();
    updateModeButtons();
    updatePlayButtons();
    updateWaveUI();
    updateFavoriteUI();
    updateProgressUI(0, 0);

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
