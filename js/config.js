const cleanPath = location.pathname.replace(/index\.html?$/i, '');
const isHttp = location.protocol === 'http:' || location.protocol === 'https:';

export const CONFIG = {
  // Client ID de la app de Spotify (público por diseño, no es un secreto).
  spotifyClientId: '2943feb1701b4cba9b9c5652e3dab355',
  scopes: 'user-read-playback-state user-read-currently-playing user-modify-playback-state',
  redirectUri: isHttp ? location.origin + cleanPath : 'http://127.0.0.1:8080/',
};
