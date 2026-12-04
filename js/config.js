const cleanPath = location.pathname.replace(/index\.html?$/i, '');
const isHttp = location.protocol === 'http:' || location.protocol === 'https:';

export const CONFIG = {
  // Opcional: pega aquí tu Client ID para no tener que escribirlo en Ajustes.
  spotifyClientId: '',
  scopes: 'user-read-playback-state user-read-currently-playing user-modify-playback-state',
  redirectUri: isHttp ? location.origin + cleanPath : 'http://127.0.0.1:8080/',
};
