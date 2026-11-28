import type { PilotMode } from './pilot-mode.js';

/**
 * HomeKit thermostat states, with the same numbers as HAP. Kept here so the domain has no
 * Homebridge import and can be tested on its own.
 */
export const HeatingCooling = { OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 } as const;

export type TargetState = (typeof HeatingCooling)[keyof typeof HeatingCooling];
export type CurrentState = Exclude<TargetState, typeof HeatingCooling.AUTO>;

const TARGET_STATES: readonly unknown[] = Object.values(HeatingCooling);

export const isTargetState = (value: unknown): value is TargetState =>
  TARGET_STATES.includes(value);

/** One write to a module. The Heatzy API takes a single attribute per write (see HeatzyClient). */
export type Command =
  | { readonly kind: 'set-mode'; readonly mode: PilotMode }
  | { readonly kind: 'set-programme'; readonly on: boolean };

/**
 * What Apple Home shows as running. "Refroidir" (cool) stands for Eco: it never starts an air
 * conditioner, HomeKit simply has no better word for a lower setting.
 */
export const currentStateFor = (mode: PilotMode | null): CurrentState => {
  switch (mode) {
    case 'comfort':
    case 'comfort-1':
    case 'comfort-2':
      return HeatingCooling.HEAT;
    case 'eco':
      return HeatingCooling.COOL;
    case 'frost':
    case 'off':
    case null:
      return HeatingCooling.OFF;
  }
};

/** What Apple Home shows as selected: Auto while the Heatzy programme drives the radiator. */
export const targetStateFor = ({
  mode,
  programmeOn,
}: {
  readonly mode: PilotMode | null;
  readonly programmeOn: boolean;
}): TargetState => (programmeOn ? HeatingCooling.AUTO : currentStateFor(mode));

const MODE_FOR_TARGET = {
  [HeatingCooling.OFF]: 'off',
  [HeatingCooling.HEAT]: 'comfort',
  [HeatingCooling.COOL]: 'eco',
} as const satisfies Record<CurrentState, PilotMode>;

const STOP_PROGRAMME: Command = { kind: 'set-programme', on: false };

/** The programme would override a manual mode at its next step, so it is stopped first. */
const stopProgrammeIfOn = (programmeOn: boolean): readonly Command[] =>
  programmeOn ? [STOP_PROGRAMME] : [];

/**
 * The writes for a choice made in Apple Home. Auto only starts the Heatzy programme and keeps
 * the current mode until the programme's next step.
 */
export const planTargetChange = ({
  target,
  programmeOn,
}: {
  readonly target: TargetState;
  readonly programmeOn: boolean;
}): readonly Command[] =>
  target === HeatingCooling.AUTO
    ? [{ kind: 'set-programme', on: true }]
    : [...stopProgrammeIfOn(programmeOn), { kind: 'set-mode', mode: MODE_FOR_TARGET[target] }];

/** The writes for the optional frost switch: on is frost protection, off goes back to Eco. */
export const planFrostChange = ({
  on,
  programmeOn,
}: {
  readonly on: boolean;
  readonly programmeOn: boolean;
}): readonly Command[] => [
  ...stopProgrammeIfOn(programmeOn),
  { kind: 'set-mode', mode: on ? 'frost' : 'eco' },
];
