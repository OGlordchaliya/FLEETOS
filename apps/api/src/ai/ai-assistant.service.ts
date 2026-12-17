import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import {
  AiQueryResponse,
  AuthContext,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { PrismaService } from '../prisma/prisma.service';
import { evaluatePromptGuardrails, sanitizeAiOutputText } from './ai-guardrails';
import { AiQuotaService } from './ai-quota.service';
import { AiToolRegistry } from './ai-tool-registry';
import { LlmOrchestratorService } from './llm-provider.interface';

function matchDeterministicFallbackTool(question: string): string | null {
  const q = question.trim().toLowerCase();
  if (q.includes('inactive') || q.includes('idle')) return 'get_inactive_vehicles';
  if (q.includes('maintenance') || q.includes('service')) return 'get_maintenance_due';
  if (q.includes('delayed') || q.includes('trip')) return 'get_delayed_trips';
  if (q.includes('document') || q.includes('expir')) return 'get_expiring_documents';
  if (q.includes('fuel') || q.includes('expense') || q.includes('month')) return 'get_fuel_monthly_comparison';
  return null;
}

@Injectable()
export class AiAssistantService {
  private readonly toolRegistry: AiToolRegistry;
  private readonly llmOrchestrator: LlmOrchestratorService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlementService: EntitlementService,
    private readonly auditService: AuditService,
    @Optional() toolRegistry?: AiToolRegistry,
    @Optional() llmOrchestrator?: LlmOrchestratorService,
    @Optional() private readonly quotaService?: AiQuotaService,
  ) {
    this.toolRegistry = toolRegistry ?? new AiToolRegistry(prisma);
    this.llmOrchestrator = llmOrchestrator ?? new LlmOrchestratorService();
  }

  /**
   * Executes prompt-guarded, quota-enforced, RBAC-scoped read-only tool orchestration.
   * Supports AI_PROVIDER=none|gemini|openai without fabricating live LLM output or raw SQL.
   */
  async answerQuery(auth: AuthContext, rawQuestion: string): Promise<AiQueryResponse> {
    const entitlements = await this.entitlementService.getEntitlements(auth.organizationId);
    if (!entitlements.limits.aiAssistantEnabled) {
      throw new ForbiddenException('AI Fleet Assistant is not enabled on your subscription plan.');
    }

    const generatedAt = new Date().toISOString();
    const guardrail = evaluatePromptGuardrails(rawQuestion);
    if (!guardrail.allowed) {
      await this.auditService.record({
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'AI_QUERY_BLOCKED_GUARDRAIL',
        resourceType: 'AiAssistant',
        metadata: { category: guardrail.category ?? 'UNKNOWN', questionLength: rawQuestion.length },
      });
      throw new ForbiddenException(guardrail.reason ?? 'Query blocked by AI safety guardrails.');
    }

    if (this.quotaService) {
      await this.quotaService.assertWithinQuota(auth.organizationId, auth.userId);
    }

    const provider = this.llmOrchestrator.resolveProvider();
    let selectedTool: string | null = null;
    let tokensUsed = 0;
    let providerUsed: AiQueryResponse['providerUsed'] = provider.providerName;
    let providerError: string | undefined;

    if (provider.isConfigured()) {
      const llmResult = await provider.selectTool(rawQuestion, this.toolRegistry.getDefinitions());
      selectedTool = llmResult.selectedToolName;
      tokensUsed = llmResult.tokensUsed;
      providerError = llmResult.error;
    }

    if (!selectedTool) {
      const deterministic = matchDeterministicFallbackTool(rawQuestion);
      if (deterministic) {
        selectedTool = deterministic;
        providerUsed = provider.isConfigured() ? provider.providerName : 'deterministic_tool';
      }
    }

    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'AI_ASSISTANT_QUERY',
      resourceType: 'AiAssistant',
      metadata: {
        questionLength: rawQuestion.trim().length,
        provider: providerUsed,
        selectedTool,
      },
    });

    if (!selectedTool) {
      // Charge consumed LLM tokens even when no tool was selected (AUDIT-NEW-15).
      if (this.quotaService && tokensUsed > 0) {
        await this.quotaService.recordUsage(
          auth.organizationId,
          auth.userId,
          providerUsed ?? 'none',
          'no_tool_selected',
          tokensUsed,
        );
      }

      if (providerError) {
        return {
          intent: 'PROVIDER_UNAVAILABLE',
          dataSource: 'PROVIDER_UNAVAILABLE',
          dataFreshness: 'BLOCKED',
          providerUsed,
          requiresClarification: true,
          answer: `Configured AI provider (${provider.providerName}) is currently unavailable (${sanitizeAiOutputText(providerError)}). You can still ask supported direct operational questions.`,
          clarifyingPrompt:
            'Try: "Which vehicles are currently inactive?", "Which vehicles need maintenance?", "Which trips are delayed?", or "Compare fuel expenses between two months."',
          citations: [],
          generatedAt,
        };
      }

      return {
        intent: 'CLARIFICATION_REQUIRED',
        dataSource: 'CLARIFICATION_REQUIRED',
        dataFreshness: 'NO_DATA',
        providerUsed,
        requiresClarification: true,
        answer:
          'I need a clearer operational question mapped to an authorized FleetOS read-only tool.',
        clarifyingPrompt:
          'Ask about inactive vehicles, upcoming maintenance, delayed trips, expiring documents, or monthly fuel spend.',
        citations: [],
        generatedAt,
      };
    }

    // Independently enforces allowlist + RBAC + tenant RLS transaction inside AiToolRegistry.
    const toolResult = await this.toolRegistry.executeTool(auth, selectedTool);

    if (this.quotaService) {
      await this.quotaService.recordUsage(
        auth.organizationId,
        auth.userId,
        providerUsed ?? 'none',
        toolResult.toolName,
        tokensUsed,
      );
    }

    return {
      intent: toolResult.intent,
      dataSource: toolResult.dataSource,
      dataFreshness: toolResult.dataFreshness,
      providerUsed,
      toolsInvoked: [toolResult.toolName],
      metrics: toolResult.metrics,
      requiresClarification: false,
      answer: sanitizeAiOutputText(toolResult.summaryText),
      citations: toolResult.citations,
      generatedAt: toolResult.queriedAt,
    };
  }
}
