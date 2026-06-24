import { describe, expect, it } from 'vitest';

describe('fluxer channel registration', () => {
  it('registers fluxer through the channel barrel', async () => {
    await import('./index.js');
    const { getRegisteredChannelNames } = await import('./channel-registry.js');

    expect(getRegisteredChannelNames()).toContain('fluxer');
  });
});
