// CombGuard Gen 2 firmware: Adafruit ESP32 Feather V2 on the hand-built main board + sensor pod.
//
// Every 15 minutes (sleep mode) or every 30 seconds (test mode) it:
//   1. checks the battery and the solar panel,
//   2. switches the sensors on and reads the time from the DS3231 clock (set from the internet),
//   3. reads every sensor: brood probe, inside temperature + humidity (SHT45), CO2 (SCD-41),
//      outside temperature + humidity + pressure (BME280), hive weight (HX711), colony sound (pitch + loudness),
//   4. writes the reading to the microSD card (a daily CSV log + an upload queue),
//   5. connects to Wi-Fi and uploads everything in the queue to the website (oldest first),
//      and sets the clock from the internet once a day,
//   6. switches everything off and sleeps until the next quarter hour.
// If Wi-Fi is down, readings wait on the SD card and go up next time it works.
//
// Setup: copy config_example.h to config.h and fill it in. Libraries (Sketch > Include Library > Manage Libraries):
//   OneWire (Paul Stoffregen), DallasTemperature (Miles Burton), Adafruit BME280 Library (+ its dependencies).
// Board: Tools > Board > esp32 > "Adafruit Feather ESP32 V2". Serial Monitor at 115200 baud, "New Line".
//
// Test mode vs sleep mode: press the Feather's Reset button, then type  test  or  sleep  within 5 seconds.
// The choice is remembered. In test mode it never sleeps, prints every reading, and takes the commands
// listed by  help.

#include "config.h"          // your settings (copy config_example.h to config.h first)
#include "cg_hw.h"
#include "cg_rtc.h"
#include "cg_sensors.h"
#include "cg_power.h"
#include "cg_storage.h"
#include "cg_net.h"
#include "cg_portal.h"
#include "cg_check.h"
#include <esp_sleep.h>

// kept in the ESP32's low-power memory between sleeps (lost only if the power is cut)
RTC_DATA_ATTR uint32_t bootCount = 0;
RTC_DATA_ATTR float    prevBatV  = 0;
RTC_DATA_ATTR int      savedRssi = 0;

struct Reading {
  uint32_t epoch = 0; bool timeOk = false; uint32_t boot = 0;
  bool hasBrood = false, hasInside = false, hasCO2 = false, hasOut = false, hasWeight = false, hasBox = false;
  float broodC = NAN, insideC = NAN, insideRH = NAN, outC = NAN, outRH = NAN, pressure = NAN, weightKg = NAN, boxC = NAN;
  int co2 = 0;
  float batV = 0, solarV = 0; int batPct = 0; const char* charging = "";
  int rssi = 0;
  SoundResult snd = {};
};

const char* CSV_HEADER =
  "time_utc,time_ok,brood_c,inside_c,inside_rh,co2_ppm,outside_c,outside_rh,pressure_hpa,weight_kg,"
  "battery_v,battery_pct,solar_v,charging,box_c,sound_hz,sound_rms_mv,band100,band200,band300,band400,band500,wifi_rssi,boot";

String num(float v, bool ok, int decimals) { return (ok && !isnan(v)) ? String(v, decimals) : String("null"); }
String csvNum(float v, bool ok, int decimals) { return (ok && !isnan(v)) ? String(v, decimals) : String(""); }

String toJson(const Reading& r) {
  String j = "{";
  j += "\"hive_id\":\"" + settings.hiveId + "\",";
  j += "\"recorded_at\":" + (r.timeOk ? "\"" + isoTime(r.epoch) + "\"" : String("null"));
  j += ",\"time_ok\":" + String(r.timeOk ? "true" : "false");
  j += ",\"brood_temp_c\":" + num(r.broodC, r.hasBrood, 2);
  j += ",\"inside_temp_c\":" + num(r.insideC, r.hasInside, 2);
  j += ",\"inside_rh\":" + num(r.insideRH, r.hasInside, 1);
  j += ",\"co2_ppm\":" + (r.hasCO2 ? String(r.co2) : String("null"));
  j += ",\"outside_temp_c\":" + num(r.outC, r.hasOut, 2);
  j += ",\"outside_rh\":" + num(r.outRH, r.hasOut, 1);
  j += ",\"pressure_hpa\":" + num(r.pressure, r.hasOut, 1);
  j += ",\"weight_kg\":" + num(r.weightKg, r.hasWeight, 2);
  j += ",\"battery_v\":" + String(r.batV, 3);
  j += ",\"battery_pct\":" + String(r.batPct);
  j += ",\"solar_v\":" + String(r.solarV, 2);
  j += ",\"charging\":\"" + String(r.charging) + "\"";
  j += ",\"box_temp_c\":" + num(r.boxC, r.hasBox, 2);
  j += ",\"sound_hz\":" + num(r.snd.peakHz, r.snd.ok, 1);
  j += ",\"sound_level\":" + num(r.snd.rmsMv, r.snd.ok, 1);   // loudness, mV RMS
  j += ",\"sound_bands_db\":";
  if (r.snd.ok) { j += "["; for (int k = 0; k < 5; k++) { if (k) j += ","; j += String(r.snd.bandDb[k], 1); } j += "]"; }
  else j += "null";
  j += ",\"wifi_rssi\":" + (r.rssi ? String(r.rssi) : String("null"));
  j += ",\"boot\":" + String(r.boot);
  j += "}";
  return j;
}

