import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it } from 'bun:test';

import { getProviderFactory } from './provider-registry.js';
import type { AgentProvider, ProviderEvent } from './types.js';
import './openrouter.js';

const originalFetch = globalThis.fetch;
let tempDirs: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

function tempCwd(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nanoclaw-openrouter-'));
  tempDirs.push(dir);
  return dir;
}

async function collectEvents(provider: AgentProvider, cwd: string, prompt: string, continuation?: string): Promise<ProviderEvent[]> {
  const query = provider.query({ prompt, continuation, cwd });
  const events: ProviderEvent[] = [];
  for await (const event of query.events) {
    events.push(event);
  }
  return events;
}

describe('openrouter provider history', () => {
  it('includes completed prior exchanges when continuing a session', async () => {
    const requestBodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    globalThis.fetch = (async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: '<message to="general">ok</message>' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const cwd = tempCwd();
    const provider = getProviderFactory('openrouter')({
      env: { OPENROUTER_API_KEY: 'test-key' },
      model: 'test/model',
    });

    const firstEvents = await collectEvents(provider, cwd, '<message sender="Alice">first question</message>');
    const continuation = firstEvents.find((event) => event.type === 'init')?.continuation;
    expect(continuation).toBeString();

    provider.onExchangeComplete?.({
      prompt: '<message sender="Alice">first question</message>',
      result: '<message to="general">first answer</message>',
      continuation,
      status: 'completed',
    });

    await collectEvents(provider, cwd, '<message sender="Alice">what was my previous question?</message>', continuation);

    expect(requestBodies).toHaveLength(2);
    const secondMessages = requestBodies[1].messages;
    expect(secondMessages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(secondMessages[1].content).toContain('first question');
    expect(secondMessages[2].content).toContain('first answer');
    expect(secondMessages[3].content).toContain('previous question');
  });

  it('does not persist undelivered wrapping failures as chat history', async () => {
    const requestBodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    globalThis.fetch = (async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: '<message to="general">ok</message>' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const cwd = tempCwd();
    const provider = getProviderFactory('openrouter')({ env: { OPENROUTER_API_KEY: 'test-key' } });
    const firstEvents = await collectEvents(provider, cwd, '<message sender="Alice">first question</message>');
    const continuation = firstEvents.find((event) => event.type === 'init')?.continuation;

    provider.onExchangeComplete?.({
      prompt: '<message sender="Alice">first question</message>',
      result: 'unwrapped answer',
      continuation,
      status: 'undelivered',
    });

    await collectEvents(provider, cwd, '<message sender="Alice">next question</message>', continuation);

    expect(requestBodies[1].messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(requestBodies[1].messages[1].content).toContain('next question');
  });
});
