import { Spotify } from './spotify.js';
import { AudioEngine, DemoEngine, SpotifyRhythm } from './audio.js';
import { Visualizer } from './visualizer.js';
import { LedStrip } from './bluetooth.js';
import { PRESETS, paletteRgb, extractPalette, paletteFromSeed } from './palette.js';
import { clamp, formatTime, safeJson } from './util.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const spotify = new Spotify();
const audio = new AudioEngine();
const demo = new DemoEngine();
const rhythm = new SpotifyRhythm();
const viz = new Visualizer($('#stage'));
const ble = new LedStrip();

const SETTINGS_KEY = 'luces.settings.v1';
const PUBLISHED_KEY = 'luces.publishedAt';
const paletteCache = new Map();
// Copia empaquetada dentro del APK (se usa cuando no hay internet).
const OFFLINE_COPY = location.hostname === 'appassets.androidplatform.net';
const OFFLINE_SPOTIFY_MSG = 'Sin conexión: Spotify necesita internet. Conéctate y vuelve a abrir la app.';

const state = {
  source: 'demo',
  effect: 'ondas',
  intensity: 1,
  speed: 1,
  brightness: 1,
  paletteMode: 'auto',
  palette: PRESETS[0].colors,
  paletteRgb: paletteRgb(PRESETS[0].colors),
  paletteId: null,
  manualBpm: 0,
  bleProtocol: 'auto',
  level: 0,
  bass: 0,
  mid: 0,
  treble: 0,
  beat: 0,
  bpm: 0,
  spectrum: new Float32Array(64),
  spotify: { track: null, progressMs: 0, durationMs: 0, playing: false, syncedAt: 0, bpm: 0 },
};

let pollTimer = null;
let polling = false;
let pollDelay = 2500;
let lastBleSend = 0;
let lastBleColor = [0, 0, 0];
let lastUi = 0;
let timerEnd = 0;
let saveTimer = null;
let installPrompt = null;
let taps = [];

/* ---------------- Ajustes ---------------- */

function loadSettings() {
  const s = safeJson(localStorage.getItem(SETTINGS_KEY)) || {};
  if (s.effect) state.effect = s.effect;
  if (Number.isFinite(s.intensity)) state.intensity = clamp(s.intensity, 0, 2);
  if (Number.isFinite(s.speed)) state.speed = clamp(s.speed, 0.2, 3);
  if (Number.isFinite(s.brightness)) state.brightness = clamp(s.brightness, 0, 1);
  if (s.paletteMode === 'manual' && s.paletteId) {
    const preset = PRESETS.find((p) => p.id === s.paletteId);
    if (preset) {
      state.paletteMode = 'manual';
      state.paletteId = preset.id;
      state.palette = preset.colors;
      state.paletteRgb = paletteRgb(preset.colors);
    }
  }
  if (Number.isFinite(s.manualBpm)) state.manualBpm = s.manualBpm;
  if (['elk', 'triones', 'ledlamp'].includes(s.bleProtocol)) state.bleProtocol = s.bleProtocol;
  ble.setProtocol(state.bleProtocol);
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({
    effect: state.effect,
    intensity: state.intensity,
    speed: state.speed,
    brightness: state.brightness,
    paletteMode: state.paletteMode,
    paletteId: state.paletteId,
    manualBpm: state.manualBpm || 0,
    bleProtocol: state.bleProtocol,
  }));
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 250);
}

/* ---------------- Actualización ---------------- */

function formatPublished(stamp) {
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString('es-MX', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return d.toLocaleString();
  }
}

async function fetchPublishedStamp() {
  try {
    const res = await fetch(`index.html?check=${Date.now()}`, { method: 'HEAD', cache: 'no-store' });
    return res.ok ? (res.headers.get('last-modified') || '') : '';
  } catch {
    return '';
  }
}

function markUpdateAvailable(on) {
  $('#updateDot')?.classList.toggle('hidden', !on);
  $('#updateBtn')?.classList.toggle('has-update', on);
}

async function checkForUpdate({ initial = false, notify = false } = {}) {
  const stamp = await fetchPublishedStamp();
  if (!stamp) return false;
  const info = $('#versionInfo');
  if (info) info.textContent = 'Publicada: ' + formatPublished(stamp);
  const seen = localStorage.getItem(PUBLISHED_KEY);
  if (initial || !seen) {
    localStorage.setItem(PUBLISHED_KEY, stamp);
    markUpdateAvailable(false);
    return false;
  }
  const available = new Date(stamp).getTime() > new Date(seen).getTime();
  markUpdateAvailable(available);
  if (available && notify) toast('Hay una versión nueva. Pulsa ↻ para actualizar.', 'info', 6000);
  return available;
}

