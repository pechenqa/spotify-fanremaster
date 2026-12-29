/* ============================================================
   Spotify Remaster — AudioController
   • Единый движок воспроизведения на нативном HTML5 <audio>
   • play / pause / seek / volume / next / prev / progress
   • HLS-потоки (SoundCloud) через hls.js (window.Hls), если он
     подключён; на Safari с нативной поддержкой HLS — напрямую
   • Поддержка navigator.mediaSession (обложка, название, кнопки
     на заблокированном экране смартфона / ПК / hardware keys)
   • Никаких зависимостей от YouTube IFrame API
   ============================================================ */
'use strict';

class AudioController {
  /**
   * @param {Object} options
   * @param {HTMLAudioElement|string} [options.audio]          — <audio>-элемент, его id или undefined (тогда ищем #audio-player)
   * @param {Array<Object>}          [options.playlist]        — стартовый плейлист [{title, artist, thumbnail, duration, streamUrl, ...}]
   * @param {number}                 [options.startIndex=-1]   — начальный индекс в плейлисте
   * @param {Function}               [options.resolveStream]   — async (track) => string|null (напр. ZvukApi.getStreamUrl)
   * @param {Function}               [options.onTrackChange]   — (track, index) => void
   * @param {Function}               [options.onTimeUpdate]    — (currentTime, duration) => void
   * @param {Function}               [options.onPlayStateChange] — (isPlaying) => void
   * @param {Function}               [options.onEnded]         — (track, index) => void  (override авто-next)
   * @param {Function}               [options.shouldEndNow]    — () => boolean (не зацикливать repeat-one, например таймер «до конца трека»)
   * @param {Function}               [options.onError]         — (err, track, index) => void  (override обработки ошибок)
   * @param {Function}               [options.onLoading]       — (isLoading) => void
   */
  constructor(options = {}) {
    this.options = options;

    // ---------- Резолвер потока (ZvukApi.getStreamUrl и т.п.) ----------
    this.resolveStream = options.resolveStream || null;

    // ---------- Плейлист ----------
    this.playlist = Array.isArray(options.playlist) ? options.playlist : [];
    this.currentIndex = (typeof options.startIndex === 'number' && options.startIndex >= 0)
      ? options.startIndex
      : -1;
    this.isRadioMode = false; // в радио-режиме prev с начала списка идёт в конец

    // ---------- Режимы ----------
    this.repeat = options.repeat === true;      // повтор плейлиста по кольцу
    this.repeatOne = options.repeatOne === true; // повтор текущего трека
    this.shuffle = options.shuffle === true;

    // ---------- Состояние ----------
    this.isPlaying = false;
    this.isLoading = false;
    this._objectUrl = null;
    this.hls = null;          // активный экземпляр Hls (hls.js)
    this._loadToken = 0;      // защита от устаревших асинхронных переключений

    // ---------- Колбэки UI ----------
    this._cb = {
      trackChange:  options.onTrackChange     || null,
      timeUpdate:   options.onTimeUpdate      || null,
      playChange:   options.onPlayStateChange || null,
      ended:        options.onEnded           || null,
      shouldEndNow: options.shouldEndNow      || null,
      error:        options.onError           || null,
      loading:      options.onLoading         || null
    };

    // ---------- Нативный <audio> ----------
    if (options.audio instanceof HTMLAudioElement) {
      this.audio = options.audio;
    } else if (typeof options.audio === 'string') {
      this.audio = document.getElementById(options.audio);
    } else {
      this.audio = document.getElementById('audio-player');
    }

    if (!this.audio) {
      throw new Error('AudioController: элемент <audio> не найден');
    }
    this.audio.preload = 'auto';

    this._bindAudioEvents();
    this._bindMediaSession();
  }

  /* ==========================================================
     КОНФИГУРАЦИЯ / ПУБЛИЧНЫЙ API
     ========================================================== */

