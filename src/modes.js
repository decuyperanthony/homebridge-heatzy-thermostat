// Fil-pilote modes as used by the Heatzy (Gizwits) cloud API.
//
// Reading: /app/devdata/{did}/latest returns attr.mode as a string
// ("cft", "eco", "fro", "stop", and on 6-order modules "cft1" / "cft2").
// Writing: /app/control/{did} takes the same strings, and the mode must be the
// only attribute of the write. Checked on real Pilote_Soc modules on 24/11/2026:
// {mode: "eco"} switched the radiator within 4 s, while {mode: "eco",
// timer_switch: 0} and {mode: 1, timer_switch: 0} were answered 200 but ignored.
// hass-heatzy (cyr-ius) also writes strings for Pilote V2/V3 (Pilote_Soc).

export const Mode = Object.freeze({
  COMFORT: 'comfort',
  COMFORT_MINUS_1: 'comfort-1',
  COMFORT_MINUS_2: 'comfort-2',
  ECO: 'eco',
  FROST: 'frost',
  OFF: 'off',
});

const FROM_API = {
  cft: Mode.COMFORT,
  cft1: Mode.COMFORT_MINUS_1,
  cft2: Mode.COMFORT_MINUS_2,
  eco: Mode.ECO,
  fro: Mode.FROST,
  stop: Mode.OFF,
  // Some firmwares answer with the numeric value instead of the string.
  0: Mode.COMFORT,
  1: Mode.ECO,
  2: Mode.FROST,
  3: Mode.OFF,
  4: Mode.COMFORT_MINUS_1,
  5: Mode.COMFORT_MINUS_2,
};

const TO_API = {
  [Mode.COMFORT]: 'cft',
  [Mode.ECO]: 'eco',
  [Mode.FROST]: 'fro',
  [Mode.OFF]: 'stop',
  [Mode.COMFORT_MINUS_1]: 'cft1',
  [Mode.COMFORT_MINUS_2]: 'cft2',
};

/** Converts attr.mode from the API to a Mode, or null when unknown. */
export function modeFromApi(value) {
  if (value === undefined || value === null) {
    return null;
  }
  return FROM_API[String(value)] ?? null;
}

/** Converts a Mode to the string expected by /app/control. */
export function modeToApi(mode) {
  const value = TO_API[mode];
  if (value === undefined) {
    throw new Error(`Unknown mode: ${mode}`);
  }
  return value;
}

// HomeKit Thermostat values (same numbers as HAP's enums, kept here so the
// logic can be tested without Homebridge).
export const HK = Object.freeze({ OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 });

/** CurrentHeatingCoolingState for a mode: Confort* = HEAT, Eco = COOL, else OFF. */
export function currentStateForMode(mode) {
  switch (mode) {
    case Mode.COMFORT:
    case Mode.COMFORT_MINUS_1:
    case Mode.COMFORT_MINUS_2:
      return HK.HEAT;
    case Mode.ECO:
      return HK.COOL;
    default:
      return HK.OFF;
  }
}

/** TargetHeatingCoolingState: AUTO when the Heatzy programme is running. */
export function targetStateFor(mode, programmeOn) {
  return programmeOn ? HK.AUTO : currentStateForMode(mode);
}

/**
 * What to send to /app/control when HomeKit sets TargetHeatingCoolingState.
 * AUTO only switches the Heatzy programme on and keeps the current mode.
 * The mode goes alone: the module ignores a write that also has timer_switch,
 * so stopping the programme is a separate write (see the accessory).
 */
export function attrsForTargetState(target) {
  switch (target) {
    case HK.HEAT:
      return { mode: modeToApi(Mode.COMFORT) };
    case HK.COOL:
      return { mode: modeToApi(Mode.ECO) };
    case HK.OFF:
      return { mode: modeToApi(Mode.OFF) };
    case HK.AUTO:
      return { timer_switch: 1 };
    default:
      throw new Error(`Unknown target state: ${target}`);
  }
}

/**
 * Nominal temperature shown in Apple Home for a mode. Fil pilote has no
 * temperature sensor: this is only a visual hint, never a measurement.
 */
export function nominalTemperature(mode, comfortTemp) {
  switch (mode) {
    case Mode.COMFORT:
      return comfortTemp;
    case Mode.COMFORT_MINUS_1:
      return comfortTemp - 1;
    case Mode.COMFORT_MINUS_2:
      return comfortTemp - 2;
    case Mode.ECO:
      return comfortTemp - 3.5;
    case Mode.FROST:
      return 7;
    default:
      return 10; // Minimum value accepted by HomeKit for a thermostat target.
  }
}