String toCsv(const Reading& r) {
  String c = (r.timeOk ? isoTime(r.epoch) : String("")) + "," + (r.timeOk ? "1" : "0");
  c += "," + csvNum(r.broodC, r.hasBrood, 2) + "," + csvNum(r.insideC, r.hasInside, 2) + "," + csvNum(r.insideRH, r.hasInside, 1);
  c += "," + (r.hasCO2 ? String(r.co2) : String(""));
  c += "," + csvNum(r.outC, r.hasOut, 2) + "," + csvNum(r.outRH, r.hasOut, 1) + "," + csvNum(r.pressure, r.hasOut, 1);
  c += "," + csvNum(r.weightKg, r.hasWeight, 2);
  c += "," + String(r.batV, 3) + "," + String(r.batPct) + "," + String(r.solarV, 2) + "," + String(r.charging);
  c += "," + csvNum(r.boxC, r.hasBox, 2);
  c += "," + csvNum(r.snd.peakHz, r.snd.ok, 1) + "," + csvNum(r.snd.rmsMv, r.snd.ok, 1);
  for (int k = 0; k < 5; k++) c += "," + csvNum(r.snd.bandDb[k], r.snd.ok, 1);
  c += "," + (r.rssi ? String(r.rssi) : String("")) + "," + String(r.boot);
  return c;
}

void printReading(const Reading& r) {
  auto line = [](const char* name, bool ok, const String& v) { Serial.printf("  %-22s %s\n", name, ok ? v.c_str() : "-- not read --"); };
  Serial.println("------------------------------------------------------------");
  Serial.printf("  %-22s %s%s\n", "Time (UTC)", r.timeOk ? isoTime(r.epoch).c_str() : "unknown", r.timeOk ? "" : "  (clock not set: needs Wi-Fi once)");
  line("Brood temperature", r.hasBrood, String(r.broodC, 2) + " C  (" + String(r.broodC * 9 / 5 + 32, 1) + " F)");
  line("Inside temp / RH", r.hasInside, String(r.insideC, 2) + " C   " + String(r.insideRH, 1) + " %");
  line("CO2", r.hasCO2, String(r.co2) + " ppm");
  line("Outside temp / RH", r.hasOut, String(r.outC, 2) + " C   " + String(r.outRH, 1) + " %   " + String(r.pressure, 1) + " hPa");
  line("Hive weight", r.hasWeight, String(r.weightKg, 2) + " kg  (" + String(r.weightKg * 2.20462f, 2) + " lb)");
  if (!r.hasWeight && settings.scaleFactor == 0) Serial.println("    (scale not calibrated yet: use  tare  then  cal <grams>)");
  line("Sound", r.snd.ok, String(r.snd.peakHz, 1) + " Hz peak,  " + String(r.snd.rmsMv, 1) + " mV loudness");
  Serial.printf("  %-22s %.3f V  (about %d %%)\n", "Battery", r.batV, r.batPct);
  Serial.printf("  %-22s %.2f V  -> %s\n", "Solar panel", r.solarV, r.charging);
  line("Electronics box", r.hasBox, String(r.boxC, 1) + " C" + (r.boxC > 45 ? "  WARNING: over 45 C" : ""));
}