async function updateApp() {
  $('#updateBtn')?.classList.add('spinning');
  $('#updateNowBtn')?.setAttribute('disabled', '');
  toast('Actualizando a la última versión…', 'info', 2500);
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {
    // Seguimos con la recarga aunque falle la limpieza.
  }
  localStorage.removeItem(PUBLISHED_KEY);
  const url = new URL(location.href);
  url.searchParams.set('v', Date.now().toString(36));
  location.replace(url.toString());
}

/* ---------------- Paletas ---------------- */

function setPalette(colors, id = null) {
  state.palette = colors;
  state.paletteRgb = paletteRgb(colors);
  if (id) state.paletteId = id;
  document.documentElement.style.setProperty('--accent', colors[0]);
  document.documentElement.style.setProperty('--accent2', colors[1] || colors[0]);
  updatePaletteUI();
}

function updatePaletteUI() {
  $$('#palettes .palette-dot').forEach((dot) => {
    const on = dot.dataset.id === 'auto'
      ? state.paletteMode === 'auto'
      : state.paletteMode === 'manual' && dot.dataset.id === state.paletteId;
    dot.classList.toggle('active', on);
  });
}

function applyAutoPalette() {
  const track = state.spotify.track;
  if (!track?.id) {
    setPalette(paletteFromSeed('luces'));
    return;
  }
  const cached = paletteCache.get(track.id);
  if (cached) {
    setPalette(cached);
    return;
  }
  const fallback = paletteFromSeed(track.id);
  paletteCache.set(track.id, fallback);
  setPalette(fallback);

  if (!track.art) return;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const colors = extractPalette(img);
    if (colors) {
      paletteCache.set(track.id, colors);
      if (state.paletteMode === 'auto' && state.spotify.track?.id === track.id) setPalette(colors);
    }
  };
  img.onerror = () => {};
  img.src = track.art;
}

function buildPalettes() {
  const wrap = $('#palettes');
  wrap.innerHTML = '';

  const auto = document.createElement('button');
  auto.type = 'button';
  auto.className = 'palette-dot auto';
  auto.dataset.id = 'auto';
  auto.title = 'Color de la portada de Spotify';
  auto.setAttribute('aria-label', 'Paleta automática de la portada');
  auto.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l1.9 5.8L20 10l-6.1 2.2L12 18l-1.9-5.8L4 10l6.1-2.2z"/></svg>';
  wrap.append(auto);

  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'palette-dot';
    b.dataset.id = p.id;
    b.title = p.name;
    b.setAttribute('aria-label', 'Paleta ' + p.name);
    b.style.background = `conic-gradient(${p.colors.join(',')}, ${p.colors[0]})`;
    wrap.append(b);
  }

  wrap.addEventListener('click', (e) => {
    const dot = e.target.closest('.palette-dot');
    if (!dot) return;
    if (dot.dataset.id === 'auto') {
      state.paletteMode = 'auto';
      applyAutoPalette();
      saveSettings();
      return;
    }
    const preset = PRESETS.find((p) => p.id === dot.dataset.id);
    if (!preset) return;
    state.paletteMode = 'manual';
    setPalette(preset.colors, preset.id);
    saveSettings();
  });
}

/* ---------------- Toasts ---------------- */

function toast(message, type = 'info', ms = 4200) {
  const wrap = $('#toasts');
  const node = document.createElement('div');
  node.className = 'toast ' + type;
  node.textContent = message;
  node.style.transition = 'opacity .25s, transform .25s';
  wrap.append(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transform = 'translateY(-6px)';
    setTimeout(() => node.remove(), 260);
  }, ms);
}

function friendlyError(err) {
  if (!err) return 'Algo salió mal.';
  switch (err.name) {
    case 'NotAllowedError': return 'Permiso denegado. Revisa los permisos del navegador.';
    case 'NotFoundError': return 'No encontré un micrófono disponible.';
    case 'AbortError': return 'Cancelaste la selección.';
    case 'NotSupportedError': return 'Esa fuente de audio no es compatible con este navegador.';
    case 'SecurityError': return 'Necesitas HTTPS o localhost para usar esta función.';
    default: return err.message || String(err);
  }
}

