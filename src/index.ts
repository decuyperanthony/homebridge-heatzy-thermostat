import type { API } from 'homebridge';
import { HeatzyPlatform } from './platform.js';
import { PLATFORM_NAME } from './settings.js';

const initializer = (api: API): void => {
  api.registerPlatform(PLATFORM_NAME, HeatzyPlatform);
};

export default initializer;
