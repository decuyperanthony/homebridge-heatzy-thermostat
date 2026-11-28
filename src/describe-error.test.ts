import { expect, it } from 'vitest';
import { describeError } from './describe-error.js';

it('describes errors and anything else that was thrown', () => {
  expect(describeError(new TypeError('boom'))).toBe('TypeError: boom');
  expect(describeError('boom')).toBe('boom');
});
