import { CONFIG } from './config.js';
import { base64url, sha256, randomString, safeJson } from './util.js';

const K = {
  tokens: 'luces.spotify.tokens',
  verifier: 'luces.spotify.verifier',
  state: 'luces.spotify.state',
  client: 'luces.spotify.clientId',
};

export class SpotifyError extends Error {
  constructor(message, status = 0, body = '') {
    super(message);
    this.name = 'SpotifyError';
    this.status = status;
    this.body = body;
  }
}

export class Spotify {
  constructor() {
    this.tokens = safeJson(localStorage.getItem(K.tokens));
    this.clientId = localStorage.getItem(K.client) || CONFIG.spotifyClientId || '';
    this._refreshPromise = null;
  }

  get connected() {
    return !!(this.tokens && this.tokens.refresh_token);
  }

  get redirectUri() {
    return CONFIG.redirectUri;
  }

  setClientId(id) {
    this.clientId = String(id || '').trim();
    if (this.clientId) localStorage.setItem(K.client, this.clientId);
    else localStorage.removeItem(K.client);
  }

  async login() {
    if (!this.clientId) throw new Error('Falta el Client ID de Spotify.');
    if (!window.crypto?.subtle) throw new Error('Tu navegador no soporta Web Crypto. Abre la app en localhost o HTTPS.');

    const verifier = randomString(64);
    const challenge = base64url(await sha256(verifier));
    const state = randomString(16);
    localStorage.setItem(K.verifier, verifier);
    localStorage.setItem(K.state, state);

    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: this.redirectUri,
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state,
      scope: CONFIG.scopes,
      show_dialog: 'false',
    });
    location.assign('https://accounts.spotify.com/authorize?' + params.toString());
  }

  async handleRedirect() {
    const params = new URLSearchParams(location.search);
    const code = params.get('code');
    const error = params.get('error');

    if (error) {
      this._cleanUrl();
      throw new Error(error === 'access_denied' ? 'Cancelaste el acceso a Spotify.' : 'Spotify devolvió: ' + error);
    }
    if (!code) return false;

    const savedState = localStorage.getItem(K.state);
    const state = params.get('state');
    if (savedState && state && savedState !== state) {
      this._cleanUrl();
      throw new Error('Estado OAuth inválido. Inténtalo de nuevo.');
    }

    const verifier = localStorage.getItem(K.verifier);
    if (!verifier) {
      this._cleanUrl();
      throw new Error('No encontré el verificador PKCE. Inténtalo de nuevo.');
    }

    try {
      const body = new URLSearchParams({
        client_id: this.clientId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.redirectUri,
        code_verifier: verifier,
      });
      const res = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error_description || data.error || 'No se pudo conectar con Spotify.');
      this._saveTokens(data);
      return true;
    } finally {
      localStorage.removeItem(K.verifier);
      localStorage.removeItem(K.state);
      this._cleanUrl();
    }
  }

  _cleanUrl() {
    const url = new URL(location.href);
    ['code', 'state', 'error', 'error_description'].forEach((p) => url.searchParams.delete(p));
    history.replaceState({}, '', url.pathname + url.search + url.hash);
  }

  _saveTokens(data) {
    const prev = this.tokens || {};
    this.tokens = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || prev.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      scope: data.scope || prev.scope || '',
    };
    localStorage.setItem(K.tokens, JSON.stringify(this.tokens));
  }

  logout() {
    this.tokens = null;
    localStorage.removeItem(K.tokens);
  }

  async ensureToken() {
    if (!this.tokens?.refresh_token) throw new SpotifyError('No conectado a Spotify', 401);
    if (Date.now() < this.tokens.expires_at - 60000) return this.tokens.access_token;

    if (!this._refreshPromise) {
      this._refreshPromise = (async () => {
        try {
          const body = new URLSearchParams({
            client_id: this.clientId,
            grant_type: 'refresh_token',
            refresh_token: this.tokens.refresh_token,
          });
          const res = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            this.logout();
            throw new SpotifyError('La sesión de Spotify expiró. Vuelve a conectar.', 401, data);
          }
          this._saveTokens(data);
          return this.tokens.access_token;
        } finally {
          this._refreshPromise = null;
        }
      })();
    }
    return this._refreshPromise;
  }

  async api(path, options = {}) {
    const token = await this.ensureToken();
    const request = (accessToken) => fetch('https://api.spotify.com/v1' + path, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: 'Bearer ' + accessToken },
    });

    let res = await request(token);

    if (res.status === 401) {
      this.tokens.expires_at = 0;
      const fresh = await this.ensureToken();
      res = await request(fresh);
    }

    if (res.status === 204) return null;

    if (!res.ok) {
      let body = '';
      try { body = await res.text(); } catch { /* ignore */ }
      if (res.status === 429) {
        const retry = Number(res.headers.get('Retry-After') || 5);
        throw new SpotifyError('Spotify limitó las peticiones. Espera un momento.', 429, String(retry));
      }
      throw new SpotifyError('Spotify respondió ' + res.status, res.status, body);
    }

    if (res.status === 202) return null;
    const text = await res.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  currentlyPlaying() {
    return this.api('/me/player/currently-playing?additional_types=track,episode');
  }

  player() {
    return this.api('/me/player');
  }

  control(action) {
    const map = {
      play: { method: 'PUT', path: '/me/player/play' },
      pause: { method: 'PUT', path: '/me/player/pause' },
      next: { method: 'POST', path: '/me/player/next' },
      previous: { method: 'POST', path: '/me/player/previous' },
    };
    const a = map[action];
    return a ? this.api(a.path, { method: a.method }) : Promise.resolve();
  }

  seek(ms) {
    return this.api('/me/player/seek?position_ms=' + Math.max(0, Math.round(ms)), { method: 'PUT' });
  }
}