function bleFriendlyError(err) {
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return 'En iPhone/iPad no existe Bluetooth web. Abre la app en un Android con Chrome.';
  }
  const msg = String(err?.message || '');
  switch (err?.name) {
    case 'NotFoundError':
      if (/cancel/i.test(msg)) return 'No elegiste ninguna tira. Pulsa de nuevo «Conectar» y selecciónala en la lista.';
      return 'No apareció ninguna tira. Activa Bluetooth (y Ubicación en Android), enciéndela, ciérrale la app del fabricante e inténtalo otra vez.';
    case 'SecurityError':
      return 'Bluetooth necesita HTTPS. Abre https://urielmktl.github.io/ o localhost.';
    case 'NotAllowedError':
      return 'Permiso de Bluetooth denegado. Revisa los permisos de Chrome para «Dispositivos cercanos».';
    case 'NetworkError':
      return 'La tira rechazó la conexión. Acércala, apágala y enciéndela, y cierra la app del fabricante (solo admite una conexión).';
    case 'InvalidStateError':
      return 'El Bluetooth está apagado o no está disponible en este dispositivo.';
    default:
      return msg || 'No se pudo conectar la tira LED.';
  }
}

/* ---------------- Fuente de ritmo ---------------- */

function updateSourceLabel() {
  const label = $('#sourceLabel');
  if (state.source === 'demo') label.textContent = 'Modo demo';
  else if (state.source === 'spotify') label.textContent = spotify.connected ? 'Spotify' : 'Spotify sin conectar';
  else if (state.source === 'mic') label.textContent = 'Micrófono en vivo';
  else label.textContent = 'Audio del sistema';
}

const isIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent);
const isInAppBrowser = () => /FBAN|FBAV|Instagram|Line\/|Twitter|WhatsApp|; wv\)/i.test(navigator.userAgent);

function bleFamilyName() {
  if (ble.family === 'triones') return 'Triones';
  if (ble.family === 'ledlamp') return 'LED LAMP';
  return 'ELK-BLEDOM';
}

function bleDiagText() {
  if (ble.native) return 'App instalada: Bluetooth nativo listo. No necesitas Chrome ni internet para la tira.';
  if (isIOS()) return 'iPhone/iPad no permite Bluetooth web. Necesitas un Android con Chrome.';
  if (!window.isSecureContext) return 'Necesitas abrir la app por HTTPS (https://urielmktl.github.io/) o en localhost.';
  if (isInAppBrowser()) return 'Estás en el navegador de WhatsApp/Instagram u otra app. Abre el enlace en Chrome.';
  if (!ble.supported) return 'Este navegador no tiene Bluetooth web. Usa Chrome en Android.';
  return 'Listo: este navegador puede buscar tiras Bluetooth LE.';
}

function updateBleDiag() {
  const el = $('#bleDiag');
  if (el) el.textContent = bleDiagText();
}

function setBleProtocol(value) {
  state.bleProtocol = value;
  ble.setProtocol(value);
  $('#bleProtocol').value = value;
  $('#bleProtocol2').value = value;
  saveSettings();
  if (ble.connected) {
    ble.family = ble.familyFor(ble.name, ble.charUuid);
    toast('Protocolo aplicado. Si no cambia el color, prueba el otro.', 'success', 4000);
    updateBleUI();
  }
}

function updateBleUI() {
  $('#bleChip').classList.toggle('on', ble.connected);
  $('#bleChipText').textContent = ble.connected ? (ble.name || 'Tira LED') : 'Tira LED';
  $('#bleConnectBtn').textContent = ble.connected ? 'Desconectar tira' : 'Conectar tira';
  const ios = isIOS();
  $('#bleStatus').textContent = ble.connected
    ? `Conectada: ${ble.name} · protocolo ${bleFamilyName()}. Los colores se envían en vivo.`
    : ble.native
      ? 'Bluetooth nativo de la app: busca y conecta tu tira sin Chrome. Si conecta pero no cambia de color, prueba otro protocolo.'
      : ios
        ? 'En iPhone/iPad no existe Bluetooth web. Abre la app en un Android con Chrome.'
        : !ble.supported
          ? 'Este navegador no tiene Web Bluetooth. Usa Chrome en Android o Edge/Chrome en la computadora.'
          : 'Compatible con tiras Bluetooth LE FFF0/FFF3. Si conecta pero no cambia de color, cambia el protocolo en el selector.';
  const scan = $('#bleScanBtn');
  if (scan) {
    scan.disabled = ble.connected;
    scan.textContent = ble.connected ? 'Conectada' : 'Buscar tiras cercanas';
  }
  $('#bleForgetBtn')?.classList.toggle('hidden', !ble.connected);
  const hint = $('#bleHint');
  if (hint) {
    hint.textContent = ble.connected
      ? `Conectada a ${ble.name || 'la tira'} (${bleFamilyName()}). Si los colores no cambian, prueba el otro protocolo.`
      : 'La tira debe ser Bluetooth LE. Las tiras Wi‑Fi (Tuya / Smart Life) no aparecen en esta lista.';
  }
  $('#bleBrowserNote')?.classList.toggle('hidden', ble.native);
}

