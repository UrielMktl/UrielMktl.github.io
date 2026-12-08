# Robot sumo · control por Bluetooth LE

App para conducir el sumo desde el móvil:
**<https://urielmktl.github.io/sumo/>**

El receptor es un **ESP32-C3** que recibe throttle y giro por **BLE** y mueve
dos motores con un **DRV8833**. Si deja de llegar señal durante **300 ms**, los
motores se detienen solos.

## Conexiones

| DRV8833 | ESP32-C3 |
| --- | --- |
| AIN1 | GPIO4 |
| AIN2 | GPIO5 |
| BIN1 | GPIO6 |
| BIN2 | GPIO7 |
| STBY | GPIO10 |

## Firmware

```bash
cd robot/receiver
pio run -t upload          # añade --upload-port COMx si hace falta
```

Al arrancar anuncia el nombre **`SUMO-C3`**. En el monitor serie (115200) se ve
el estado del enlace y los valores `T` (throttle) y `S` (steering).

### Protocolo BLE

| Elemento | UUID | Uso |
| --- | --- | --- |
| Servicio | `a1b2c3d4-0001-4a5b-8c9d-0123456789ab` | control |
| Característica | `a1b2c3d4-0002-4a5b-8c9d-0123456789ab` | Write / WriteNR |
| Estado | `a1b2c3d4-0003-4a5b-8c9d-0123456789ab` | Read / Notify |

Paquete de control (5 bytes):

```
A5 | throttle int16 LE | steering int16 LE     (-1000..1000)
```

Notificación de estado (2 bytes): `[senalOk, 0]`.

## App

Es una página instalable (PWA) con Web Bluetooth. En Android se abre con
**Chrome** (Web Bluetooth exige HTTPS) y se puede añadir a la pantalla de
inicio. En el PC sirve `node server.js` y se abre
`http://localhost:8080/sumo/index.html`; las teclas **WASD** o las flechas
también conducen.

## Nota

El transmisor ESP32-S3 con ESP-NOW y el mando USB queda como legado. El
receptor actual ya no usa Wi-Fi/ESP-NOW.
