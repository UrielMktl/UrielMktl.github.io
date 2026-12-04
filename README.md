# LUCES · música reactiva

Una app web tipo *LED BLE / Happy Lighting*, pero enlazada con **Spotify** y con el **audio que estés escuchando**. Las luces de la pantalla siguen el ritmo y, si tienes una tira LED compatible, también puedes enviarle los colores por **Bluetooth**.

- **Web:** <https://urielmktl.github.io/>
- **APK para Android:** <https://github.com/UrielMktl/UrielMktl.github.io/releases/latest/download/Luces.apk>

No necesita backend ni dependencias: es HTML + CSS + JavaScript puro.

---

## App Android (APK)

El APK es una **Trusted Web Activity**: abre la web a pantalla completa usando Chrome, así que conserva el micrófono, el audio y **Web Bluetooth** (la tira LED) sin reimplementar nada.

1. Descarga **`Luces.apk`** desde la web (icono ⤓ arriba) o desde [Releases](https://github.com/UrielMktl/UrielMktl.github.io/releases/latest).
2. En el teléfono, abre el archivo y permite **instalar apps de origen desconocido** cuando lo pida.
3. Abre **Luces** desde el cajón de apps.

La app carga siempre la última versión publicada en GitHub Pages, así que no hace falta reinstalar el APK para recibir mejoras. Si al abrirla no ves los últimos cambios, pulsa el botón **↻** de la barra superior (o **Ajustes → Actualización → Actualizar ahora**): limpia la caché y el service worker, y recarga la versión más reciente.

> El APK se compila automáticamente con GitHub Actions (`.github/workflows/android.yml`) en cada cambio dentro de `android/`. El certificado de firma y su huella SHA-256 están en `android/` y `.well-known/assetlinks.json`, que es lo que permite que Chrome abra la web sin barra de direcciones.

---

## Inicio rápido (en tu PC)

1. Doble clic en **`iniciar.bat`**.
2. Se abre el navegador en `http://127.0.0.1:8080/`.
3. Elige una fuente de ritmo: **Demo**, **Spotify**, **Micrófono** o **Sistema**.


También puedes arrancarlo a mano:

```bash
node server.js
# o
py -m http.server 8080 --bind 127.0.0.1
```

> Abre siempre la app desde `http://127.0.0.1:8080/` (no con doble clic al `index.html`). Spotify y Web Bluetooth necesitan un origen HTTP/HTTPS, no `file://`.

---

## Conectar Spotify

Spotify ya no entrega el audio ni los datos de ritmo (BPM) a apps nuevas. Por eso Luces usa Spotify para la **canción, portada, progreso y controles**, y usa el **audio del sistema o el micrófono** para el beat real. Aun así, el modo Spotify anima las luces con un pulso estimado y puedes marcar el BPM a mano con **TAP**.

### 1. Crea una app en Spotify

1. Entra a <https://developer.spotify.com/dashboard> con tu cuenta.
2. Crea una app (nombre y descripción libres).
3. En **Redirect URIs** pega exactamente la URL que muestra la app en **Ajustes → Spotify**:

   ```
   https://urielmktl.github.io/
   ```
   ```
   http://127.0.0.1:8080/
   ```

   (Puedes registrar las dos: una para el teléfono y otra para probar en tu PC. La barra final es obligatoria.)

4. Guarda y copia el **Client ID**.

> En **Development Mode** el dueño de la app necesita Spotify **Premium** y tu cuenta debe estar agregada en **User Management** (hasta 5 usuarios). Si Spotify cambia esto, revisa el dashboard.

### 2. Conecta desde la app

1. Pulsa el botón **Spotify** (arriba a la derecha).
2. Pega el Client ID.
3. Pulsa **Guardar y conectar** y autoriza el acceso.

El token se guarda **solo en tu navegador** (`localStorage`). No hay servidor que lo reciba.

### 3. Elige la fuente de ritmo

- **Spotify**: usa la canción y el progreso. Pulso estimado o BPM manual (TAP). No necesita micrófono.
- **Sistema** *(recomendado en PC)*: captura el audio de la pestaña o de todo el equipo. En Chrome/Edge elige **“Compartir audio del sistema”**. Así las luces siguen la música de Spotify de verdad.
- **Micrófono**: escucha el ambiente (sirve en móvil o si la música suena en bocinas).
- **Demo**: ritmo sintético para probar sin configurar nada.

---

## Tira LED (Web Bluetooth)

1. Enciende la tira y acércala (1–2 m).
2. **Cierra la app del fabricante** (LED BLE, Happy Lighting, etc.): la tira solo admite **una conexión a la vez**.
3. Pulsa **Tira LED** o **Conectar tira**: se abre la guía **Vincular tira LED**.
4. Pulsa **Buscar tiras cercanas** y elige tu tira en la lista del navegador. Si no aparece, desenchúfala 5 segundos y repite.

> Si abriste el enlace dentro de WhatsApp, Instagram o Facebook, ábrelo en **Chrome**: los navegadores internos de esas apps bloquean Web Bluetooth.

Compatible con el protocolo habitual de **ELK-BLEDOM / LED BLE / Triones / Happy Lighting**:

- Servicio `FFF0`, característica `FFF3` (también prueba `FFE0`, `FFE5`, `FF00`).
- Color: `7E 00 05 03 RR GG BB 00 EF`.
- Encendido: `7E 00 04 F0 00 01 FF 00 EF`.
- Apagado: `7E 00 04 00 00 00 FF 00 EF`.

Requiere **Chrome o Edge** en escritorio o **Chrome en Android**, y contexto seguro (`localhost`, `127.0.0.1` o HTTPS). En iPhone, Web Bluetooth no está disponible.

> Si tu tira usa otro protocolo (por ejemplo WiFi, DMX o una app propietaria), la vista en pantalla funciona igual; solo no podrás enviarle colores por Bluetooth.

---

## Qué incluye

- Visualizador a pantalla completa con 5 efectos: **Ondas, Pulso, Espectro, Arcoíris y Vúmetro**.
- Análisis de audio en tiempo real (FFT, graves/medios/agudos, detección de beats y BPM).
- Paletas de color; en modo automático se extraen de la **portada de Spotify**.
- Controles de reproducción de Spotify (play/pausa, anterior, siguiente, barra de progreso).
- Control de tira LED por Bluetooth con los colores de la música.
- Temporizador de apagado (15/30/60/120 min).
- PWA instalable (manifest + service worker), responsive para móvil.
- Atajos: `Espacio` play/pausa, `1`–`5` efectos, `F` pantalla completa, `B` tira LED.

---

## Estructura

```
luces/
├─ index.html
├─ css/styles.css
├─ js/
│  ├─ app.js          # UI, estado y bucle principal
│  ├─ spotify.js      # OAuth PKCE + Web API
│  ├─ audio.js        # micrófono/sistema, FFT, beats, demo
│  ├─ visualizer.js   # canvas y efectos
│  ├─ bluetooth.js    # tira LED (ELK-BLEDOM/Triones)
│  ├─ palette.js      # paletas y color de portada
│  ├─ util.js         # utilidades
│  └─ config.js       # Client ID opcional y redirect URI
├─ icons/
├─ manifest.webmanifest
├─ sw.js
├─ server.js          # servidor local sin dependencias
└─ iniciar.bat
```

---

## Publicarla en internet

Puedes subir la carpeta a **Netlify, Vercel o GitHub Pages** (HTTPS). Luego agrega la nueva URL como **Redirect URI** en el dashboard de Spotify, por ejemplo:

```
https://tu-sitio.netlify.app/
```

El redirect URI se calcula solo con el origen y la ruta de la app; puedes copiarlo desde **Ajustes → Spotify**.

---

## Problemas comunes

| Problema | Solución |
| --- | --- |
| “Invalid redirect URI” | Debe coincidir **exactamente** con `http://127.0.0.1:8080/` (con barra final). |
| Spotify no conecta | Revisa que tu cuenta esté en **User Management** y que el dueño tenga Premium. |
| No aparece “compartir audio” | En Chrome/Edge elige una **pestaña** y activa “Compartir audio de la pestaña”, o comparte **toda la pantalla** con audio del sistema. |
| No hay sonido en el visualizador | Sube el volumen, revisa el permiso del micrófono y elige la fuente correcta. |
| Web Bluetooth no aparece | En iPhone/iPad no existe: usa **Android con Chrome**. En Android activa Bluetooth, Ubicación y el permiso «Dispositivos cercanos», y abre por HTTPS. |
| La tira no aparece en la lista | Cierra la **app del fabricante** (solo admite una conexión a la vez), apaga y enciende la tira y acércala. Debe ser **Bluetooth LE**, no Wi‑Fi. |
| Conecta pero no cambia de color | Cambia el **protocolo** en Ajustes → Tira LED: `ELK-BLEDOM` o `Triones / Happy Lighting`. |
| El puerto 8080 está ocupado | `set PORT=8081 && node server.js` y actualiza el Redirect URI. |

---

Hecho para jugar con luz y música. Si algo no coincide con tu tira o tu cuenta de Spotify, dime el modelo/protocolo y lo adapto.
