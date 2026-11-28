import type { HAP, HapStatusError } from 'homebridge';

/** Thrown from a HomeKit handler: Apple Home shows "No response" instead of a wrong state. */
export const noResponse = (hap: HAP): HapStatusError =>
  new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);

export const invalidValue = (hap: HAP): HapStatusError =>
  new hap.HapStatusError(hap.HAPStatus.INVALID_VALUE_IN_REQUEST);
