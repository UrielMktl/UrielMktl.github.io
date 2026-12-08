/*
 * RECEPTOR - ESP32-C3 (control por Bluetooth LE)
 * Recibe throttle/steering desde la app (Web Bluetooth) y controla
 * 2 motores con DRV8833.
 *
 * Conexiones DRV8833:
 *   AIN1 -> GPIO4   AIN2 -> GPIO5
 *   BIN1 -> GPIO6   BIN2 -> GPIO7
 *   STBY -> GPIO10
 *
 * Protocolo BLE (servicio a1b2c3d4-0001-...):
 *   CONTROL (a1b2c3d4-0002-...): Write / WriteNR
 *     5 bytes: [0xA5][throttle int16 LE][steering int16 LE]
 *     throttle/steering en -1000..1000
 *   STATUS (a1b2c3d4-0003-...): Read / Notify
 *     2 bytes: [senalOk (0/1)][0]
 *
 * Si no llega ningun paquete en TIMEOUT_MS los motores se detienen.
 */
#include <Arduino.h>
#include <BLE.h>

#define AIN1 4
#define AIN2 5
#define BIN1 6
#define BIN2 7
#define STBY 10

#define PWM_FREQ 20000
#define PWM_RES 8
#define TIMEOUT_MS 300
#define MAGIC 0xA5
#define DEVICE_NAME "SUMO-C3"

// LED de estado opcional. -1 = deshabilitado.
#define LED_PIN -1

static const BLEUUID CTRL_SVC("a1b2c3d4-0001-4a5b-8c9d-0123456789ab");
static const BLEUUID CTRL_CHR("a1b2c3d4-0002-4a5b-8c9d-0123456789ab");
static const BLEUUID STATUS_CHR("a1b2c3d4-0003-4a5b-8c9d-0123456789ab");

BLECharacteristic statusChr;
BLEServer bleServer;

volatile int16_t receivedThrottle = 0;
volatile int16_t receivedSteering = 0;
volatile uint32_t lastPacket = 0;
volatile uint32_t connectedAt = 0;
volatile uint16_t peerHandle = 0;

portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

bool signalOk = false;
volatile bool clientConnected = false;
uint32_t lastStatus = 0;

void setLED(bool on) {
#if LED_PIN >= 0
  digitalWrite(LED_PIN, on ? HIGH : LOW);
#else
  (void)on;
#endif
}

void motor(int pin1, int pin2, int speed) {
  speed = constrain(speed, -255, 255);
  int pwm = abs(speed);

  if (speed > 0) {
    ledcWrite(pin1, pwm);
    ledcWrite(pin2, 0);
  } else if (speed < 0) {
    ledcWrite(pin1, 0);
    ledcWrite(pin2, pwm);
  } else {
    ledcWrite(pin1, 0);
    ledcWrite(pin2, 0);
  }
}

void stopMotors() {
  motor(AIN1, AIN2, 0);
  motor(BIN1, BIN2, 0);
}

void moveRobot(int throttle, int steering) {
  int left = throttle + steering;
  int right = throttle - steering;

  int maximum = max(abs(left), abs(right));

  if (maximum > 1000) {
    left = left * 1000 / maximum;
    right = right * 1000 / maximum;
  }

  left = map(left, -1000, 1000, -255, 255);
  right = map(right, -1000, 1000, -255, 255);

  motor(AIN1, AIN2, left);
  motor(BIN1, BIN2, right);
}

// Se ejecuta cuando la app escribe en la caracteristica de control.
void onControlWrite(BLECharacteristic &chr, const BLEConnInfo &conn) {
  (void)conn;

  size_t len = 0;
  const uint8_t *data = chr.getValue(&len);

  if (!data || len < 5 || data[0] != MAGIC) return;

  int16_t throttle = (int16_t)((uint16_t)data[1] | ((uint16_t)data[2] << 8));
  int16_t steering = (int16_t)((uint16_t)data[3] | ((uint16_t)data[4] << 8));

  portENTER_CRITICAL(&mux);
  receivedThrottle = constrain(throttle, -1000, 1000);
  receivedSteering = constrain(steering, -1000, 1000);
  lastPacket = millis();
  portEXIT_CRITICAL(&mux);
}

