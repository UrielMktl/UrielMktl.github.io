import { sleep } from './util.js';

const SERVICE_NUMBERS = [0xfff0, 0xffe0, 0xffe5, 0xff00];
const toUuid = (n) => '0000' + n.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb';

const nativeBridge = () => (typeof window !== 'undefined' ? window.LucesNative : null);
const bytesToHex = (bytes) => Array.from(bytes, (b) => (b & 255).toString(16).padStart(2, '0')).join('');

export class LedStrip {
  constructor() {
    this.device = null;
    this.char = null;
    this.connected = false;
    this.name = '';
    this.charUuid = '';
    this.protocol = 'auto';
    this.family = 'elk';
    this.onDisconnect = null;
    this.onError = null;
  }

  // En el APK hay un puente Bluetooth nativo (sin Chrome ni Web Bluetooth).
  get native() {
    const n = nativeBridge();
    return !!n && typeof n.pickDevice === 'function';
  }

  get supported() {
    return this.native || (typeof navigator !== 'undefined' && !!navigator.bluetooth);
  }

  setProtocol(value) {
    this.protocol = ['elk', 'triones', 'ledlamp'].includes(value) ? value : 'auto';
  }

  // Elige el protocolo según la característica encontrada y el nombre del equipo.
  familyFor(name = '', charUuid = '') {
    if (this.protocol !== 'auto') return this.protocol;
    const u = String(charUuid || '').toLowerCase();
    if (u.includes('0000ffe1')) return 'ledlamp';
    if (/triones|happy|duoco|ledlight/i.test(name)) return 'triones';
    if (/ledble|led[\s_-]*lamp|tangui/i.test(name)) return 'ledlamp';
    if (/leddmx|leddmxsma|dmx/i.test(name)) return 'leddmx';
    return 'elk';
  }

  detectFamily(name = '') {
    return this.familyFor(name, this.charUuid);
  }

  async connect() {
    if (this.native) return this.connectNative();

    if (!this.supported) {
      const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
      throw new Error(ios
        ? 'En iPhone/iPad no existe Web Bluetooth. Abre la app en un Android con Chrome para controlar la tira.'
        : 'Web Bluetooth no está disponible en este navegador. Usa Chrome en Android o Edge/Chrome en la computadora, siempre por HTTPS.');
    }

    this.device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: SERVICE_NUMBERS.map(toUuid),
    });

    this.device.addEventListener('gattserverdisconnected', () => {
      this.connected = false;
      this.char = null;
      this.charUuid = '';
      this.onDisconnect?.();
    });

    const server = await this.device.gatt.connect();
    let found = null;

    for (const serviceId of SERVICE_NUMBERS) {
      try {
        const service = await server.getPrimaryService(serviceId);
        const chars = await service.getCharacteristics();
        const preferred = chars.find((c) => c.uuid.startsWith('0000fff3') || c.uuid.startsWith('0000ffe1'));
        const writable = chars.find((c) => c.properties.writeWithoutResponse || c.properties.write);
        found = preferred || writable || null;
        if (found) break;
      } catch {
        // siguiente servicio
      }
    }

    if (!found) {
      try { this.device.gatt.disconnect(); } catch { /* ignore */ }
      throw new Error('No encontré una característica LED compatible. Prueba con otra tira o con la app del fabricante.');
    }

    this.char = found;
    this.charUuid = found.uuid;
    this.connected = true;
    this.name = this.device.name || 'Tira LED';
    this.family = this.familyFor(this.name, this.charUuid);
    await this.power(true);
    await sleep(140);
    return this.name;
  }

  connectNative() {
    const native = nativeBridge();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };

      window.LucesNativeEvents = {
        onScan: () => {},
        onConnected: (name, charUuid) => {
          this.connected = true;
          this.name = name || 'Tira LED';
          this.charUuid = charUuid || '';
          this.family = this.familyFor(this.name, this.charUuid);
          this.power(true)
            .then(() => sleep(140))
            .then(() => finish(resolve, this.name))
            .catch(() => finish(resolve, this.name));
        },
        onDisconnected: () => {
          const wasConnected = this.connected;
          this.connected = false;
          this.char = null;
          this.charUuid = '';
          if (!settled) finish(reject, new Error('La conexión se cerró antes de terminar.'));
          else if (wasConnected) this.onDisconnect?.();
        },
        onError: (message) => {
          if (!settled) finish(reject, new Error(message || 'No se pudo conectar la tira.'));
          else this.onError?.(message);
        },
      };

      try {
        native.pickDevice();
      } catch (err) {
        finish(reject, err);
      }
    });
  }

  disconnect() {
    if (this.native) {
      try { nativeBridge()?.disconnect(); } catch { /* ignore */ }
    } else {
      try { this.device?.gatt?.disconnect(); } catch { /* ignore */ }
    }
    this.connected = false;
    this.char = null;
    this.charUuid = '';
    this.name = '';
  }

  async _write(bytes) {
    if (this.native) {
      if (!this.connected) return;
      try { nativeBridge().write(bytesToHex(bytes)); } catch { /* ignore */ }
      return;
    }

    if (!this.char) return;
    const data = new Uint8Array(bytes);
    try {
      if (this.char.properties.writeWithoutResponse && this.char.writeValueWithoutResponse) {
        await this.char.writeValueWithoutResponse(data);
      } else {
        await this.char.writeValue(data);
      }
    } catch {
      // Algunas tiras desconectan o rechazan writes puntuales: no rompemos el render.
    }
  }

  power(on) {
    if (this.family === 'triones') {
      return this._write(on ? [0xcc, 0x23, 0x33] : [0xcc, 0x24, 0x33]);
    }
    if (this.family === 'ledlamp') {
      return this._write([0x7e, 0xff, 0x04, on ? 0x01 : 0x00, 0xff, 0xff, 0xff, 0xff, 0xef]);
    }
    if (this.family === 'leddmx') {
      return this._write(on ? [0x7e, 0x00, 0x05, 0x01, 0xff, 0xff, 0xff, 0xff, 0xef] : [0x7e, 0x00, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0xef]);
    }
    return this._write(on
      ? [0x7e, 0x00, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef]
      : [0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef]);
  }

  setColor(r, g, b) {
    if (this.family === 'triones') {
      return this._write([0x56, r & 255, g & 255, b & 255, 0x00, 0xf0, 0xaa]);
    }
    if (this.family === 'ledlamp') {
      return this._write([0x7e, 0xff, 0x05, 0x03, r & 255, g & 255, b & 255, 0xff, 0xef]);
    }
    if (this.family === 'leddmx') {
      return this._write([0x7e, 0x00, 0x05, 0x03, r & 255, g & 255, b & 255, 0x00, 0xef]);
    }
    return this._write([0x7e, 0x00, 0x05, 0x03, r & 255, g & 255, b & 255, 0x00, 0xef]);
  }

  setBrightness(percent) {
    const v = Math.round(Math.max(0, Math.min(100, percent)));
    if (this.family === 'triones') {
      return this._write([0x56, 0x00, 0x00, 0x00, v, 0x0f, 0xaa]);
    }
    if (this.family === 'ledlamp') {
      return this._write([0x7e, 0xff, 0x01, v, 0x00, 0xff, 0xff, 0xff, 0xef]);
    }
    if (this.family === 'leddmx') {
      return this._write([0x7e, 0x00, 0x05, 0x03, v, 0x00, 0x00, 0x00, 0xef]);
    }
    return this._write([0x7e, 0x00, 0x01, 0x01, v, 0x00, 0x00, 0x00, 0xef]);
  }