// ---------------------------------------------------------------- clock
// needs Wi-Fi up and the sensors on. Returns true if the clock was set.
bool syncClock(bool verbose) {
  uint32_t t = ntpTime();
  if (!t) { if (verbose) Serial.println("  Internet time: no answer"); return false; }
  uint32_t before; bool had = rtcRead(before);
  if (!rtcSet(t)) { if (verbose) Serial.println("  Internet time OK but the DS3231 didn't take it"); return false; }
  setSystemTime(t);
  long drift = had ? (long)before - (long)t : 0;
  float days = had && settings.lastNtpSync ? (t - settings.lastNtpSync) / 86400.0f : 0;
  settings.lastNtpSync = t; saveSettings();
  if (verbose) {
    if (had) Serial.printf("  Clock set from the internet. It was off by %ld s%s\n", drift,
                           days > 0.5f ? (String(" after ") + String(days, 1) + " days").c_str() : "");
    else     Serial.println("  Clock set from the internet (it wasn't set before).");
  }
  sdLogLine("/clock_sync.csv", isoTime(t) + "," + (had ? String(drift) : String("unset")) + "," + String(days, 2));
  return true;
}

// ---------------------------------------------------------------- upload
// Is this answer from the Worker a problem with the device's settings (stop and retry later) rather
// than with one reading (set that reading aside and carry on)?
bool settingsProblem(int code, const String& answer, bool verbose) {
  if (code == 401) {
    if (verbose) {
      if (settings.deviceToken.length()) Serial.println("  Website said Unauthorized: this hive was removed from the account. Pair again with  pair <code>  (new code from My Hives).");
      else Serial.println("  Website said Unauthorized: not paired yet. Get a code from combguard.com > My Hives > Add a hive, then type  pair <code>");
    }
    return true;
  }
  if (code == 400 && answer.indexOf("hive") >= 0) { if (verbose) Serial.printf("  Website doesn't know hive \"%s\": fix the Hive ID (phone setup or config.h).\n", settings.hiveId.c_str()); return true; }
  if (code == 404 && verbose) Serial.println("  Website said Not found: check API_URL in config.h (should end in /readings).");
  return code != 400;   // only a plain 400 means "this one reading is bad"; anything else: stop and try again next time
}

// sends the SD queue one reading at a time, oldest first (the Worker takes one per request);
// removes what the website accepted. Up to 60 per wake so a long Wi-Fi outage catches up within a few hours.
bool uploadQueue(bool verbose) {
  size_t pos = 0, done = 0; int sent = 0, setAside = 0; bool ok = true;
  String line, answer;
  while (sent + setAside < 60) {
    size_t p = pos;
    if (!sdQueueNext(p, line)) break;
    int code = postReading(line, answer);
    if (code >= 200 && code < 300) sent++;
    else if (settingsProblem(code, answer, verbose)) {
      ok = false;
      if (verbose && code != 401 && code != 400) Serial.printf("  Upload failed (HTTP %d). Readings stay on the SD card for next time.\n", code);
      break;
    } else {                                   // the Worker rejected this one reading: keep it in a separate file, move on
      sdLogLine("/rejected.jsonl", line);
      setAside++;
      if (verbose) Serial.printf("  One reading was rejected (HTTP %d: %s); kept in rejected.jsonl\n", code, answer.c_str());
    }
    pos = p; done = p;
  }
  sdQueueDropBefore(done);
  if (verbose && sent) Serial.printf("  Uploaded %d reading%s. Still waiting on the card: %d\n", sent, sent == 1 ? "" : "s", sdQueueCount());
  return ok;
}

