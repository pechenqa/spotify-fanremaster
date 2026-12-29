/* ============================================================
   Spotify Remaster — клиент музыкального API
   Все запросы идут на собственный сервер (/api/music/*),
   который сам общается с SoundCloud, Internet Archive и ccMixter
   и отдаёт только полные треки (без 30-секундных превью).
   ============================================================ */
(function (global) {
  'use strict';

  async function request(path, params, options) {
    const opts = options || {};
    const timeout = opts.timeout || 20000;
    const qs = new URLSearchParams();
    Object.keys(params || {}).forEach((key) => {
      const value = params[key];
      if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
    });
    const query = qs.toString();
    const url = path + (query ? '?' + query : '');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
    } catch (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('Сервер не ответил вовремя');
      throw new Error('Нет связи с сервером');
    }
    clearTimeout(timer);

    let data = null;
    try { data = await res.json(); } catch (err) { /* not json */ }

    if (!res.ok || (data && data.error)) {
      const message = (data && (data.error || data.detail)) || ('Ошибка сервера (' + res.status + ')');
      const error = new Error(message);
      error.status = res.status;
      throw error;
    }
    return data;
  }

  const MusicApi = {
    /** Поиск треков: { tracks, provider, providers, fullTrack } */
    search(query, limit) {
      return request('/api/music/search', { q: query, limit: limit || 30 });
    },

    /** Персональная волна: { tracks, provider, providers, fullTrack, config } */
    wave(cfg) {
      const c = cfg || {};
      return request('/api/music/wave', {
        activity: c.activity,
        character: c.character,
        mood: c.mood,
        language: c.language,
        seeds: c.seeds,
        variant: c.variant
      }, { timeout: 35000 });
    },

    /** Список готовых подборок: { mixes, fullTrack } */
    mixes() {
      return request('/api/music/mixes');
    },

    /** Треки подборки: { mix, tracks, provider, providers, fullTrack } */
    mix(id, variant) {
      return request('/api/music/mix/' + encodeURIComponent(id), { variant: variant || 0 }, { timeout: 35000 });
    },

    /** Текст песни: { lyrics, synced, artist, title, source, instrumental } */
    lyrics(artist, title, duration) {
      return request('/api/music/lyrics', { artist, title, duration }, { timeout: 20000 });
    },

    /** Доступность источников */
    health() {
      return request('/api/music/health', {}, { timeout: 20000 });
    }
  };

  global.MusicApi = MusicApi;
})(window);
