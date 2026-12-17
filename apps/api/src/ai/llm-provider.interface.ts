import { Injectable, Logger } from '@nestjs/common';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';
import type { AiToolDefinition } from './ai-tool-registry';

export type LlmProviderName = 'none' | 'gemini' | 'openai';

export interface LlmToolSelectionResult {
  provider: LlmProviderName;
  selectedToolName: string | null;
  tokensUsed: number;
  error?: string;
}

export interface LlmProviderAdapter {
  readonly providerName: LlmProviderName;
  isConfigured(): boolean;
  selectTool(
    question: string,
    tools: readonly AiToolDefinition[],
  ): Promise<LlmToolSelectionResult>;
}

const DEFAULT_LLM_TIMEOUT_MS = 8_000;
const MAX_LLM_RETRIES = 1;

export class DisabledLlmProvider implements LlmProviderAdapter {
  readonly providerName: LlmProviderName = 'none';
  isConfigured(): boolean {
    return false;
  }
  async selectTool(): Promise<LlmToolSelectionResult> {
    return { provider: 'none', selectedToolName: null, tokensUsed: 0 };
  }
}

export class GeminiLlmProvider implements LlmProviderAdapter {
  readonly providerName: LlmProviderName = 'gemini';
  private readonly logger = new Logger(GeminiLlmProvider.name);

  constructor(
    private readonly apiKey: string | null,
    private readonly model = process.env.AI_MODEL?.trim() || 'gemini-2.0-flash',
    private readonly timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length >= 16);
  }

  async selectTool(
    question: string,
    tools: readonly AiToolDefinition[],
  ): Promise<LlmToolSelectionResult> {
    if (!this.isConfigured()) {
      return {
        provider: 'gemini',
        selectedToolName: null,
        tokensUsed: 0,
        error: 'AI_API_KEY is not configured for Gemini provider.',
      };
    }

    // Pass API key in x-goog-api-key header rather than query string to avoid proxy/URL log exposure (AUDIT-NEW-15).
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const body = {
      systemInstruction: {
        parts: [
          {
            text: 'You are a read-only fleet analytics router. Select at most ONE allowed function tool matching the user question. Never fabricate data or generate SQL.',
          },
        ],
      },
      contents: [{ role: 'user', parts: [{ text: question }] }],
      tools: [
        {
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
    };

    let lastErr = 'Unknown Gemini error';
    for (let attempt = 0; attempt <= MAX_LLM_RETRIES; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey!,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) {
          lastErr = `Gemini HTTP ${res.status}`;
          if (res.status === 429 || res.status >= 500) continue;
          break;
        }
        const json = (await res.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ functionCall?: { name?: string } }> };
          }>;
          usageMetadata?: { totalTokenCount?: number };
        };
        const part = json.candidates?.[0]?.content?.parts?.find((p) => p.functionCall?.name);
        return {
          provider: 'gemini',
          selectedToolName: part?.functionCall?.name ?? null,
          tokensUsed: json.usageMetadata?.totalTokenCount ?? 0,
        };
      } catch (err) {
        lastErr = sanitizeConnectionErrorMessage(err);
        this.logger.warn(`Gemini attempt ${attempt + 1} failed: ${lastErr}`);
      }
    }

    return { provider: 'gemini', selectedToolName: null, tokensUsed: 0, error: lastErr };
  }
}

export class OpenAiLlmProvider implements LlmProviderAdapter {
  readonly providerName: LlmProviderName = 'openai';
  private readonly logger = new Logger(OpenAiLlmProvider.name);

  constructor(
    private readonly apiKey: string | null,
    private readonly model = process.env.AI_MODEL?.trim() || 'gpt-4o-mini',
    private readonly timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length >= 16);
  }

  async selectTool(
    question: string,
    tools: readonly AiToolDefinition[],
  ): Promise<LlmToolSelectionResult> {
    if (!this.isConfigured()) {
      return {
        provider: 'openai',
        selectedToolName: null,
        tokensUsed: 0,
        error: 'AI_API_KEY is not configured for OpenAI provider.',
      };
    }

    const body = {
      model: this.model,
      messages: [
        {
          role: 'system',
          content:
            'You are a read-only fleet analytics router. Select at most ONE allowed tool matching the user question. Never invent metrics or write SQL.',
        },
        { role: 'user', content: question },
      ],
      tools: tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      })),
      tool_choice: 'auto',
    };

    let lastErr = 'Unknown OpenAI error';
    for (let attempt = 0; attempt <= MAX_LLM_RETRIES; attempt++) {
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey!}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) {
          lastErr = `OpenAI HTTP ${res.status}`;
          if (res.status === 429 || res.status >= 500) continue;
          break;
        }
        const json = (await res.json()) as {
          choices?: Array<{
            message?: { tool_calls?: Array<{ function?: { name?: string } }> };
          }>;
          usage?: { total_tokens?: number };
        };
        const call = json.choices?.[0]?.message?.tool_calls?.[0];
        return {
          provider: 'openai',
          selectedToolName: call?.function?.name ?? null,
          tokensUsed: json.usage?.total_tokens ?? 0,
        };
      } catch (err) {
        lastErr = sanitizeConnectionErrorMessage(err);
        this.logger.warn(`OpenAI attempt ${attempt + 1} failed: ${lastErr}`);
      }
    }

    return { provider: 'openai', selectedToolName: null, tokensUsed: 0, error: lastErr };
  }
}

@Injectable()
export class LlmOrchestratorService {
  private overrideAdapter: LlmProviderAdapter | null = null;

  setAdapter(adapter: LlmProviderAdapter | null): void {
    this.overrideAdapter = adapter;
  }

  resolveProvider(): LlmProviderAdapter {
    if (this.overrideAdapter) return this.overrideAdapter;
    const provider = (process.env.AI_PROVIDER ?? 'none').trim().toLowerCase();
    const apiKey = process.env.AI_API_KEY?.trim() || null;
    if (provider === 'gemini') return new GeminiLlmProvider(apiKey);
    if (provider === 'openai') return new OpenAiLlmProvider(apiKey);
    return new DisabledLlmProvider();
  }
}
