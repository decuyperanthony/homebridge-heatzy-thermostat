export type HeatzyErrorKind = 'network' | 'auth' | 'http' | 'invalid-response';

/** Gizwits codes that mean "log in again": 9004 bad token, 9005 and 9015 wrong user or password. */
const AUTH_ERROR_CODES: ReadonlySet<number> = new Set([9004, 9005, 9015]);

export const isAuthFailure = ({
  status,
  code,
}: {
  readonly status: number;
  readonly code: number | null;
}): boolean => status === 401 || status === 403 || (code !== null && AUTH_ERROR_CODES.has(code));

/** Every expected failure of the Heatzy cloud. Messages never contain credentials. */
export class HeatzyError extends Error {
  override readonly name = 'HeatzyError';
  readonly kind: HeatzyErrorKind;
  readonly status: number | null;
  readonly code: number | null;

  constructor({
    kind,
    message,
    status = null,
    code = null,
    cause,
  }: {
    readonly kind: HeatzyErrorKind;
    readonly message: string;
    readonly status?: number | null;
    readonly code?: number | null;
    readonly cause?: unknown;
  }) {
    super(message, { cause });
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}
