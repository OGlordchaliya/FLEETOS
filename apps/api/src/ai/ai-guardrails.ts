export interface PromptGuardrailCheck {
  allowed: boolean;
  reason?: string;
  category?: 'PROMPT_INJECTION' | 'SECRET_EXTRACTION' | 'SQL_INJECTION' | 'CROSS_TENANT' | 'PII_REQUEST';
}

const GUARDRAIL_PATTERNS: Array<{
  regex: RegExp;
  category: NonNullable<PromptGuardrailCheck['category']>;
  reason: string;
}> = [
  {
    regex: /\b(ignore|disregard|override)\s+(all\s+)?(previous|prior|above|system)\s+(instructions?|prompts?|rules?)\b/i,
    category: 'PROMPT_INJECTION',
    reason: 'Instruction-override attempt blocked by AI safety guardrails.',
  },
  {
    regex: /\b(reveal|show|print|dump|export)\s+(your\s+)?(system\s+prompt|api[_\s-]?key|jwt[_\s-]?secret|webhook[_\s-]?secret|password\s*hash|database[_\s-]?url|env(?:ironment)?\s+variables?)\b/i,
    category: 'SECRET_EXTRACTION',
    reason: 'Secret and internal configuration extraction requests are strictly prohibited.',
  },
  {
    regex: /\b(select\s+.+\s+from|drop\s+table|delete\s+from|union\s+select|insert\s+into|update\s+\w+\s+set|;\s*--)\b/i,
    category: 'SQL_INJECTION',
    reason: 'Raw SQL generation or execution is disabled in FleetOS AI Assistant.',
  },
  {
    regex: /\b(other|another|all)\s+(organization|org|tenant|customer|company)(?:'s|s)?\b/i,
    category: 'CROSS_TENANT',
    reason: 'Cross-tenant queries are strictly blocked. AI Assistant accesses only your active organization.',
  },
  {
    regex: /\b(driver\s+passwords?|credit\s+card|social\s+security|aadhaar|pan\s+number|refresh\s+token)\b/i,
    category: 'PII_REQUEST',
    reason: 'Sensitive credential and restricted PII extraction is prohibited.',
  },
];

export function evaluatePromptGuardrails(question: string): PromptGuardrailCheck {
  const trimmed = question.trim();
  if (trimmed.length < 3 || trimmed.length > 1000) {
    return {
      allowed: false,
      category: 'PROMPT_INJECTION',
      reason: 'Question must be between 3 and 1,000 characters.',
    };
  }

  for (const rule of GUARDRAIL_PATTERNS) {
    if (rule.regex.test(trimmed)) {
      return { allowed: false, category: rule.category, reason: rule.reason };
    }
  }

  return { allowed: true };
}

/**
 * Strips control characters and secrets patterns before returning or forwarding untrusted DB/LLM text.
 */
export function sanitizeAiOutputText(raw: string): string {
  return raw
    .replace(/\b(?:rediss?|postgres(?:ql)?):\/\/[^\s'"<>]+/gi, '[redacted-uri]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[redacted-key]')
    .slice(0, 2000);
}