  /**
   * Задать новый плейлист и при желании сразу начать играть.
   * @param {Array<Object>} tracks
   * @param {number}  [startIndex=0]
   * @param {boolean} [autoplay=true]
   * @param {boolean} [isRadio=false] — закольцованное «парение», prev выходит в конец
   */
  setPlaylist(tracks, startIndex = 0, autoplay = true, isRadio = false) {
    if (!Array.isArray(tracks)) throw new Error('playlist должен быть массивом');
    this.playlist = tracks;
    this.isRadioMode = !!isRadio;
    if (tracks.length && startIndex >= 0 && startIndex < tracks.length) {
      this.currentIndex = startIndex;
      if (autoplay) this.playTrack(this.currentIndex);
    } else {
      this.currentIndex = -1;
      this._safeStop();
    }
  }

  /** Воспроизвести трек плейлиста по индексу. */
  playAtIndex(index) {
    if (index >= 0 && index < this.playlist.length) {
      this.currentIndex = index;
      this.playTrack(index);
    }
  }

  /** Воспроизвести трек: по индексу (число) или по объекту с метаданными. */
  playTrack(trackOrIndex) {
    let track;
    if (typeof trackOrIndex === 'number') {
      this.currentIndex = trackOrIndex;
      track = this.playlist[this.currentIndex];
    } else {
      track = trackOrIndex;
      if (typeof track.index === 'number') this.currentIndex = track.index;
    }
    if (!track) return this._safeStop();

    const token = ++this._loadToken;
    this._setLoading(true);
    this._emit('trackChange', track, this.currentIndex);

    // Применить готовый источник и запустить воспроизведение.
    const apply = (src) => {
      if (token !== this._loadToken) return;
      if (!src) {
        this._setLoading(false);
        return this._fail(`Не удалось получить поток для «${track.title || 'трека'}»`);
      }
      this._startSource(src, track);
    };

    // Прямой URL в самом треке — играем сразу.
    const direct = track.streamUrl || track.src || track.audioUrl || track.previewUrl;
    if (direct) { apply(direct); return; }

    // Нет прямого URL — пробуем асинхронный резолвер (ZvukApi.getStreamUrl).
    if (this.resolveStream) {
      Promise.resolve(this.resolveStream(track))
        .then(apply)
        .catch((e) => { if (token === this._loadToken) this._fail(e); });
      return;
    }

    this._setLoading(false);
    return this._fail(`Нет источника воспроизведения для «${track.title || 'трека'}»`);
  }

  play() {
    if (!this.audio.src) return;
    const p = this.audio.play();
    if (p && p.catch) p.catch(() => { /* обработается событием error */ });
  }

  pause() { this.audio.pause(); }

  togglePlay() {
    if (!this.audio.src && !this.hls && this.playlist.length && this.currentIndex >= 0) {
      this.playTrack(this.currentIndex);
      return;
    }
    if (this.audio.paused) this.play();
    else this.pause();
  }

  /** Seek на конкретную секунду. */
  seekTo(seconds) {
    const d = this.getDuration();
    if (isFinite(seconds)) {
      this.audio.currentTime = Math.max(0, Math.min(seconds, d || seconds));
    }
  }

  /**
   * Seek по прогрессу. УМОЛЧАНИЕ — шкала 0..1000 (как в UI проекта).
   * @param {number} progress          значение в выбранной шкале
   * @param {boolean} [normalizedTo1000=true] — true: шкала 0..1000; false: доля 0..1
   */
  seekToProgress(progress, normalizedTo1000 = true) {
    const max = normalizedTo1000 ? 1000 : 1;
    const clamped = Math.max(0, Math.min(progress, max));
    const ratio = max === 0 ? 0 : clamped / max;
    this.seekTo(ratio * this.getDuration());
  }

  /** Громкость в процентах 0..100. */
  setVolume(vol) { this.audio.volume = Math.max(0, Math.min(Number(vol) / 100, 1)); }
  getVolume() { return Math.round(this.audio.volume * 100); }

  getCurrentTime() { return (isFinite(this.audio.currentTime) ? this.audio.currentTime : 0); }
  getDuration() {
    return (isFinite(this.audio.duration) ? this.audio.duration : 0) ||
      (this.getCurrentTrack() && this.getCurrentTrack().duration) || 0;
  }
  getCurrentTrack() { return this.playlist[this.currentIndex] || null; }

