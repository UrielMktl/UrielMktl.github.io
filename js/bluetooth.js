import { sleep } from './util.js';

const SERVICE_NUMBERS = [0xfff0, 0xffe0, 0xffe5, 0xff00];
const toUuid = (n) => '0000' + n.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb';

export class LedStrip {
  constructor() {
    this.device = null;
    this.char = null;
    this.connected = false;
    this.name = '';
    this.protocol = 'auto';
    this.family = 'elk';
    this.onDisconnect = null;
  }

  get supported() {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth;
  }

  setProtocol(value) {
    this.protocol = value === 'elk' || value === 'triones' ? value : 'auto';
  }

  detectFamily(name = '') {
    if (this.protocol === 'elk' || this.protocol === 'triones') return this.protocol;
    return /triones|happy|duoco|ledlight/i.test(name) ? 'triones' : 'elk';
  }

  async connect() {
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
      this.onDisconnect?.();
    });

    const server = await this.device.gatt.connect();
    let found = null;

    for (const serviceId of SERVICE_NUMBERS) {
      try {
        const service = await server.getPrimaryService(serviceId);
        const chars = await service.getCharacteristics();
        const preferred = chars.find((c) => c.uuid.startsWith('0000fff3'));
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
    this.connected = true;
    this.name = this.device.name || 'Tira LED';
    this.family = this.detectFamily(this.name);
    await this.power(true);
    await sleep(140);
    return this.name;
  }

  disconnect() {
    try { this.device?.gatt?.disconnect(); } catch { /* ignore */ }
    this.connected = false;
    this.char = null;
    this.name = '';
  }

  async _write(bytes) {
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
    return this._write(on
      ? [0x7e, 0x00, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef]
      : [0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef]);
  }

  setColor(r, g, b) {
    if (this.family === 'triones') {
      return this._write([0x56, r & 255, g & 255, b & 255, 0x00, 0xf0, 0xaa]);
    }
    return this._write([0x7e, 0x00, 0x05, 0x03, r & 255, g & 255, b & 255, 0x00, 0xef]);
  }

  setBrightness(percent) {
    const v = Math.round(Math.max(0, Math.min(100, percent)));
    if (this.family === 'triones') {
      return this._write([0x56, 0x00, 0x00, 0x00, v, 0x0f, 0xaa]);
    }
    return this._write([0x7e, 0x00, 0x01, 0x01, v, 0x00, 0x00, 0x00, 0xef]);
  }
}
