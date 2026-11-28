/**
 * The orders a fil-pilote module gives an electric radiator. "4 orders" modules (most Heatzy
 * Pilote V2 and later) use comfort, eco, frost and off; "6 orders" modules add comfort-1 and -2.
 */
export type PilotMode = 'comfort' | 'comfort-1' | 'comfort-2' | 'eco' | 'frost' | 'off';

/** Eco runs 3 to 4 °C below Confort depending on the radiator brand. */
const ECO_OFFSET = 3.5;
/** Frost protection (hors-gel) holds about 7 °C. */
const FROST_TEMPERATURE = 7;
/** Shown when the radiator is off or the mode is unknown. */
const OFF_TEMPERATURE = 10;

/**
 * Temperature shown in Apple Home for a mode. A fil-pilote module has no sensor and the
 * radiator's own dial sets Confort: this is a visual hint, never a measurement.
 */
export const nominalTemperature = ({
  mode,
  comfortTemperature,
}: {
  readonly mode: PilotMode | null;
  readonly comfortTemperature: number;
}): number => {
  switch (mode) {
    case 'comfort':
      return comfortTemperature;
    case 'comfort-1':
      return comfortTemperature - 1;
    case 'comfort-2':
      return comfortTemperature - 2;
    case 'eco':
      return comfortTemperature - ECO_OFFSET;
    case 'frost':
      return FROST_TEMPERATURE;
    case 'off':
    case null:
      return OFF_TEMPERATURE;
  }
};