// ---------------------------------------------------------------- one full reading
// returns true if it reached the website
bool runCycle(bool verbose, bool keepWifi) {
  Reading r;
  r.boot = bootCount;

  // battery first, before anything draws current
  r.batV = readBatteryV();
  r.solarV = readSolarV();
  r.batPct = batteryPercent(r.batV);
  r.charging = chargingState(r.solarV, r.batV, prevBatV);
  prevBatV = r.batV;
  bool batteryKnown = r.batV > 2.5f;                       // below this the monitor isn't seeing a battery
  bool wantWifi = !batteryKnown || r.batV >= BATTERY_SKIP_WIFI_V || settings.testMode;
  if (verbose && batteryKnown && !wantWifi) Serial.println("  Battery low: saving to the SD card only, no Wi-Fi this time.");

  sensorsOn();
  delay(1200);                                             // the SCD-41 needs up to 1 s after power-up
  Wire.begin(); Wire.setTimeOut(50);
  bool haveSd = sdBegin();
  if (verbose && !haveSd) Serial.println("  microSD card not found: check the card and M3");

  // time
  bool timeOk = rtcRead(r.epoch);
  bool wifiUp = false;
  bool needSync = !timeOk || (r.epoch - settings.lastNtpSync > (uint32_t)NTP_RESYNC_HOURS * 3600UL);
  if (!timeOk && wantWifi) {                               // clock not set: get the time BEFORE measuring
    wifiUp = wifiConnect();
    if (wifiUp && syncClock(verbose)) { timeOk = rtcRead(r.epoch); needSync = false; }
  }
  r.timeOk = timeOk;
  if (timeOk) setSystemTime(r.epoch);

  // sensors (quiet ones first: the CO2 sensor's lamp makes small power spikes)
  r.hasOut    = readBME280(r.outC, r.outRH, r.pressure);
  r.hasInside = readSHT45(r.insideC, r.insideRH);
  bool probeStarted = startBroodProbe();
  r.hasWeight = readWeightKg(r.weightKg);                  // about 2.5 s
  r.snd       = readSound();                               // about 2 s
  if (probeStarted) r.hasBrood = readBroodProbe(r.broodC);
  if (scdPrepare(r.hasOut ? r.pressure : 0) && scdStartSingleShot()) {
    delay(5000);
    int first; scdReadMeasurement(first);                  // the first reading after power-up is thrown away
    if (scdStartSingleShot()) { delay(5000); r.hasCO2 = scdReadMeasurement(r.co2); }
  }
  r.hasBox = rtcTemp(r.boxC);
  r.rssi = savedRssi;

  // save to the card
  String json = toJson(r);
  bool queued = sdQueueAdd(json);
  sdAppendCsv(timeOk ? dateStr(r.epoch) : String("unknown-time"), CSV_HEADER, toCsv(r));
  if (verbose) printReading(r);

  // upload
  bool uploaded = false;
  if (wantWifi) {
    if (!wifiUp) wifiUp = wifiConnect();
    if (wifiUp) {
      savedRssi = lastRssi;
      if (verbose) Serial.printf("  Wi-Fi connected (%d dBm)\n", lastRssi);
      if (needSync) syncClock(verbose);
      if (queued) uploaded = uploadQueue(verbose);
      else { String answer; int code = postReading(json, answer); uploaded = code >= 200 && code < 300;
             if (!uploaded) settingsProblem(code, answer, verbose);
             if (verbose) Serial.printf("  Uploaded straight away (no SD card): %s (HTTP %d)\n", uploaded ? "OK" : "failed", code); }
    } else if (verbose) Serial.println("  Wi-Fi not available: reading saved on the SD card for later.");
  }
  if (!keepWifi) wifiOff();

  sdEnd();
  Wire.end();
  sensorsOff();
  return uploaded;
}

// ---------------------------------------------------------------- sleep
void goToSleep(uint32_t seconds) {
  Serial.printf("Sleeping %lu s. (Press Reset, then type  test  within 5 s, to stay awake.)\n", (unsigned long)seconds);
  Serial.flush();
  sensorsOff();
  digitalWrite(PIN_LED, LOW);
#ifdef NEOPIXEL_I2C_POWER
  pinMode(NEOPIXEL_I2C_POWER, OUTPUT); digitalWrite(NEOPIXEL_I2C_POWER, LOW);   // Feather's own NeoPixel + STEMMA port off
#endif
  esp_sleep_enable_timer_wakeup((uint64_t)seconds * 1000000ULL);
  esp_deep_sleep_start();
}

// seconds until the next whole interval (:00, :15, :30, :45 for 15 minutes)
uint32_t nextWake(uint32_t intervalSec) {
  time_t now = time(nullptr);
  if (now < 1735689600) return intervalSec;                // no real time: just wait one interval
  uint32_t s = intervalSec - (uint32_t)(now % intervalSec);
  return s < 60 ? s + intervalSec : s;
}

