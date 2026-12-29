'use strict';

/* ============================================================
   ZvukAPI — клиент Звука (обход CORS через локальный прокси)
   • На localhost все запросы идут через /api/zvuk/* (server/index.js),
     что устраняет блокировку браузером по CORS.
   • Робастное извлечение треков: Zvuk возвращает массив в разных местах
     (result.tracks / result.tracks.all / music_info.tracks / items).
   ============================================================ */

class ZvukAPI {
    constructor() {
        const isLocal = typeof location !== 'undefined' &&
            location && /^https?:$/.test(location.protocol) &&
            /localhost|127\.0\.0\.1|\[::1\]/.test(location.host || '');
        // На localhost — через локальный прокси (same-origin, без CORS),
        // иначе — напрямую к API Звука.
        this.baseUrl = isLocal ? '/api/zvuk/api/v1' : 'https://zvuk.com/api/v1';
        try { this.token = localStorage.getItem('zvuk_token') || null; }
        catch (e) { this.token = null; }
    }

    async loadToken() {
        if (this.token) return this.token;
        try {
            this.token = await this._post('/tiny/login/anonymous', {});
            if (this.token) {
                try { localStorage.setItem('zvuk_token', this.token); } catch (e) { /* noop */ }
            }
        } catch (e) {
            console.error('[Zvuk] Не удалось получить токен:', e);
        }
        return this.token;
    }

    async _post(path, payload) {
        const res = await fetch(this.baseUrl + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload || {})
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        return data && data.result && data.result.token;
    }

    async search(query) {
        await this.loadToken();
        try {
            const res = await fetch(
                `${this.baseUrl}/search?query=${encodeURIComponent(query)}&page=0&page_size=20`,
                { headers: { 'X-Auth-Token': this.token || '' } }
            );
            const text = await res.text();
            const data = safeJson(text);
            return { tracks: extractTracks(data) };
        } catch (e) {
            console.error('[Zvuk] Ошибка поиска:', e);
            return { tracks: [] };
        }
    }

    async getStreamUrl(trackId) {
        if (!trackId) return null;
        await this.loadToken();
        try {
            const res = await fetch(`${this.baseUrl}/track/stream?id=${encodeURIComponent(trackId)}`, {
                headers: { 'X-Auth-Token': this.token || '' }
            });
            const data = await res.json();
            const s = data && data.result;
            if (!s) return null;
            if (typeof s === 'string') return s;
            return s.stream || s.stream_mp3 || s.mp3 || s.audio || null;
        } catch (e) {
            console.error('[Zvuk] Ошибка получения потока:', e);
            return null;
        }
    }
}

/* ---------- Помощники ---------- */

function safeJson(text) {
    try { return JSON.parse(text); }
    catch (e) {
        console.error('[Zvuk] Невалидный JSON, начало ответа:', String(text).slice(0, 200));
        return {};
    }
}

function extractTracks(node) {
    if (!node) return [];
    if (Array.isArray(node)) return node;

    // Прямые ключи на верхнем уровне
    if (Array.isArray(node.tracks)) return node.tracks;
    if (Array.isArray(node.items)) return node.items;

    // result.tracks / result.tracks.all / result.music_info.tracks
    const r = node.result || {};
    if (Array.isArray(r.tracks)) return r.tracks;
    if (r.tracks && Array.isArray(r.tracks.all)) return r.tracks.all;
    if (r.music_info && Array.isArray(r.music_info.tracks)) return r.music_info.tracks;

    // node.result.wave / node.result.album и прочие — не треки, возвращаем пусто
    return [];
}

if (typeof module !== 'undefined') module.exports = ZvukAPI;