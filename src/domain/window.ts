import type { Command } from './homekit.js';
import type { PilotMode } from './pilot-mode.js';

/** What a radiator was doing just before its window opened. */
export type BeforeWindow = {
  /** null when the module never reported a mode we know. */
  readonly mode: PilotMode | null;
  readonly programmeOn: boolean;
};

const PROGRAMME_OFF: Command = { kind: 'set-programme', on: false };
const PROGRAMME_ON: Command = { kind: 'set-programme', on: true };
const MODE_OFF: Command = { kind: 'set-mode', mode: 'off' };

/** An open window turns the radiator off. A running programme is stopped, or it would turn it back on. */
export const planWindowOpen = ({
  programmeOn,
}: {
  readonly programmeOn: boolean;
}): readonly Command[] => (programmeOn ? [PROGRAMME_OFF, MODE_OFF] : [MODE_OFF]);

/** Puts the radiator back as it was: the mode first, then the programme if it was running. */
export const planWindowClose = ({ mode, programmeOn }: BeforeWindow): readonly Command[] => [
  ...(mode === null ? [] : [{ kind: 'set-mode', mode } satisfies Command]),
  ...(programmeOn ? [PROGRAMME_ON] : []),
];