// ---------------------------------------------------------------- commands (Serial Monitor)
void printHelp() {
  Serial.println(
    "\nCommands:\n"
    "  test               stay awake, a reading every 30 s (remembered)\n"
    "  sleep              normal mode: a reading every 15 min, deep sleep in between (remembered)\n"
    "  read               take a reading now\n"
    "  interval <sec>     test-mode reading interval\n"
    "  status             battery, solar, mode, calibration\n"
    "  time               show the clock      sync   set it from the internet now\n"
    "  queue              how many readings are waiting on the SD card    upload   send them now\n"
    "  tare               zero the scale (nothing on it)\n"
    "  cal <grams>        calibrate the scale with a known weight on it, e.g.  cal 5000\n"
    "  weight             read the scale now\n"
    "  broodcal <C>       correct the brood probe: put it in water next to a reference thermometer, type its reading\n"
    "  co2cal [ppm]       CO2 calibration OUTDOORS in fresh air (takes 3 min, default 420 ppm)\n"
    "  check              test the scale and the microSD card, and say what's wrong\n"
    "  scalech a / b      read the load cell on HX711 channel A (A+/A-) or B (B+/B-)\n"
    "  scalewatch         raw scale number twice a second for 20 s (press on the load cell)\n"
    "  power on / off     keep the sensor power on for multimeter checks (readings pause)\n"
    "  wifisetup          open the phone setup hotspot to choose a Wi-Fi network\n"
    "  pair <code>        link to your account with the code from combguard.com > My Hives > Add a hive\n"
    "  unpair             forget the account link (the team's shared DEVICE_KEY is used again)\n"
    "  mac                this device's Wi-Fi address (school IT may ask for it)\n"
    "  hive <id>          set the Hive ID by hand (only for the shared DEVICE_KEY; pairing sets it)\n"
    "  help               this list\n");
}