function openBleDialog() {
  updateBleUI();
  updateBleDiag();
  openDialog('#bleDialog');
}

function updateTransport() {
  const has = spotify.connected && !!state.spotify.track;
  $('#prevBtn').disabled = !has;
  $('#nextBtn').disabled = !has;
  $('#playBtn').disabled = !has;
  $('#playBtn .ico-play').classList.toggle('hidden', state.spotify.playing);
  $('#playBtn .ico-pause').classList.toggle('hidden', !state.spotify.playing);
  $('#coverWrap').classList.toggle('playing', has && state.spotify.playing);
}

function updateSourceUI() {
  $$('#sourceTabs button').forEach((b) => {
    const on = b.dataset.source === state.source;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('#spotifyChip').classList.toggle('on', spotify.connected);
  $('#spotifyChipText').textContent = spotify.connected ? 'Spotify' : 'Conectar Spotify';
  updateBleUI();
  updateSourceLabel();
  updateTransport();
}

async function setSource(source) {
  if (source === state.source) return;

  if (source === 'spotify' && OFFLINE_COPY) {
    toast(OFFLINE_SPOTIFY_MSG, 'error', 6000);
    return;
  }

  if (source === 'spotify' && !spotify.connected) {
    openDialog('#spotifyDialog');
    return;
  }

  if (source === 'mic' || source === 'system') {
    try {
      await audio.start(source);
    } catch (err) {
      toast(friendlyError(err), 'error', 6500);
      if (!audio.running) state.source = 'demo';
      updateSourceUI();
      return;
    }
    state.source = source;
    toast(source === 'mic' ? 'Micrófono activo: las luces siguen el sonido.' : 'Audio del sistema activo: las luces siguen lo que suena.', 'success');
  } else {
    audio.stop();
    state.source = source;
  }

  updateSourceUI();
}

function setEffect(effect) {
  state.effect = effect;
  $$('#effectTabs button').forEach((b) => {
    const on = b.dataset.effect === effect;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  saveSettings();
}

/* ---------------- Spotify ---------------- */

function syncClientInputs() {
  const id = spotify.clientId || '';
  $('#clientIdInput').value = id;
  $('#clientIdInput2').value = id;
  $('#redirectUri').textContent = spotify.redirectUri;
  $('#redirectUri2').textContent = spotify.redirectUri;
}

function onTrackChanged(track) {
  if (state.paletteMode === 'auto') applyAutoPalette();
  updatePlayerUI();
  if (state.source === 'spotify') toast(`♪ ${track.name}`, 'info', 2200);
}

function updatePlayerUI() {
  const track = state.spotify.track;
  const img = $('#cover');

  if (track) {
    $('#trackTitle').textContent = track.name;
    $('#trackArtist').textContent = track.artists || '';
    $('#timeEnd').textContent = formatTime(track.duration);
    if (track.art && img.dataset.src !== track.art) {
      img.dataset.src = track.art;
      img.classList.remove('loaded');
      img.onload = () => img.classList.add('loaded');
      img.onerror = () => img.classList.remove('loaded');
      img.src = track.art;
    }
    if (!track.art) {
      img.removeAttribute('src');
      img.dataset.src = '';
      img.classList.remove('loaded');
    }
  } else {
    $('#trackTitle').textContent = 'Luces · música reactiva';
    $('#trackArtist').textContent = spotify.connected
      ? 'Sin reproducción en Spotify'
      : 'Conecta Spotify o activa el audio para empezar';
    $('#timeEnd').textContent = '--:--';
    img.removeAttribute('src');
    img.dataset.src = '';
    img.classList.remove('loaded');
  }
  updateTransport();
}

function currentSpotifyProgress() {
  const sp = state.spotify;
  if (!sp.track) return 0;
  let p = sp.progressMs || 0;
  if (sp.playing) p += performance.now() - sp.syncedAt;
  return clamp(p, 0, sp.durationMs || 0);
}

function updateProgressUI() {
  const sp = state.spotify;
  const p = currentSpotifyProgress();
  const pct = sp.durationMs ? clamp(p / sp.durationMs, 0, 1) * 100 : 0;
  $('#timelineFill').style.width = pct + '%';
  $('#timelineKnob').style.left = pct + '%';
  $('#timeNow').textContent = formatTime(p);
  $('#timeline').setAttribute('aria-valuenow', String(Math.round(pct)));
}

function activeBpm() {
  if (state.source === 'demo') return demo.bpm;
  if (state.source === 'spotify') return state.manualBpm || 120;
  return audio.bpm || state.manualBpm || 0;
}

function updateBpmUI() {
  const bpm = activeBpm();
  state.bpm = bpm;
  const estimated = state.source === 'spotify' && !state.manualBpm;
  $('#bpmValue').textContent = bpm ? (estimated ? '≈' : '') + String(Math.round(bpm)) : '--';
  $('#bpmBadge').title = estimated ? 'BPM estimado · pulsa para marcar el pulso real' : 'BPM actual · pulsa para ajustar';
}

async function pollSpotify() {
  if (!spotify.connected) return;
  try {
    const data = await spotify.currentlyPlaying();
    pollDelay = 2500;

    if (!data || !data.item) {
      state.spotify.track = null;
      state.spotify.playing = false;
      state.spotify.progressMs = 0;
      state.spotify.durationMs = 0;
      updatePlayerUI();
      return;
    }

    const item = data.item;
    const isEpisode = item.type === 'episode';
    const track = {
      id: item.id,
      name: item.name || 'Sin título',
      artists: isEpisode ? (item.show?.name || 'Podcast') : (item.artists || []).map((a) => a.name).join(', '),
      art: item.album?.images?.[0]?.url || item.images?.[0]?.url || '',
      duration: item.duration_ms || 0,
      isEpisode,
      url: item.external_urls?.spotify || '',
    };

    const changed = track.id !== state.spotify.track?.id;
    state.spotify.track = track;
    state.spotify.progressMs = data.progress_ms || 0;
    state.spotify.playing = !!data.is_playing;
    state.spotify.syncedAt = performance.now();
    state.spotify.durationMs = track.duration;

    if (changed) onTrackChanged(track);
    updatePlayerUI();
  } catch (err) {
    if (err.status === 401) {
      spotify.logout();
      stopPolling();
      audio.stop();
      if (state.source === 'spotify') state.source = 'demo';
      updateSourceUI();
      updatePlayerUI();
      toast('La sesión de Spotify expiró. Vuelve a conectar.', 'error', 6000);
    } else if (err.status === 429) {
      const retry = Math.max(5, Number(err.body) || 5);
      pollDelay = Math.min(30000, retry * 1000);
    } else {
      console.warn('Spotify:', err);
    }
  } finally {
    if (spotify.connected && polling) schedulePoll();
  }
}

function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(pollSpotify, pollDelay);
}

function startPolling() {
  if (polling) return;
  polling = true;
  pollSpotify();
}

function stopPolling() {
  polling = false;
  clearTimeout(pollTimer);
  pollTimer = null;
}

async function togglePlay() {
  if (!spotify.connected || !state.spotify.track) return;
  try {
    await spotify.control(state.spotify.playing ? 'pause' : 'play');
    state.spotify.playing = !state.spotify.playing;
    state.spotify.syncedAt = performance.now();
    updateTransport();
    setTimeout(pollSpotify, 650);
  } catch (err) {
    toast(err.status === 403 ? 'Spotify rechazó el control. Necesitas Premium y una cuenta activa.' : friendlyError(err), 'error');
  }
}

async function skip(direction) {
  if (!spotify.connected || !state.spotify.track) return;
  try {
    await spotify.control(direction);
    setTimeout(pollSpotify, 700);
  } catch (err) {
    toast(err.status === 403 ? 'Spotify rechazó el control. Necesitas Premium y una cuenta activa.' : friendlyError(err), 'error');
  }
}

async function seekTo(fraction) {
  if (!spotify.connected || !state.spotify.track?.duration) return;
  const ms = clamp(fraction, 0, 1) * state.spotify.durationMs;
  try {
    await spotify.seek(ms);
    state.spotify.progressMs = ms;
    state.spotify.syncedAt = performance.now();
    updateProgressUI();
    setTimeout(pollSpotify, 800);
  } catch (err) {
    toast(err.status === 403 ? 'Spotify rechazó el cambio de posición.' : friendlyError(err), 'error');
  }
}

/* ---------------- Tira LED ---------------- */

async function toggleBle() {
  if (ble.connected) {
    ble.disconnect();
    updateBleUI();
    updateSourceUI();
    toast('Tira LED desconectada.');
    return;
  }
  const scan = $('#bleScanBtn');
  if (scan) {
    scan.disabled = true;
    scan.textContent = 'Buscando…';
  }
  try {
    ble.setProtocol(state.bleProtocol);
    const name = await ble.connect();
    updateBleUI();
    updateSourceUI();
    toast('Conectado a ' + name + '.', 'success');
    const c = viz.mainColor || state.paletteRgb[0];
    const s = state.brightness;
    ble.setColor(Math.round(c[0] * s), Math.round(c[1] * s), Math.round(c[2] * s));
    $('#bleDialog')?.close();
  } catch (err) {
    const msg = bleFriendlyError(err);
    const hint = $('#bleHint');
    if (hint) hint.textContent = msg;
    toast(msg, 'error', 9000);
  } finally {
    const btn = $('#bleScanBtn');
    if (btn && !ble.connected) {
      btn.disabled = false;
      btn.textContent = 'Buscar tiras cercanas';
    }
  }
}

/* ---------------- Diálogos / UI ---------------- */

function openDialog(selector) {
  const dlg = $(selector);
  if (dlg && !dlg.open) dlg.showModal();
}

function bindUI() {
  $$('#sourceTabs button').forEach((b) => b.addEventListener('click', () => setSource(b.dataset.source)));
  $$('#effectTabs button').forEach((b) => b.addEventListener('click', () => setEffect(b.dataset.effect)));

  $('#intensity').addEventListener('input', (e) => {
    state.intensity = Number(e.target.value);
    $('#intensityOut').textContent = Math.round(state.intensity * 100) + '%';
    saveSoon();
  });
  $('#speed').addEventListener('input', (e) => {
    state.speed = Number(e.target.value);
    $('#speedOut').textContent = state.speed.toFixed(1) + '×';
    saveSoon();
  });
  $('#brightness').addEventListener('input', (e) => {
    state.brightness = Number(e.target.value);
    $('#brightnessOut').textContent = Math.round(state.brightness * 100) + '%';
    saveSoon();
  });

  $('#spotifyChip').addEventListener('click', () => {
    if (!spotify.connected) {
      syncClientInputs();
      openDialog('#spotifyDialog');
    } else {
      setSource('spotify');
    }
  });
  $('#bleChip').addEventListener('click', () => {
    if (ble.connected) { toggleBle(); return; }
    openBleDialog();
  });
  $('#fullscreenBtn').addEventListener('click', toggleFullscreen);
  $('#updateBtn').addEventListener('click', updateApp);
  $('#updateNowBtn').addEventListener('click', updateApp);
  $('#settingsBtn').addEventListener('click', () => {
    syncClientInputs();
    openDialog('#settingsDialog');
    checkForUpdate();
  });
  $('#bpmBadge').addEventListener('click', () => {
    syncClientInputs();
    openDialog('#settingsDialog');
    setTimeout(() => $('#bpmInput').focus(), 120);
  });

  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog')?.close()));
  $$('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  $('#connectSpotifyBtn').addEventListener('click', async () => {
    if (OFFLINE_COPY) { toast(OFFLINE_SPOTIFY_MSG, 'error', 6000); return; }
    const id = $('#clientIdInput2').value.trim() || spotify.clientId;
    if (!id) { toast('Pega tu Client ID de Spotify.', 'error'); return; }
    spotify.setClientId(id);
    syncClientInputs();
    try { await spotify.login(); } catch (err) { toast(friendlyError(err), 'error'); }
  });

  $('#saveClientBtn').addEventListener('click', () => {
    const id = $('#clientIdInput').value.trim();
    if (!id) { toast('Escribe un Client ID.', 'error'); return; }
    spotify.setClientId(id);
    syncClientInputs();
    toast('Client ID guardado.', 'success');
  });

  $('#loginBtn').addEventListener('click', async () => {
    if (OFFLINE_COPY) { toast(OFFLINE_SPOTIFY_MSG, 'error', 6000); return; }
    const id = $('#clientIdInput').value.trim() || spotify.clientId;
    if (!id) { toast('Escribe un Client ID.', 'error'); return; }
    spotify.setClientId(id);
    syncClientInputs();
    try { await spotify.login(); } catch (err) { toast(friendlyError(err), 'error'); }
  });

  $('#logoutBtn').addEventListener('click', () => {
    spotify.logout();
    stopPolling();
    state.spotify = { track: null, progressMs: 0, durationMs: 0, playing: false, syncedAt: 0, bpm: 0 };
    if (state.source === 'spotify') state.source = 'demo';
    updateSourceUI();
    updatePlayerUI();
    toast('Spotify desconectado.');
  });

  $('#copyRedirect').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(spotify.redirectUri);
      toast('Redirect URI copiado.', 'success');
    } catch {
      toast('No se pudo copiar. Selecciónalo manualmente.', 'error');
    }
  });

  $('#bpmInput').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    state.manualBpm = Number.isFinite(v) && v >= 50 && v <= 220 ? Math.round(v) : 0;
    e.target.value = state.manualBpm || '';
    saveSettings();
    toast(state.manualBpm ? `BPM manual: ${state.manualBpm}` : 'BPM automático.');
  });

  $('#tapBtn').addEventListener('click', () => {
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2200) taps = [];
    taps.push(now);
    if (taps.length > 6) taps.shift();
    if (taps.length < 2) { toast('Sigue tocando el pulso…', 'info', 1200); return; }
    const intervals = [];
    for (let i = 1; i < taps.length; i++) intervals.push((taps[i] - taps[i - 1]) / 1000);
    const sorted = [...intervals].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const bpm = Math.round(60 / med);
    if (bpm >= 50 && bpm <= 220) {
      state.manualBpm = bpm;
      $('#bpmInput').value = bpm;
      saveSettings();
      toast(`BPM marcado: ${bpm}`, 'success', 2000);
    }
  });

  $('#timerSelect').addEventListener('change', (e) => {
    const mins = Number(e.target.value);
    if (!mins) {
      timerEnd = 0;
      toast('Apagado automático desactivado.');
      updateTimerStatus();
      return;
    }
    timerEnd = Date.now() + mins * 60000;
    toast(`Las luces se apagarán en ${mins} min.`);
    updateTimerStatus();
  });

  $('#bleConnectBtn').addEventListener('click', () => {
    if (ble.connected) { toggleBle(); return; }
    openBleDialog();
  });
  $('#bleScanBtn').addEventListener('click', toggleBle);
  $('#bleForgetBtn').addEventListener('click', toggleBle);
  $('#bleProtocol').addEventListener('change', (e) => setBleProtocol(e.target.value));
  $('#bleProtocol2').addEventListener('change', (e) => setBleProtocol(e.target.value));
  $('#bleOffBtn').addEventListener('click', () => {
    if (!ble.connected) { toast('Conecta primero la tira LED.', 'error'); return; }
    ble.power(false);
    toast('Tira LED apagada.');
  });

  $('#playBtn').addEventListener('click', togglePlay);
  $('#prevBtn').addEventListener('click', () => skip('previous'));
  $('#nextBtn').addEventListener('click', () => skip('next'));

  $('#timeline').addEventListener('pointerdown', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    seekTo((e.clientX - rect.left) / rect.width);
  });
  $('#timeline').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const delta = (e.key === 'ArrowLeft' ? -5 : 5) * 1000;
    seekTo((currentSpotifyProgress() + delta) / (state.spotify.durationMs || 1));
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.target.isContentEditable) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    else if (e.key === 'b' || e.key === 'B') toggleBle();
    else if (['1', '2', '3', '4', '5'].includes(e.key)) {
      setEffect(['ondas', 'pulso', 'espectro', 'arcoiris', 'vumetro'][Number(e.key) - 1]);
    }
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    $('#installBtn')?.classList.remove('hidden');
  });
  $('#installBtn')?.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    installPrompt = null;
    $('#installBtn')?.classList.add('hidden');
  });
  window.addEventListener('appinstalled', () => $('#installBtn')?.classList.add('hidden'));

  ble.onDisconnect = () => {
    updateBleUI();
    updateSourceUI();
    toast('La tira LED se desconectó.', 'error');
  };
}

