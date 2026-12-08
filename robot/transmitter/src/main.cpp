/*
 * TRANSMISOR - ESP32-S3
 * Lee un gamepad USB (USB Host) y envia throttle/steering por ESP-NOW.
 *
 * IMPORTANTE:
 *  - El gamepad va en el puerto USB nativo (USB-OTG) del ESP32-S3.
 *  - La consola Serial sale por el otro puerto (USB-UART), a 115200.
 */
#include <Arduino.h>
#include <FS.h>  // requerido por las fuentes internas de la libreria USB
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>

#include <USBHost.h>
#include <USBHostHIDGamepad.h>
#include "tusb.h"  // solo para diagnostico: tuh_mounted()

// LED de estado opcional. -1 = deshabilitado.
#define LED_PIN -1

#define MAGIC 0xA55A
#define SEND_INTERVAL 20
#define GAMEPAD_TIMEOUT 250

// >>> MAC DEL RECEPTOR (se rellena automaticamente) <<<
uint8_t robotMAC[6] = { 0x80, 0x53, 0xE0, 0xA1, 0xD8, 0x40 };

typedef struct {
  uint16_t magic;
  int16_t throttle;
  int16_t steering;
} ControlData;

USBHostHIDGamepad USBGamepad;

ControlData control;

int16_t stickX = 0;
int16_t stickY = 0;

uint32_t lastGamepadReport = 0;
uint32_t lastSend = 0;
uint32_t lastDebug = 0;

bool gamepadConnected = false;

void setLED(bool on) {
#if LED_PIN >= 0
  digitalWrite(LED_PIN, on ? HIGH : LOW);
#else
  (void)on;
#endif
}

int16_t deadZone(int16_t value, int limit = 12) {
  if (abs(value) < limit) return 0;
  return value;
}

int16_t convertAxis(int16_t value) {
  value = deadZone(value);
  return constrain((int32_t)value * 1000 / 127, -1000, 1000);
}

void printMAC() {
  Serial.print("MAC ESP32-S3: ");
  Serial.println(WiFi.macAddress());
}

void setup() {
  Serial.begin(115200);
  delay(500);

  Serial.println();
  Serial.println("=== TRANSMISOR ESP32-S3 ===");

#if LED_PIN >= 0
  pinMode(LED_PIN, OUTPUT);
  setLED(false);
#endif

  // USB Host: el gamepad debe registrarse ANTES de begin()
  USBGamepad.registerWithHost();
  if (!USBHost.begin()) {
    Serial.println("ERROR: no se pudo iniciar USB Host");
  } else {
    Serial.println("USB Host iniciado. Conecta el gamepad...");
  }

  WiFi.mode(WIFI_STA);
  esp_wifi_set_channel(1, WIFI_SECOND_CHAN_NONE);
  printMAC();

  if (esp_now_init() != ESP_OK) {
    Serial.println("ERROR: no se pudo iniciar ESP-NOW");
    return;
  }

  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, robotMAC, 6);
  peer.channel = 1;
  peer.encrypt = false;

  if (esp_now_add_peer(&peer) != ESP_OK) {
    Serial.println("ERROR: no se pudo registrar el robot");
    return;
  }

  control.magic = MAGIC;
  control.throttle = 0;
  control.steering = 0;

  Serial.println("Transmisor listo.");
}

void loop() {
  USBHost.task();

  bool mounted = USBGamepad.mounted();

  if (mounted && USBGamepad.available()) {
    int8_t lx, ly, rx, ry;
    USBGamepad.getSticks8(&lx, &ly, &rx, &ry, false);

    stickX = convertAxis(lx);
    stickY = convertAxis(-ly);

    lastGamepadReport = millis();

    if (!gamepadConnected) {
      gamepadConnected = true;
      setLED(true);
      Serial.println("GAMEPAD CONECTADO");
    }

    USBGamepad.clear();
  }

  // Sin gamepad o sin reportes recientes -> considerar desconectado
  if (!mounted || !gamepadConnected ||
      (uint32_t)(millis() - lastGamepadReport) > GAMEPAD_TIMEOUT) {

    if (gamepadConnected) {
      gamepadConnected = false;
      stickX = 0;
      stickY = 0;
      setLED(false);
      Serial.println("GAMEPAD DESCONECTADO / sin datos -> robot se detiene");
    }
  }

  if (millis() - lastSend >= SEND_INTERVAL) {
    lastSend = millis();

    if (gamepadConnected) {
      control.throttle = stickY;
      control.steering = stickX;

      esp_err_t result = esp_now_send(robotMAC, (uint8_t *)&control, sizeof(control));
      if (result != ESP_OK) {
        Serial.println("ERROR enviando ESP-NOW");
      }
    }
  }

  // Diagnostico cada segundo
  if (millis() - lastDebug >= 1000) {
    lastDebug = millis();
    int devs = 0;
    for (uint8_t a = 1; a < 8; a++) {
      if (tuh_mounted(a)) devs++;
    }
    Serial.printf("USB:%s devs=%d  X=%d  Y=%d\n", mounted ? "ok" : "--", devs, stickX, stickY);
  }
}
