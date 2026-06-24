import { registerProviderContainerConfig } from './provider-container-registry.js';

registerProviderContainerConfig('openrouter', ({ hostEnv }) => ({
  env: {
    OPENROUTER_API_KEY: hostEnv.OPENROUTER_API_KEY ?? '',
  },
}));