function syncControls() {
  $('#intensity').value = state.intensity;
  $('#intensityOut').textContent = Math.round(state.intensity * 100) + '%';
  $('#speed').value = state.speed;
  $('#speedOut').textContent = state.speed.toFixed(1) + '×';
  $('#brightness').value = state.brightness;
  $('#brightnessOut').textContent = Math.round(state.brightness * 100) + '%';
  $('#bpmInput').value = state.manualBpm || '';
  $('#bleProtocol').value = state.bleProtocol;
  $('#bleProtocol2').value = state.bleProtocol;
  $$('#effectTabs button').forEach((b) => {
    const on = b.dataset.effect === state.effect;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  updatePaletteUI();
}

function updateTimerStatus() {
  const el = $('#timerStatus');
  if (!timerEnd) { el.textContent = '—'; return; }
  const left = Math.max(0, timerEnd - Date.now());
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  el.textContent = `Se apagan en ${m}:${String(s).padStart(2, '0')}`;
}

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    else await document.exitFullscreen();
  } catch {
    toast('Tu navegador no permite pantalla completa.', 'error');
  }
}

/* ---------------- Bucle principal ---------------- */

let last = performance.now();

function loop(now) {
  const t = now / 1000;
  const dt = Math.min(0.05, (now - last) / 1000) || 0.016;
  last = now;

  let engine;
  if (state.source === 'demo') {
    demo.update(dt, t);
    engine = demo;
  } else if (state.source === 'spotify') {
    rhythm.update(dt, t, state.spotify, state.manualBpm || 120);
    engine = rhythm;
  } else {
    audio.update(dt, t);
    engine = audio;
  }

  state.level = engine.level;
  state.bass = engine.bass;
  state.mid = engine.mid;
  state.treble = engine.treble;
  state.beat = engine.beat;
  state.spectrum = engine.spectrum(64);

  viz.draw(state, t);

  if (ble.connected && now - lastBleSend > 140) {
    const base = viz.mainColor || state.paletteRgb[0];
    const scale = state.brightness * (0.55 + 0.45 * clamp(state.level));
    const color = [Math.round(base[0] * scale), Math.round(base[1] * scale), Math.round(base[2] * scale)];
    const diff = Math.abs(color[0] - lastBleColor[0]) + Math.abs(color[1] - lastBleColor[1]) + Math.abs(color[2] - lastBleColor[2]);
    if (diff > 12) {
      ble.setColor(color[0], color[1], color[2]);
      lastBleColor = color;
    }
    lastBleSend = now;
  }

  if (now - lastUi > 250) {
    lastUi = now;
    updateProgressUI();
    updateBpmUI();
    updateTimerStatus();
  }

  if (timerEnd && Date.now() > timerEnd) {
    timerEnd = 0;
    $('#timerSelect').value = '0';
    ble.power(false);
    state.brightness = 0;
    $('#brightness').value = 0;
    $('#brightnessOut').textContent = '0%';
    toast('Apagado automático: luces apagadas.', 'success');
    updateTimerStatus();
  }

  requestAnimationFrame(loop);
}