void handleCommand(String cmd) {
  cmd.trim(); cmd.toLowerCase();
  if (!cmd.length()) return;
  String arg = cmd.indexOf(' ') > 0 ? cmd.substring(cmd.indexOf(' ') + 1) : String("");
  if (cmd == "help") printHelp();
  else if (cmd == "test")  { settings.testMode = true;  saveSettings(); Serial.println("Test mode: staying awake."); }
  else if (cmd == "sleep") { settings.testMode = false; saveSettings(); Serial.println("Sleep mode: restarting..."); delay(200); ESP.restart(); }
  else if (cmd == "read")  runCycle(true, settings.testMode);
  else if (cmd.startsWith("interval")) {
    int s = arg.toInt(); if (s >= 10) { settings.testInterval = s; saveSettings(); }
    Serial.printf("Test interval: %u s\n", settings.testInterval);
  }
  else if (cmd == "status") {
    float b = readBatteryV(), s = readSolarV();
    Serial.printf("Battery %.3f V (about %d %%), solar %.2f V -> %s\n", b, batteryPercent(b), s, chargingState(s, b, prevBatV));
    Serial.printf("Mode: %s, test interval %u s, sleep interval %d min\n", settings.testMode ? "test" : "sleep", settings.testInterval, READ_INTERVAL_MIN);
    Serial.printf("Scale: channel %c, offset %ld, %.3f counts/g%s\n", settings.scaleChannel, settings.scaleOffset, settings.scaleFactor, settings.scaleFactor == 0 ? " (not calibrated)" : "");
    Serial.printf("Brood probe correction: %+.2f C\n", settings.broodOffset);
    Serial.printf("Last internet time sync: %s\n", settings.lastNtpSync ? isoTime(settings.lastNtpSync).c_str() : "never");
    Serial.printf("Wi-Fi: %s\n", settings.wifiSsid.length() ? settings.wifiSsid.c_str() : (strlen(WIFI_SSID) ? WIFI_SSID : "not set up (type  wifisetup)"));
    Serial.printf("Firmware %s, hive %s\n", FW_VERSION, settings.hiveId.c_str());
    Serial.printf("Account: %s   Wi-Fi address (MAC): %s%s\n", settings.deviceToken.length() ? "paired" : "not paired (uses the shared DEVICE_KEY)",
                  macString().c_str(), settings.wifiUser.length() ? "   school/work Wi-Fi login" : "");
  }
  else if (cmd == "time" || cmd == "sync") {
    sensorsOn(); delay(300); Wire.begin();
    if (cmd == "sync") { sdBegin(); if (wifiConnect()) syncClock(true); else Serial.println("Wi-Fi not available"); sdEnd(); }
    uint32_t e = 0; bool ok = rtcRead(e); float bc;
    Serial.printf("Clock: %s%s\n", isoTime(e).c_str(), ok ? "  (good)" : "  (NOT set: type  sync  with Wi-Fi available)");
    if (rtcTemp(bc)) Serial.printf("Electronics box temperature: %.2f C\n", bc);
    Wire.end(); sensorsOff();
  }
  else if (cmd == "queue" || cmd == "upload") {
    sensorsOn(); delay(300);
    if (!sdBegin()) Serial.println("microSD card not found");
    else {
      Serial.printf("Readings waiting on the SD card: %d\n", sdQueueCount());
      if (cmd == "upload") { if (wifiConnect()) uploadQueue(true); else Serial.println("Wi-Fi not available"); if (!settings.testMode) wifiOff(); }
    }
    sdEnd(); sensorsOff();
  }
  else if (cmd == "tare" || cmd == "weight" || cmd.startsWith("cal")) {
    sensorsOn(); delay(1200);
    long raw, jit;
    if (!hxAverage(raw, &jit)) Serial.println("Scale not answering, or maxed out (load cell not connected?)");
    else if (cmd == "tare") {
      settings.scaleOffset = raw; saveSettings();
      Serial.printf("Scale zeroed (raw %ld). Now put a known weight on and type  cal <grams>\n", raw);
    } else if (cmd == "weight") {
      Serial.printf("Raw %ld (jitter %ld)", raw, jit);
      if (settings.scaleFactor != 0) Serial.printf("  ->  %.3f kg", (raw - settings.scaleOffset) / settings.scaleFactor / 1000.0f);
      Serial.println();
    } else {
      float g = arg.toFloat();
      if (g <= 0) Serial.println("Type the weight in grams, e.g.  cal 5000");
      else {
        settings.scaleFactor = (raw - settings.scaleOffset) / g; saveSettings();
        Serial.printf("Scale calibrated: %.3f counts per gram (saved). Check: %.3f kg\n", settings.scaleFactor, g / 1000.0f);
        if (fabsf(settings.scaleFactor) < 1) Serial.println("  That's very small: did you  tare  first, with nothing on the scale?");
      }
    }
    sensorsOff();
  }
  else if (cmd.startsWith("broodcal")) {
    float ref = arg.toFloat(); float raw;
    if (!arg.length()) Serial.println("Type the reference thermometer's reading, e.g.  broodcal 35.2");
    else if (!startBroodProbe()) Serial.println("Brood probe not found");
    else { delay(800);
      if (readBroodProbe(raw, false)) {
        settings.broodOffset = ref - raw; saveSettings();
        Serial.printf("Probe read %.3f C, reference %.2f C: correction %+.3f C saved.\n", raw, ref, settings.broodOffset);
      } else Serial.println("Probe reading failed");
    }
  }
  else if (cmd == "wifisetup") runSetupPortal();
  else if (cmd.startsWith("pair ")) {
    String code = cmd.substring(5); String msg;
    if (wifiConnect()) { bool ok = pairDevice(code, msg); Serial.println(msg); if (ok) Serial.printf("Hive ID: %s\n", settings.hiveId.c_str()); }
    else Serial.println("Wi-Fi not available: set it up first (wifisetup)");
    if (!settings.testMode) wifiOff();
  }
  else if (cmd == "unpair") { settings.deviceToken = ""; saveSettings(); Serial.println("Account link removed."); }
  else if (cmd == "mac") Serial.printf("Wi-Fi address (MAC): %s\n", macString().c_str());
  else if (cmd.startsWith("hive")) {
    if (arg.length()) { settings.hiveId = arg; saveSettings(); }
    Serial.printf("Hive ID: %s\n", settings.hiveId.c_str());
  }
  else if (cmd == "scalech a" || cmd == "scalech b") {
    char ch = (cmd == "scalech b") ? 'B' : 'A';
    if (ch != settings.scaleChannel) { settings.scaleChannel = ch; settings.scaleFactor = 0; saveSettings(); }
    Serial.printf("Scale now reads channel %c (%s). Calibration cleared: run  tare  then  cal <grams>.\n",
                  ch, ch == 'B' ? "green to B+, white to B-" : "green to A+, white to A-");
  }
  else if (cmd == "check") {
    sensorsOn(); delay(300);
    checkScale();
    checkSd();
    sensorsOffUnlessHeld();
    Serial.println();
  }
  else if (cmd == "scalewatch") { sensorsOn(); scaleWatch(); sensorsOffUnlessHeld(); }
  else if (cmd == "power on") {
    sensorsOn(); powerHeld = true;
    pinMode(PIN_HX_SCK, OUTPUT); digitalWrite(PIN_HX_SCK, LOW);   // SCK high would switch the HX711 off
    Serial.println("Sensor power ON and held. Test-mode readings are paused. Measure now; type  power off  when done.");
  }
  else if (cmd == "power off") { powerHeld = false; sensorsOff(); Serial.println("Sensor power off. Readings carry on."); }
  else if (cmd.startsWith("co2cal")) {
    int ppm = arg.length() ? arg.toInt() : 420;
    sensorsOn(); delay(1200); Wire.begin(); Wire.setTimeOut(50);
    if (!scdForcedRecalibration(ppm, Serial)) Serial.println("CO2 calibration failed");
    Wire.end(); sensorsOff();
  }
  else Serial.println("Unknown command. Type  help");
}

