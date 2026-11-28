import { HeatzyPlatform, PLATFORM_NAME } from './platform.js';

export default (api) => {
  api.registerPlatform(PLATFORM_NAME, HeatzyPlatform);
};
