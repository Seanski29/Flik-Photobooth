#include <Arduino.h>

// ==========================================
// PIN DEFINITIONS
// ==========================================

// Bill Acceptor
const int PIN_BILL_ACCEPTOR = 2;

// Filter Indicator LEDs
const int LED_FILTER_1 = 3;
const int LED_FILTER_2 = 4;
const int LED_NORMAL   = 5;

// Arcade Button
const int PIN_BUTTON = 7;

// Existing LEDs
const int PIN_LED_ARCADE  = 8;
const int PIN_LED_GREEN   = 9;
const int PIN_LED_RED_SYS = 10;

// Filter Push Buttons
const int PIN_BUTTON_C = 11; // NORMAL
const int PIN_BUTTON_A = 12; // FILTER 1
const int PIN_BUTTON_B = 13; // FILTER 2


// ==========================================
// FINANCIAL SETTINGS
// ==========================================

const int phpPerPulse = 10;


// ==========================================
// STATE VARIABLES
// ==========================================

volatile int totalPulses = 0;

int currentBalance = 0;
int lastReportedBalance = -1;

bool isSessionActive = false;

String lastFilter = "NORMAL";


// ==========================================
// BUTTON DEBOUNCE
// ==========================================

unsigned long lastButtonTime = 0;
const unsigned long debounceDelay = 50;


// ==========================================
// FUNCTION DECLARATIONS
// ==========================================

void checkFilterState();
void updateFilterLEDs(String filter);
void pulseInterrupt();


// ==========================================
// SETUP
// ==========================================

void setup() {

  Serial.begin(115200);

  // Input Pins
  pinMode(PIN_BILL_ACCEPTOR, INPUT_PULLUP);
  pinMode(PIN_BUTTON, INPUT_PULLUP);

  // Filter Push Buttons
  pinMode(PIN_BUTTON_A, INPUT_PULLUP);
  pinMode(PIN_BUTTON_B, INPUT_PULLUP);
  pinMode(PIN_BUTTON_C, INPUT_PULLUP);

  // Filter Indicator LEDs
  pinMode(LED_FILTER_1, OUTPUT);
  pinMode(LED_FILTER_2, OUTPUT);
  pinMode(LED_NORMAL, OUTPUT);

  // Existing LED Outputs
  pinMode(PIN_LED_RED_SYS, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_ARCADE, OUTPUT);

  // Default Boot State
  digitalWrite(PIN_LED_RED_SYS, HIGH);
  digitalWrite(PIN_LED_ARCADE, LOW);
  digitalWrite(PIN_LED_GREEN, LOW);

  // Default Filter: NORMAL
  updateFilterLEDs("NORMAL");

  // Bill Acceptor Interrupt
  attachInterrupt(
    digitalPinToInterrupt(PIN_BILL_ACCEPTOR),
    pulseInterrupt,
    FALLING
  );

  Serial.println("SYSTEM_READY");

  // Report initial filter
  Serial.println("FILTER:NORMAL");
}


// ==========================================
// MAIN LOOP
// ==========================================

void loop() {

  // Check Filter Buttons
  checkFilterState();

  // Read Bill Acceptor Safely
  noInterrupts();
  int pulseCount = totalPulses;
  interrupts();

  // Calculate Balance
  currentBalance = pulseCount * phpPerPulse;

  // Report Balance Changes
  if (currentBalance != lastReportedBalance) {

    Serial.print("BALANCE:");
    Serial.println(currentBalance);

    lastReportedBalance = currentBalance;
  }

  // Arcade Button
  if (digitalRead(PIN_BUTTON) == LOW) {

    if (!isSessionActive) {
      Serial.println("BUTTON_CLICKED");
    }

    delay(500);
  }
}


// ==========================================
// FILTER BUTTON LOGIC
// ==========================================