/* ---------------- Arranque ---------------- */

function setupApkBanner() {
  const banner = $('#apkBanner');
  // Dentro del APK no tiene sentido ofrecer descargar el APK.
  if (window.LucesNative) {
    banner?.remove();
    $('#apkBtn')?.remove();
    $('#installBtn')?.remove();
    return;
  }
  if (!banner) return;
  const installed =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true ||
    document.referrer.startsWith('android-app://');
  if (installed || localStorage.getItem('luces.apk.banner') === 'off') {
    banner.remove();
    return;
  }
  $('#apkBannerClose')?.addEventListener('click', () => {
    localStorage.setItem('luces.apk.banner', 'off');
    banner.remove();
  });
}

async function boot() {
  loadSettings();
  setupApkBanner();

  // En móvil no existe captura de audio del sistema: se usa el micrófono.
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    $('#sourceTabs [data-source="system"]')?.remove();
    $('#sourceTabs [data-source="mic"]')?.setAttribute('title', 'Escucha lo que suena alrededor (en el teléfono usa el altavoz)');
    if (state.source === 'system') state.source = 'mic';
  }

  buildPalettes();
  syncControls();
  syncClientInputs();
  bindUI();
  updateSourceUI();
  updatePlayerUI();
  updateBpmUI();
  updateProgressUI();

  let justConnected = false;
  try {
    justConnected = await spotify.handleRedirect();
  } catch (err) {
    toast(friendlyError(err), 'error', 6500);
  }

  if (spotify.connected) {
    startPolling();
    if (justConnected) {
      state.source = 'spotify';
      toast('Spotify conectado. También puedes usar Audio del sistema para seguir el beat real.', 'success', 7000);
    }
  }

  if (state.paletteMode === 'auto') applyAutoPalette();
  updateSourceUI();
  updatePlayerUI();

  if (location.protocol.startsWith('http')) {
    if (new URLSearchParams(location.search).has('v')) {
      history.replaceState(null, '', location.pathname + location.hash);
    }
    checkForUpdate({ initial: true });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkForUpdate({ notify: true });
    });
    setInterval(() => {
      if (!document.hidden) checkForUpdate({ notify: true });
    }, 15 * 60 * 1000);
  }
}

boot().catch((err) => {
  console.error(err);
  toast(friendlyError(err), 'error', 8000);
});

requestAnimationFrame(loop);
