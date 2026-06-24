import fs from 'fs';
import path from 'path';

import { registerProvider } from './provider-registry.js';
import type { AgentProvider, AgentQuery, ProviderEvent, ProviderExchange, ProviderOptions, QueryInput } from './types.js';

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

const HISTORY_DIR = '.nanoclaw/openrouter-history';
const MAX_HISTORY_MESSAGES = 20;
const MAX_HISTORY_MESSAGE_CHARS = 8000;

function generateContinuation(): string {
  return `openrouter-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function safeContinuationName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160) || 'session';
}

function clampContent(value: string): string {
  return value.length > MAX_HISTORY_MESSAGE_CHARS ? `${value.slice(0, MAX_HISTORY_MESSAGE_CHARS)}\n[truncated]` : value;
}

class OpenRouterProvider implements AgentProvider {
  readonly supportsNativeSlashCommands = false;
  readonly usesMemoryScaffold = true;
  private readonly continuationCwds = new Map<string, string>();

  constructor(private readonly options: ProviderOptions = {}) {}

  isSessionInvalid(): boolean {
    return false;
  }

  onExchangeComplete(exchange: ProviderExchange): void {
    if (exchange.status !== 'completed' || !exchange.continuation || !exchange.result) return;
    const cwd = this.continuationCwds.get(exchange.continuation);
    if (!cwd) return;
    this.appendHistory(cwd, exchange.continuation, [
      { role: 'user', content: exchange.prompt },
      { role: 'assistant', content: exchange.result },
    ]);
  }

  query(input: QueryInput): AgentQuery {
    const controller = new AbortController();
    const continuation = input.continuation ?? generateContinuation();
    this.continuationCwds.set(continuation, input.cwd);
    const events = this.run(input, continuation, controller.signal);
    return {
      push() {
        // This minimal provider handles one turn per container query. Follow-up rows are picked up by the next poll.
      },
      end() {},
      abort() {
        controller.abort();
      },
      events,
    };
  }

  private async *run(input: QueryInput, continuation: string, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    yield { type: 'activity' };
    yield { type: 'init', continuation };
    try {
      const text = await this.complete(input, continuation, signal);
      yield { type: 'activity' };
      yield { type: 'result', text };
    } catch (error) {
      const message = this.sanitizeError(error);
      yield { type: 'error', message, retryable: false };
      yield { type: 'result', text: `OpenRouter error: ${message}`, isError: true };
    }
  }

  private async complete(input: QueryInput, continuation: string, signal: AbortSignal): Promise<string> {
    const apiKey = this.options.env?.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error('OPENROUTER_API_KEY is not configured');
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'x-title': 'Fluxer NanoClaw Bot',
      },
      body: JSON.stringify({
        model: this.options.model || 'google/gemini-3.1-flash-lite',
        messages: this.messages(input, continuation),
        temperature: 0.4,
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}${body ? `: ${body.slice(0, 400)}` : ''}`);
    }
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    return typeof content === 'string' && content.trim() ? content : '<internal>No response generated.</internal>';
  }

  private messages(input: QueryInput, continuation: string): ChatMessage[] {
    const system = [
      'You are running inside NanoClaw as a Fluxer managed bot.',
      'Always deliver user-visible output by wrapping it in <message to="destination">...</message> blocks.',
      input.systemContext?.instructions ?? '',
      this.readIfExists(path.join(input.cwd, 'CLAUDE.md')),
      this.readIfExists(path.join(input.cwd, 'CLAUDE.local.md')),
      this.readIfExists(path.join(input.cwd, 'SOUL.md')),
      this.readIfExists(path.join(input.cwd, 'TOOLS.md')),
    ]
      .filter(Boolean)
      .join('\n\n');
    return [
      { role: 'system', content: system },
      ...this.readHistory(input.cwd, continuation),
      { role: 'user', content: input.prompt },
    ];
  }

  private historyPath(cwd: string, continuation: string): string {
    return path.join(cwd, HISTORY_DIR, `${safeContinuationName(continuation)}.json`);
  }

  private readHistory(cwd: string, continuation: string): ChatMessage[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.historyPath(cwd, continuation), 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((message): message is ChatMessage => {
          if (!message || typeof message !== 'object') return false;
          const candidate = message as { role?: unknown; content?: unknown };
          return (
            (candidate.role === 'user' || candidate.role === 'assistant') &&
            typeof candidate.content === 'string' &&
            candidate.content.length > 0
          );
        })
        .slice(-MAX_HISTORY_MESSAGES);
    } catch {
      return [];
    }
  }

  private appendHistory(cwd: string, continuation: string, messages: ChatMessage[]): void {
    const history = [
      ...this.readHistory(cwd, continuation),
      ...messages.map((message) => ({ ...message, content: clampContent(message.content) })),
    ].slice(-MAX_HISTORY_MESSAGES);
    const filePath = this.historyPath(cwd, continuation);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(history, null, 2)}\n`, 'utf8');
  }

  private readIfExists(filePath: string): string {
    try {
      return fs.readFileSync(filePath, 'utf8');
    } catch {
      return '';
    }
  }

  private sanitizeError(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gu, '$1[redacted]')
      .replace(/sk-or-v1-[A-Za-z0-9]+/gu, '[redacted-openrouter-key]')
      .slice(0, 500);
  }
}

registerProvider('openrouter', (options) => new OpenRouterProvider(options));