void checkFilterState() {

  static bool previousA = HIGH;
  static bool previousB = HIGH;
  static bool previousC = HIGH;

  static bool stableA = HIGH;
  static bool stableB = HIGH;
  static bool stableC = HIGH;

  static unsigned long changeTimeA = 0;
  static unsigned long changeTimeB = 0;
  static unsigned long changeTimeC = 0;

  unsigned long now = millis();

  bool readingA = digitalRead(PIN_BUTTON_A);
  bool readingB = digitalRead(PIN_BUTTON_B);
  bool readingC = digitalRead(PIN_BUTTON_C);

  // Debounce FILTER 1
  if (readingA != previousA) {
    previousA = readingA;
    changeTimeA = now;
  }

  if (now - changeTimeA >= debounceDelay) {
    stableA = readingA;
  }

  // Debounce FILTER 2
  if (readingB != previousB) {
    previousB = readingB;
    changeTimeB = now;
  }

  if (now - changeTimeB >= debounceDelay) {
    stableB = readingB;
  }

  // Debounce NORMAL
  if (readingC != previousC) {
    previousC = readingC;
    changeTimeC = now;
  }

  if (now - changeTimeC >= debounceDelay) {
    stableC = readingC;
  }

  // Detect newly pressed buttons
  static bool handledA = false;
  static bool handledB = false;
  static bool handledC = false;

  bool pressedA = (stableA == LOW && !handledA);
  bool pressedB = (stableB == LOW && !handledB);
  bool pressedC = (stableC == LOW && !handledC);

  // Mark button press as handled
  if (stableA == HIGH) handledA = false;
  if (stableB == HIGH) handledB = false;
  if (stableC == HIGH) handledC = false;

  if (pressedA) handledA = true;
  if (pressedB) handledB = true;
  if (pressedC) handledC = true;

  String newFilter = lastFilter;

  // Only accept one button press at a time
  if (pressedA && !pressedB && !pressedC) {
    newFilter = "FILTER_1";
  }
  else if (pressedB && !pressedA && !pressedC) {
    newFilter = "FILTER_2";
  }
  else if (pressedC && !pressedA && !pressedB) {
    newFilter = "NORMAL";
  }
  else {
    return;
  }

  // Update only when selection changes
  if (newFilter != lastFilter) {

    lastFilter = newFilter;

    Serial.print("FILTER:");
    Serial.println(newFilter);

    updateFilterLEDs(newFilter);
  }
}


// ==========================================
// FILTER LED CONTROL
// ==========================================

void updateFilterLEDs(String filter) {

  // Turn all filter LEDs OFF first
  digitalWrite(LED_FILTER_1, LOW);
  digitalWrite(LED_FILTER_2, LOW);
  digitalWrite(LED_NORMAL, LOW);

  // Turn ON selected filter LED
  if (filter == "FILTER_1") {
    digitalWrite(LED_FILTER_1, HIGH);
  }
  else if (filter == "FILTER_2") {
    digitalWrite(LED_FILTER_2, HIGH);
  }
  else if (filter == "NORMAL") {
    digitalWrite(LED_NORMAL, HIGH);
  }
}


// ==========================================
// BILL ACCEPTOR INTERRUPT
// ==========================================

void pulseInterrupt() {

  static unsigned long lastPulseTime = 0;

  unsigned long currentTime = millis();

  if (currentTime - lastPulseTime > 50) {

    totalPulses++;

    lastPulseTime = currentTime;
  }
}


// ==========================================
// SERIAL COMMUNICATION
// ==========================================

void serialEvent() {

  while (Serial.available()) {

    String command = Serial.readStringUntil('\n');
    command.trim();

    // IDLE STATE
    if (command == "IDLE") {

      digitalWrite(PIN_LED_RED_SYS, HIGH);
      digitalWrite(PIN_LED_ARCADE, LOW);

      isSessionActive = false;
    }

    // READY TO START
    else if (command == "READY_TO_START") {

      digitalWrite(PIN_LED_RED_SYS, LOW);
      digitalWrite(PIN_LED_ARCADE, HIGH);
      digitalWrite(PIN_LED_GREEN, LOW);

      isSessionActive = false;
    }

    // SESSION START
    else if (command == "SESSION_START") {

      digitalWrite(PIN_LED_RED_SYS, LOW);
      digitalWrite(PIN_LED_ARCADE, LOW);
      digitalWrite(PIN_LED_GREEN, LOW);

      isSessionActive = true;
    }

    // RED LED CONTROL
    else if (command == "RED_ON") {

      digitalWrite(PIN_LED_RED_SYS, HIGH);
    }

    else if (command == "RED_OFF") {

      digitalWrite(PIN_LED_RED_SYS, LOW);
    }

    // PRINTING STATE
    else if (command == "PRINTING") {

      digitalWrite(PIN_LED_RED_SYS, LOW);
      digitalWrite(PIN_LED_ARCADE, HIGH);
      digitalWrite(PIN_LED_GREEN, HIGH);

      isSessionActive = false;
    }

    // GREEN LED CONTROL
    else if (command == "GREEN_ON") {

      digitalWrite(PIN_LED_GREEN, HIGH);
    }

    else if (command == "GREEN_OFF") {

      digitalWrite(PIN_LED_GREEN, LOW);
    }
  }
}