void setup() {
  Serial.begin(115200);
  delay(300);

  Serial.println();
  Serial.println("=== SUMO ESP32-C3 (BLE) ===");

#if LED_PIN >= 0
  pinMode(LED_PIN, OUTPUT);
  setLED(false);
#endif

  pinMode(STBY, OUTPUT);
  digitalWrite(STBY, LOW);

  ledcAttach(AIN1, PWM_FREQ, PWM_RES);
  ledcAttach(AIN2, PWM_FREQ, PWM_RES);
  ledcAttach(BIN1, PWM_FREQ, PWM_RES);
  ledcAttach(BIN2, PWM_FREQ, PWM_RES);

  stopMotors();

  Serial.print("Iniciando BLE como ");
  Serial.print(DEVICE_NAME);
  Serial.print("... ");
  BTStatus initStatus = BLE.begin(DEVICE_NAME);
  if (!initStatus) {
    Serial.printf("ERROR (%s)\n", initStatus.toString());
    return;
  }
  Serial.println("OK");

  BLESecurity security = BLE.getSecurity();
  if (security) {
    auto bonds = security.getBondedDevices();
    Serial.printf("Emparejamientos guardados: %u\n", (unsigned)bonds.size());
    for (auto &addr : bonds) {
      Serial.printf("  bond: %s\n", addr.toString().c_str());
    }
  }

  BLEServer server = BLE.createServer();
  if (!server) {
    Serial.println("ERROR: no se pudo crear el servidor BLE");
    return;
  }
  bleServer = server;

  server.onConnect([](BLEServer &srv, const BLEConnInfo &conn) {
    (void)srv;
    clientConnected = true;
    connectedAt = millis();
    peerHandle = conn.getHandle();
    Serial.printf("BLE conectado: %s (MTU %d)\n",
                  conn.getAddress().toString().c_str(), conn.getMTU());
  });

  server.onDisconnect([](BLEServer &srv, const BLEConnInfo &conn, uint8_t reason) {
    (void)conn;
    clientConnected = false;
    peerHandle = 0;

    // Corte inmediato: al desconectarse la app los motores se paran.
    portENTER_CRITICAL(&mux);
    lastPacket = 0;
    receivedThrottle = 0;
    receivedSteering = 0;
    portEXIT_CRITICAL(&mux);

    Serial.printf("BLE desconectado (motivo 0x%02X). Motores detenidos.\n", reason);
    BTStatus advStatus = srv.startAdvertising();
    if (advStatus) {
      Serial.println("Anuncio BLE reanudado.");
    } else {
      Serial.printf("ERROR al reanudar anuncio: %s\n", advStatus.toString());
    }
  });

  BLEService svc = server.createService(CTRL_SVC);
  if (!svc) {
    Serial.println("ERROR: no se pudo crear el servicio");
    return;
  }

  BLECharacteristic controlChr = svc.createCharacteristic(
      CTRL_CHR,
      BLEProperty::Write | BLEProperty::WriteNR,
      BLEPermission::WriteOpen);
  if (!controlChr) {
    Serial.println("ERROR: no se pudo crear la caracteristica de control");
    return;
  }
  controlChr.onWrite(onControlWrite);

  statusChr = svc.createCharacteristic(
      STATUS_CHR,
      BLEProperty::Read | BLEProperty::Notify,
      BLEPermission::ReadOpen);
  if (!statusChr) {
    Serial.println("ERROR: no se pudo crear la caracteristica de estado");
    return;
  }

  BTStatus status = server.start();
  if (!status) {
    Serial.printf("ERROR al iniciar servidor (%s)\n", status.toString());
    return;
  }

  BLEAdvertising adv = BLE.getAdvertising();
  adv.setName(DEVICE_NAME);
  // Sin UUID de servicio en el anuncio: paquete mas corto y compatible con
  // mas telefonos. La app filtra por nombre y descubre el servicio al conectar.
  status = adv.start();
  if (!status) {
    Serial.printf("ERROR al anunciar (%s)\n", status.toString());
    return;
  }

  Serial.println("Listo. Busca \"SUMO-C3\" desde la app.");
}

void loop() {
  int throttle;
  int steering;
  uint32_t packetTime;

  portENTER_CRITICAL(&mux);
  throttle = receivedThrottle;
  steering = receivedSteering;
  packetTime = lastPacket;
  portEXIT_CRITICAL(&mux);

  bool ok = (packetTime != 0) && ((uint32_t)(millis() - packetTime) <= TIMEOUT_MS);

  // Si alguien se conecta (p. ej. el emparejamiento de los ajustes del movil)
  // pero no envia datos de control en 8 s, se libera la conexion para que el
  // robot vuelva a anunciarse y la app pueda encontrarlo.
  if (clientConnected && packetTime == 0 &&
      (uint32_t)(millis() - connectedAt) > 8000) {
    Serial.println("BLE sin datos 8 s: liberando conexion");
    bleServer.disconnect(peerHandle);
    connectedAt = millis();
  }

  if (ok != signalOk) {
    signalOk = ok;
    if (ok) {
      Serial.println("Senal BLE RECIBIDA -> motores activos");
    } else {
      Serial.println("Senal BLE PERDIDA -> motores detenidos");
    }
  }

  if (!ok) {
    digitalWrite(STBY, LOW);
    stopMotors();
    setLED(false);
  } else {
    digitalWrite(STBY, HIGH);
    moveRobot(throttle, steering);
    setLED(true);
  }

  // Estado periodico por serie (diagnostico)
  if (millis() - lastStatus >= 3000) {
    lastStatus = millis();
    Serial.printf("BLE %s | senal %s | T=%d S=%d\n",
                  clientConnected ? "conectado" : "anunciando",
                  ok ? "OK" : "--", throttle, steering);
  }

  // Notifica el estado a la app (2 bytes: senal ok, reservado)
  static uint32_t lastNotify = 0;
  if (statusChr && statusChr.getSubscribedCount() > 0 &&
      millis() - lastNotify >= 200) {
    lastNotify = millis();
    uint8_t payload[2] = {(uint8_t)(ok ? 1 : 0), 0};
    statusChr.notify(payload, sizeof(payload));
  }

  delay(5);
}
