/* Control del sumo ESP32-C3 por Web Bluetooth (BLE). */
(() => {
  'use strict';

  const SVC_UUID = 'a1b2c3d4-0001-4a5b-8c9d-0123456789ab';
  const CTRL_UUID = 'a1b2c3d4-0002-4a5b-8c9d-0123456789ab';
  const STATUS_UUID = 'a1b2c3d4-0003-4a5b-8c9d-0123456789ab';

  const MAGIC = 0xa5;
  const SEND_MS = 20; // 50 Hz
  const TIMEOUT_MS = 300; // debe coincidir con el firmware

  const $ = (id) => document.getElementById(id);
  const pad = $('pad');
  const knob = $('knob');
  const connectBtn = $('connect');
  const stopBtn = $('stop');
  const linkChip = $('linkChip');
  const linkText = $('linkText');
  const signalChip = $('signalChip');
  const help = $('help');
  const powerInput = $('power');
  const powerOut = $('powerOut');
  const leftOut = $('leftOut');
  const rightOut = $('rightOut');
  const leftBar = $('leftBar');
  const rightBar = $('rightBar');

  const state = {
    device: null,
    ctrl: null,
    connected: false,
    noResponse: false,
    writing: false,
    signalOk: false,
    lastNotify: 0,
    axes: { x: 0, y: 0 },
    keys: new Set(),
    power: 1,
    estop: false,
    wakeLock: null,
  };

  /* ---------------- utilidades ---------------- */

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function setHelp(text, isError = false) {
    help.innerHTML = text;
    help.classList.toggle('error', isError);
  }

  function setLink(kind, text) {
    linkChip.classList.remove('live', 'wait');
    if (kind === 'live') linkChip.classList.add('live');
    if (kind === 'wait') linkChip.classList.add('wait');
    linkText.textContent = text;
  }

  function setSignal(ok) {
    signalChip.textContent = ok ? 'Señal OK' : 'Sin señal';
    signalChip.classList.toggle('live', ok);
    signalChip.classList.toggle('muted', !ok);
  }

  /* ---------------- joystick ---------------- */

  let dragId = null;

  function setKnob(x, y) {
    const max = pad.clientWidth * 0.35;
    knob.style.transform = `translate(${x * max}px, ${y * max}px)`;
  }

  function clearAxes() {
    state.axes.x = 0;
    state.axes.y = 0;
    setKnob(0, 0);
  }

  function cancelEstop() {
    if (!state.estop) return;
    state.estop = false;
    pad.classList.remove('estop');
  }

  function updateFromPointer(event) {
    const rect = pad.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const max = Math.max(1, (rect.width / 2) * 0.9);

    let x = (event.clientX - cx) / max;
    let y = (event.clientY - cy) / max;

    const m = Math.hypot(x, y);
    if (m > 1) {
      x /= m;
      y /= m;
    }
    if (m < 0.05) {
      x = 0;
      y = 0;
    }

    state.axes.x = x;
    state.axes.y = y;
    setKnob(x, y);
  }

  pad.addEventListener('pointerdown', (event) => {
    if (dragId !== null) return;
    dragId = event.pointerId;
    pad.setPointerCapture(dragId);
    pad.classList.add('dragging');
    cancelEstop();
    updateFromPointer(event);
    event.preventDefault();
  });

  pad.addEventListener('pointermove', (event) => {
    if (event.pointerId !== dragId) return;
    updateFromPointer(event);
    event.preventDefault();
  });

  function endDrag(event) {
    if (event.pointerId !== dragId) return;
    dragId = null;
    pad.classList.remove('dragging');
    clearAxes();
  }

  pad.addEventListener('pointerup', endDrag);
  pad.addEventListener('pointercancel', endDrag);
  pad.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId === dragId) {
      dragId = null;
      pad.classList.remove('dragging');
      clearAxes();
    }
  });

  /* ---------------- teclado (pruebas en PC) ---------------- */

  const KEY_FORWARD = new Set(['ArrowUp', 'KeyW']);
  const KEY_BACK = new Set(['ArrowDown', 'KeyS']);
  const KEY_LEFT = new Set(['ArrowLeft', 'KeyA']);
  const KEY_RIGHT = new Set(['ArrowRight', 'KeyD']);

  window.addEventListener('keydown', (event) => {
    if (!KEY_FORWARD.has(event.code) && !KEY_BACK.has(event.code) &&
        !KEY_LEFT.has(event.code) && !KEY_RIGHT.has(event.code)) {
      return;
    }
    event.preventDefault();
    cancelEstop();
    state.keys.add(event.code);
  });

  window.addEventListener('keyup', (event) => {
    state.keys.delete(event.code);
  });

  window.addEventListener('blur', () => state.keys.clear());

  function keyAxes() {
    if (state.keys.size === 0) return null;
    let x = 0;
    let y = 0;
    for (const code of state.keys) {
      if (KEY_FORWARD.has(code)) y -= 1;
      if (KEY_BACK.has(code)) y += 1;
      if (KEY_LEFT.has(code)) x -= 1;
      if (KEY_RIGHT.has(code)) x += 1;
    }
    const m = Math.hypot(x, y);
    if (m > 1) {
      x /= m;
      y /= m;
    }
    return { x, y };
  }

  /* ---------------- potencia ---------------- */

  function applyPower(value) {
    state.power = clamp(value, 25, 100) / 100;
    powerInput.value = String(Math.round(state.power * 100));
    powerOut.textContent = `${Math.round(state.power * 100)}%`;
    try {
      localStorage.setItem('sumo.power', String(Math.round(state.power * 100)));
    } catch { /* modo privado */ }
  }

  powerInput.addEventListener('input', () => applyPower(Number(powerInput.value)));

  try {
    const saved = Number(localStorage.getItem('sumo.power'));
    if (saved >= 25 && saved <= 100) applyPower(saved);
  } catch { /* sin almacenamiento */ }

  /* ---------------- salida ---------------- */

  function currentInput() {
    const keys = keyAxes();
    const x = keys ? keys.x : state.axes.x;
    const y = keys ? keys.y : state.axes.y;
    const p = state.power;
    return {
      throttle: Math.round(clamp(-y * 1000 * p, -1000, 1000)),
      steering: Math.round(clamp(x * 1000 * p, -1000, 1000)),
    };
  }

  function mixMotors(throttle, steering) {
    let left = throttle + steering;
    let right = throttle - steering;
    const m = Math.max(Math.abs(left), Math.abs(right));
    if (m > 1000) {
      left = (left * 1000) / m;
      right = (right * 1000) / m;
    }
    return [Math.round(left / 10), Math.round(right / 10)];
  }

  function paintMeters(throttle, steering) {
    const [left, right] = mixMotors(throttle, steering);
    leftOut.textContent = String(left);
    rightOut.textContent = String(right);
    leftBar.style.width = `${Math.abs(left)}%`;
    leftBar.classList.toggle('reverse', left < 0);
    rightBar.style.width = `${Math.abs(right)}%`;
    rightBar.classList.toggle('reverse', right < 0);
  }

  async function send(throttle, steering) {
    if (!state.ctrl || state.writing) return;

    const packet = new Uint8Array(5);
    packet[0] = MAGIC;
    packet[1] = throttle & 0xff;
    packet[2] = (throttle >> 8) & 0xff;
    packet[3] = steering & 0xff;
    packet[4] = (steering >> 8) & 0xff;

    state.writing = true;
    try {
      if (state.noResponse) {
        await state.ctrl.writeValueWithoutResponse(packet);
      } else {
        await state.ctrl.writeValueWithResponse(packet);
      }
    } catch (error) {
      handleWriteError(error);
    } finally {
      state.writing = false;
    }
  }

  function handleWriteError(error) {
    console.warn('Error de escritura BLE:', error);
    if (!state.device || !state.device.gatt.connected) {
      handleDisconnected();
    }
  }

  function tick() {
    const now = performance.now();

    if (state.connected) {
      let input = { throttle: 0, steering: 0 };
      if (!state.estop) input = currentInput();
      paintMeters(input.throttle, input.steering);
      send(input.throttle, input.steering);
    } else {
      paintMeters(0, 0);
    }

    // Si hace más de TIMEOUT_MS que no llega notificación, la señal no está OK.
    if (state.connected && state.lastNotify !== 0 &&
        now - state.lastNotify > TIMEOUT_MS + 200) {
      state.signalOk = false;
      setSignal(false);
    }
  }

  setInterval(tick, SEND_MS);

  /* ---------------- STOP ---------------- */

  function emergencyStop() {
    clearAxes();
    state.keys.clear();
    state.estop = true;
    pad.classList.add('estop');
    paintMeters(0, 0);
    if (state.connected) send(0, 0);
  }

  stopBtn.addEventListener('click', emergencyStop);

  /* ---------------- conexión BLE ---------------- */

  function setBusy(busy) {
    connectBtn.classList.toggle('busy', busy);
    connectBtn.disabled = busy;
  }

  function handleDisconnected() {
    state.ctrl = null;
    state.connected = false;
    state.lastNotify = 0;
    state.signalOk = false;

    connectBtn.textContent = 'Conectar';
    connectBtn.classList.remove('connected');
    setLink('off', 'Sin conexión');
    state.signalOk = false;
    signalChip.classList.remove('live', 'muted');
    signalChip.textContent = 'Señal —';
    paintMeters(0, 0);
    setHelp('Conexión cerrada. Pulsa <strong>Conectar</strong> para volver a enlazar.');

    if ('wakeLock' in navigator && state.wakeLock) {
      state.wakeLock.release().catch(() => {});
      state.wakeLock = null;
    }
  }

  async function keepAwake() {
    if (!('wakeLock' in navigator) || state.wakeLock) return;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => {
        state.wakeLock = null;
      });
    } catch {
      state.wakeLock = null;
    }
  }

  async function openGatt(device) {
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SVC_UUID);
    const ctrl = await service.getCharacteristic(CTRL_UUID);
    return { service, ctrl };
  }

  async function connect() {
    if (!('bluetooth' in navigator)) {
      setHelp('Este navegador no tiene Web Bluetooth. En Android usa <strong>Chrome</strong> y abre esta página por HTTPS.', true);
      return;
    }

    if (state.device && state.device.gatt.connected) {
      state.device.gatt.disconnect();
      return;
    }

    setBusy(true);
    setLink('wait', 'Buscando…');
    setHelp('Buscando el sumo…');

    try {
      let device = state.device;
      if (!device) {
        device = await navigator.bluetooth.requestDevice({
          filters: [{ namePrefix: 'SUMO' }],
          optionalServices: [SVC_UUID],
        });
        state.device = device;
        device.addEventListener('gattserverdisconnected', handleDisconnected);
      }

      setLink('wait', 'Conectando…');
      setHelp('Conectando con el sumo…');

      let link;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          link = await openGatt(device);
          break;
        } catch (error) {
          const final = attempt === 1 || error?.name === 'SecurityError' ||
                        error?.name === 'NotFoundError';
          if (final) throw error;
          if (device.gatt.connected) device.gatt.disconnect();
          setHelp('Reintentando conexión…');
          await new Promise((resolve) => setTimeout(resolve, 900));
        }
      }

      const { service, ctrl } = link;

      state.ctrl = ctrl;
      state.noResponse = ctrl.properties.writeWithoutResponse === true;
      state.connected = true;
      state.estop = false;
      state.lastNotify = 0;
      pad.classList.remove('estop');

      connectBtn.textContent = 'Desconectar';
      connectBtn.classList.add('connected');
      setLink('live', device.name || 'Conectado');
      setHelp('Conectado. Mueve el joystick para conducir.');

      // Estado del enlace (notificaciones del firmware)
      try {
        const status = await service.getCharacteristic(STATUS_UUID);
        status.addEventListener('characteristicvaluechanged', (event) => {
          const view = event.target.value;
          if (view && view.byteLength >= 1) {
            state.signalOk = view.getUint8(0) === 1;
            state.lastNotify = performance.now();
            setSignal(state.signalOk);
          }
        });
        await status.startNotifications();
      } catch (error) {
        console.warn('Sin notificaciones de estado:', error);
        state.lastNotify = 0;
        signalChip.textContent = 'Señal —';
      }

      keepAwake();
    } catch (error) {
      console.warn('Conexión BLE:', error);

      if (error && error.name === 'NotFoundError') {
        setHelp('No elegiste ningún dispositivo. Pulsa <strong>Conectar</strong> y selecciona <strong>SUMO-C3</strong>.');
      } else if (error && error.name === 'SecurityError') {
        setHelp('Chrome bloqueó el acceso a Bluetooth. Abre la página por HTTPS o en localhost.', true);
      } else {
        // Si el dispositivo recordado ya no responde, permitir elegir otro.
        if (state.device?.gatt?.connected) state.device.gatt.disconnect();
        state.device = null;
        setHelp(
          `No se pudo conectar: <strong>${error && error.message ? error.message : 'error'}</strong>.<br>` +
          'Si el móvil emparejó SUMO-C3, elimínalo en <strong>Ajustes → Bluetooth</strong> ' +
          '(no hace falta emparejar) y vuelve a intentar.', true
        );
      }

      connectBtn.textContent = 'Conectar';
      connectBtn.classList.remove('connected');
      setLink('off', 'Sin conexión');
    } finally {
      setBusy(false);
    }
  }

  connectBtn.addEventListener('click', connect);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      // Al salir de la app se corta la marcha por seguridad.
      if (state.connected) emergencyStop();
      return;
    }
    if (state.connected) keepAwake();
  });

  /* ---------------- arranque ---------------- */

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  if (!('bluetooth' in navigator)) {
    connectBtn.disabled = true;
    connectBtn.textContent = 'No disponible';
    setHelp('Este navegador no tiene Web Bluetooth. En Android usa <strong>Chrome</strong>; en iPhone no está disponible.', true);
  } else if (!window.isSecureContext) {
    connectBtn.disabled = true;
    setHelp('Web Bluetooth necesita HTTPS. Abre esta página desde GitHub Pages.', true);
  } else {
    setLink('off', 'Sin conexión');
  }

  setKnob(0, 0);
})();