// ---------------------------------------------------------------- start
uint32_t nextRunMs = 0;

void setup() {
  Serial.begin(115200);
  bootCount++;
  pinMode(PIN_SENS_EN, OUTPUT); digitalWrite(PIN_SENS_EN, HIGH);   // sensors off
  pinMode(PIN_HX_SCK, OUTPUT);  digitalWrite(PIN_HX_SCK, LOW);
  pinMode(PIN_LED, OUTPUT);     digitalWrite(PIN_LED, LOW);
  setenv("TZ", "UTC0", 1); tzset();
  loadSettings(START_IN_TEST_MODE);

  bool timerWake = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER;
  if (!timerWake) {
    // powered on or Reset pressed: someone may be at the computer, give them 5 s to pick a mode
    delay(800);
    Serial.printf("\nCombGuard firmware %s  (hive %s)\nMode: %s.  Type  test  or  sleep  in the next 5 s to change it,  help  for commands.\n",
                  FW_VERSION, settings.hiveId.c_str(), settings.testMode ? "TEST (stays awake)" : "SLEEP (reading every 15 min)");
    // pressing Reset twice (the second time within these 5 s) opens phone Wi-Fi setup
    Preferences pr; pr.begin("cgboot", false);
    bool secondPress = pr.getBool("arm", false);
    pr.putBool("arm", true); pr.end();
    if (secondPress) { pr.begin("cgboot", false); pr.putBool("arm", false); pr.end(); runSetupPortal(); }
    if (!wifiConfigured()) {
      Serial.println("No Wi-Fi set up yet: opening phone setup.");
      pr.begin("cgboot", false); pr.putBool("arm", false); pr.end();
      runSetupPortal();
    }
    Serial.println("(Press Reset again now to set up Wi-Fi from a phone.)");
    ledBlink(2);
    uint32_t t0 = millis();
    while (millis() - t0 < 5000) {
      if (Serial.available()) { handleCommand(Serial.readStringUntil('\n')); t0 = millis(); }
      delay(20);
    }
    pr.begin("cgboot", false); pr.putBool("arm", false); pr.end();
  }

  if (!settings.testMode) {
    ledBlink(1, 20, 0);                                    // one short flash per wake-up
    float b = readBatteryV();
    if (b > 2.5f && b < BATTERY_REST_V) {
      Serial.printf("Battery very low (%.2f V): resting 6 hours to let the sun charge it.\n", b);
      goToSleep(6 * 3600);
    }
    bool ok = runCycle(!timerWake, false);
    if (!ok) ledBlink(3, 20, 80);                          // three quick flashes: didn't reach the website this time
    uint32_t interval = (b > 2.5f && b < BATTERY_SLOW_V) ? 3600 : READ_INTERVAL_MIN * 60;
    goToSleep(nextWake(interval));
  }
  Serial.printf("TEST MODE: a reading every %u s. Type  help  for commands,  sleep  to go back to normal.\n", settings.testInterval);
}

void loop() {
  if (Serial.available()) handleCommand(Serial.readStringUntil('\n'));
  if (!powerHeld && (int32_t)(millis() - nextRunMs) >= 0) {
    ledBlink(1);
    runCycle(true, true);                                  // test mode keeps Wi-Fi connected between readings
    nextRunMs = millis() + settings.testInterval * 1000UL;
  }
  delay(20);
}