  next() {
    const len = this.playlist.length;
    if (!len) return;
    if (this.shuffle && len > 1) {
      let n = Math.floor(Math.random() * len);
      if (n === this.currentIndex) n = (n + 1) % len;
      this.currentIndex = n;
    } else if (this.currentIndex < len - 1) {
      this.currentIndex++;
    } else if (this.isRadioMode || this.repeat) {
      this.currentIndex = 0;
    } else {
      this._safeStop();
      this._emit('timeUpdate', 0, this.getDuration());
      this._cb.playChange && this._cb.playChange(false);
      this._reflectPlaybackState();
      return;
    }
    this.playTrack(this.currentIndex);
  }

  prev() {
    const len = this.playlist.length;
    if (!len || this.currentIndex < 0) return;
    // если трек идёт дольше 3 секунд — перезапускаем текущий
    if (this.getCurrentTime() > 3) { this.seekTo(0); return; }
    if (this.currentIndex > 0) this.currentIndex--;
    else if (this.isRadioMode || this.repeat) this.currentIndex = len - 1;
    else return; // у начала списка (не радио) — ничего не делаем
    this.playTrack(this.currentIndex);
  }

  setRepeat(flag) { this.repeat = !!flag; }
  setRepeatOne(flag) { this.repeatOne = !!flag; }
  setShuffle(flag) { this.shuffle = !!flag; }
  setRadioMode(flag) { this.isRadioMode = !!flag; }

  stop() { this._safeStop(); }

