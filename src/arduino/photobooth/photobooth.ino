#include <Arduino.h>
#include <limits.h>

const uint8_t PIN_BILL_ACCEPTOR = 2;
const uint8_t PIN_RED_BUTTON = 7;
const uint8_t PIN_LED_ARCADE = 8;
const uint8_t PIN_LED_GREEN = 9;
const uint8_t PIN_LED_RED_SYS = 10;
const uint8_t PIN_FILTER_1 = 12;
const uint8_t PIN_FILTER_2 = 13;
const uint8_t PIN_FILTER_3 = 22;

const uint8_t PHP_PER_PULSE = 10;
const unsigned long BUTTON_DEBOUNCE_MS = 35;
const unsigned long BILL_DEBOUNCE_US = 50000;

volatile unsigned long totalBillPulses = 0;
volatile unsigned long pendingBillPulses = 0;
volatile unsigned long lastBillPulseMicros = 0;

unsigned long lastReportedBalance = ULONG_MAX;
bool isSessionActive = false;
String incomingCommand;

struct DebouncedButton {
  uint8_t pin;
  const char *command;
  bool rawState;
  bool stableState;
  unsigned long lastChange;
};

DebouncedButton filterButtons[] = {
  { PIN_FILTER_1, "FILTER_1", HIGH, HIGH, 0 },
  { PIN_FILTER_2, "FILTER_2", HIGH, HIGH, 0 },
  { PIN_FILTER_3, "FILTER_3", HIGH, HIGH, 0 }
};
DebouncedButton redButton = { PIN_RED_BUTTON, "RED_BUTTON", HIGH, HIGH, 0 };

void billPulseInterrupt() {
  const unsigned long now = micros();
  if (now - lastBillPulseMicros >= BILL_DEBOUNCE_US) {
    totalBillPulses++;
    pendingBillPulses++;
    lastBillPulseMicros = now;
  }
}

void checkButton(DebouncedButton &button, bool allowDuringSession) {
  const unsigned long now = millis();
  const bool rawState = digitalRead(button.pin);

  if (rawState != button.rawState) {
    button.rawState = rawState;
    button.lastChange = now;
  }

  if (rawState != button.stableState && now - button.lastChange >= BUTTON_DEBOUNCE_MS) {
    button.stableState = rawState;
    if (rawState == LOW && (allowDuringSession || !isSessionActive)) {
      Serial.println(button.command);
    }
  }
}

void handleCommand(const String &command) {
  if (command == "IDLE") {
    digitalWrite(PIN_LED_RED_SYS, HIGH);
    digitalWrite(PIN_LED_ARCADE, LOW);
    digitalWrite(PIN_LED_GREEN, LOW);
    isSessionActive = false;
  } else if (command == "READY_TO_START") {
    digitalWrite(PIN_LED_RED_SYS, LOW);
    digitalWrite(PIN_LED_ARCADE, HIGH);
    digitalWrite(PIN_LED_GREEN, LOW);
    isSessionActive = false;
  } else if (command == "SESSION_START") {
    digitalWrite(PIN_LED_RED_SYS, LOW);
    digitalWrite(PIN_LED_ARCADE, LOW);
    digitalWrite(PIN_LED_GREEN, LOW);
    isSessionActive = true;
  } else if (command == "SESSION_COMPLETE") {
    digitalWrite(PIN_LED_RED_SYS, HIGH);
    digitalWrite(PIN_LED_ARCADE, LOW);
    digitalWrite(PIN_LED_GREEN, LOW);
    isSessionActive = false;
  } else if (command == "PRINTING") {
    digitalWrite(PIN_LED_RED_SYS, LOW);
    digitalWrite(PIN_LED_ARCADE, HIGH);
    digitalWrite(PIN_LED_GREEN, HIGH);
    isSessionActive = false;
  } else if (command == "RED_ON") {
    digitalWrite(PIN_LED_RED_SYS, HIGH);
  } else if (command == "RED_OFF") {
    digitalWrite(PIN_LED_RED_SYS, LOW);
  } else if (command == "GREEN_ON") {
    digitalWrite(PIN_LED_GREEN, HIGH);
  } else if (command == "GREEN_OFF") {
    digitalWrite(PIN_LED_GREEN, LOW);
  }
}

void readSerialCommands() {
  while (Serial.available()) {
    const char incoming = static_cast<char>(Serial.read());
    if (incoming == '\n') {
      incomingCommand.trim();
      handleCommand(incomingCommand);
      incomingCommand = "";
    } else if (incoming != '\r' && incomingCommand.length() < 40) {
      incomingCommand += incoming;
    }
  }
}

void reportBillPulses() {
  noInterrupts();
  const unsigned long newPulses = pendingBillPulses;
  const unsigned long pulseTotal = totalBillPulses;
  pendingBillPulses = 0;
  interrupts();

  for (unsigned long i = 0; i < newPulses; i++) {
    Serial.println("BILL_INSERTED");
  }

  const unsigned long balance = pulseTotal * PHP_PER_PULSE;
  if (balance != lastReportedBalance) {
    Serial.print("BALANCE:");
    Serial.println(balance);
    lastReportedBalance = balance;
  }
}

void setup() {
  Serial.begin(115200);

  pinMode(PIN_BILL_ACCEPTOR, INPUT_PULLUP);
  pinMode(PIN_RED_BUTTON, INPUT_PULLUP);
  pinMode(PIN_FILTER_1, INPUT_PULLUP);
  pinMode(PIN_FILTER_2, INPUT_PULLUP);
  pinMode(PIN_FILTER_3, INPUT_PULLUP);

  pinMode(PIN_LED_ARCADE, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_RED_SYS, OUTPUT);
  digitalWrite(PIN_LED_RED_SYS, HIGH);
  digitalWrite(PIN_LED_ARCADE, LOW);
  digitalWrite(PIN_LED_GREEN, LOW);

  for (DebouncedButton &button : filterButtons) {
    button.rawState = digitalRead(button.pin);
    button.stableState = button.rawState;
  }
  redButton.rawState = digitalRead(redButton.pin);
  redButton.stableState = redButton.rawState;

  lastBillPulseMicros = micros() - BILL_DEBOUNCE_US;
  attachInterrupt(digitalPinToInterrupt(PIN_BILL_ACCEPTOR), billPulseInterrupt, FALLING);
  Serial.println("SYSTEM_READY");
}

void loop() {
  readSerialCommands();
  reportBillPulses();

  checkButton(redButton, false);
  for (DebouncedButton &button : filterButtons) {
    checkButton(button, true);
  }
}
