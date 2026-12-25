import type { HAP, Service } from 'homebridge';

/**
 * Names a switch, or Apple Home shows the accessory name for every service. A name already there
 * is kept: someone may have chosen it in Apple Home.
 */
export const nameOnce = ({
  hap,
  service,
  label,
}: {
  readonly hap: HAP;
  readonly service: Service;
  readonly label: string;
}): void => {
  const { ConfiguredName } = hap.Characteristic;
  service.addOptionalCharacteristic(ConfiguredName);
  const current = service.getCharacteristic(ConfiguredName).value;
  if (typeof current !== 'string' || current === '') {
    service.setCharacteristic(ConfiguredName, label);
  }
};