  /** Статичный хелпер форматирования времени. */
  static formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) seconds = 0;
    seconds = Math.floor(seconds);
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  /* ==========================================================
     ИСТОЧНИК: обычный файл или HLS (hls.js / нативный Safari)
     ========================================================== */

  _startSource(src, track) {
    this._destroyHls();
    if (this._objectUrl) { URL.revokeObjectURL(this._objectUrl); this._objectUrl = null; }
    this._updateMediaSession(track);

    const wantsHls = Boolean(track && track.hls) || /\.m3u8(\?|#|$)/i.test(String(src));
    const HlsCtor = (typeof window !== 'undefined' && window.Hls) ? window.Hls : null;

    if (wantsHls && HlsCtor && typeof HlsCtor.isSupported === 'function' && HlsCtor.isSupported()) {
      const token = this._loadToken;
      const hls = new HlsCtor({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 30,
        backBufferLength: 30,
        manifestLoadingTimeOut: 15000,
        levelLoadingTimeOut: 15000,
        fragLoadingTimeOut: 45000,
        fragLoadingMaxRetry: 4,
        fragLoadingRetryDelay: 500
      });
      this.hls = hls;
      let recoveredMedia = 0;
      let recoveredNetwork = 0;

      const startPlayback = () => {
        if (token !== this._loadToken || this.hls !== hls) return;
        const p = this.audio.play();
        if (p && p.catch) p.catch((e) => { if (token === this._loadToken) this._fail(e); });
      };

      hls.on(HlsCtor.Events.MEDIA_ATTACHED, () => {
        if (token !== this._loadToken || this.hls !== hls) return;
        hls.loadSource(src);
      });
      hls.on(HlsCtor.Events.MANIFEST_PARSED, startPlayback);
      hls.on(HlsCtor.Events.ERROR, (evt, data) => {
        if (token !== this._loadToken || this.hls !== hls) return;
        if (!data || !data.fatal) return;
        if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR && recoveredNetwork < 2) {
          recoveredNetwork++;
          try { hls.startLoad(); return; } catch (e) { /* обрабатываем как фатальную */ }
        }
        if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR && recoveredMedia < 2) {
          recoveredMedia++;
          try { hls.recoverMediaError(); return; } catch (e) { /* обрабатываем как фатальную */ }
        }
        const err = new Error('hls error: ' + (data.details || data.type || 'fatal'));
        this._destroyHls();
        this._setLoading(false);
        this._fail(err);
      });
      hls.attachMedia(this.audio);
      return;
    }

    if (wantsHls && this.audio.canPlayType && this.audio.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari / iOS: нативный HLS без hls.js
      this.audio.src = src;
      this.audio.load();
      const p = this.audio.play();
      if (p && p.catch) p.catch((e) => this._fail(e));
      return;
    }

    this.audio.src = src;
    this.audio.load();
    const p = this.audio.play();
    if (p && p.catch) p.catch((e) => this._fail(e));
  }

  _destroyHls() {
    if (!this.hls) return;
    const hls = this.hls;
    this.hls = null;
    try { hls.destroy(); } catch (e) { /* noop */ }
  }

  /* ==========================================================
     mediaSession — заблокированный экран / системные клавиши
     ========================================================== */
  _bindMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action, handler) => {
      try { ms.setActionHandler(action, handler); } catch (e) { /* не поддерживается — игнорируем */ }
    };

    set('play', () => this.play());
    set('pause', () => this.pause());
    set('previoustrack', () => this.prev());
    set('nexttrack', () => this.next());
    set('seekto', (details) => {
      if (details && details.seekTime != null) this.seekTo(details.seekTime);
    });

    try { ms.setPlaybackState('none'); } catch (e) { /* noop */ }
  }

  _updateMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Без названия',
        artist: track.artist || 'Spotify Remaster',
        album: track.album || 'Моя Волна',
        artwork: (track.thumbnail ? [
          { src: track.thumbnail, sizes: '512x512', type: 'image/jpeg' },
          { src: track.thumbnail, sizes: '256x256', type: 'image/jpeg' },
          { src: track.thumbnail, sizes: '96x96',   type: 'image/jpeg' }
        ] : [])
      });
    } catch (e) { /* noop */ }
    this._reflectPlaybackState();
  }

  _reflectPlaybackState() {
    if (!('mediaSession' in navigator)) return;
    try {
      const playing = !this.audio.paused && !!this.audio.src;
      navigator.mediaSession.setPlaybackState(playing ? 'playing' : 'paused');
    } catch (e) { /* noop */ }
  }

  /* ==========================================================
     ВНУТРЕННЕЕ: события <audio>
     ========================================================== */
  _bindAudioEvents() {
    const a = this.audio;

    a.addEventListener('play', () => {
      this.isPlaying = true;
      this._reflectPlaybackState();
      this._emit('playChange', true);
    });
    a.addEventListener('pause', () => {
      this.isPlaying = false;
      this._reflectPlaybackState();
      this._emit('playChange', false);
    });

    a.addEventListener('loadedmetadata', () => {
      this._setLoading(false);
      this._emit('timeUpdate', this.getCurrentTime(), this.getDuration());
    });

    a.addEventListener('timeupdate', () => {
      if (this.isSeeking) return;
      this._emit('timeUpdate', this.getCurrentTime(), this.getDuration());
    });

    a.addEventListener('canplay', () => this._setLoading(false));
    a.addEventListener('waiting', () => this._setLoading(true));
    a.addEventListener('playing', () => this._setLoading(false));

    a.addEventListener('ended', () => {
      this._setLoading(false);
      const endNow = this._cb.shouldEndNow ? Boolean(this._cb.shouldEndNow()) : false;
      if (this.repeatOne && !endNow) { this.seekTo(0); this.play(); return; }
      const current = this.getCurrentTrack();
      if (this._cb.ended) {
        this._cb.ended(current, this.currentIndex);   // полный override пользователем
      } else {
        this.next();
      }
      this._reflectPlaybackState();
    });

    a.addEventListener('error', () => {
      this._setLoading(false);
      const current = this.getCurrentTrack();
      const err = new Error(`audio error: ${a.error ? a.error.code : 'unknown'}`);
      this._fail(err);
      if (this._cb.error) this._cb.error(err, current, this.currentIndex);
    });
  }

  _fail(err) {
    console.warn('[AudioController]', err);
    if (this._cb.error) this._cb.error(err, this.getCurrentTrack(), this.currentIndex);
  }

  _emit(name, ...args) {
    if (this._cb[name]) {
      try { this._cb[name](...args); } catch (e) { console.error('[AudioController] callback error:', e); }
    }
  }

  _setLoading(flag) {
    if (this.isLoading === flag) return;
    this.isLoading = flag;
    this._emit('loading', flag);
  }

  _safeStop() {
    this._loadToken++;
    this._destroyHls();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this._objectUrl) { URL.revokeObjectURL(this._objectUrl); this._objectUrl = null; }
    this.isPlaying = false;
    this._reflectPlaybackState();
  }
}

/* Совместимость с CommonJS (для тестов / сборки). */
if (typeof module !== 'undefined') module.exports = AudioController;