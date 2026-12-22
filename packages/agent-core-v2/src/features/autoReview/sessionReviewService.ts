import { z } from 'zod';

import { Service } from '#/_base/di/service';
import { sliceOnCodePointBoundary } from '#/_base/text/code-points';
import { createDeadlineAbortSignal, type DeadlineAbortSignal } from '#/_base/utils/abort';
import { sleepForRetry } from '#/_base/utils/retry';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { Error2, ErrorCodes } from '#/errors';
import { classifyApiError, llmMessageFromError } from '#/features/providerCatalog/catalog/errors';
import { resolveMaxOutputTokens } from '#/features/providerCatalog/catalog/model/completion-budget';
import { requiresStrictThinkingValidation } from '#/features/providerCatalog/catalog/model/thinking';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { assertModelSupportsConfiguredEffort } from '#/features/subagent/session/configSection';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import { createLlmRequesterExecution } from '@moonshot-ai/core/llm/policy/policy';
import { isRetryableError, readRetryAfterMs, retryBackoffDelay } from '@moonshot-ai/core/llm/policy/retry';
import type { LlmModelSpec, ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { InitializedLlmRequestPart } from '@moonshot-ai/core/llm/requester';
import { llmErrorRequestId, type LlmOutcome, type LlmRunEvent } from '@moonshot-ai/core/llm/response';
import {
  modelSupportsThinking,
  resolveThinkingEffortForModel,
} from '@moonshot-ai/core/llm/thinking';
import { addUsage, toPublicUsage, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';

import REVIEW_POLICY from './auto-review-policy.md?raw';
import { DEFAULT_AUTO_REVIEW_TIMEOUT_MS } from './autoReviewConfig';
import { AUTO_REVIEW_SECTION, type AutoReviewConfig } from './configSection';
import { AUTO_REVIEW_FLAG_ID } from './flag';
import {
  ISessionAutoReviewService,
  type AutoReviewFailureReason,
  type AutoReviewOutcome,
  type ProjectInstructions,
  type ReviewBinding,
  type SessionReviewInput,
  type SessionReviewResult,
} from './review';

const MAX_REVIEW_ATTEMPTS = 3;
const MAX_CONCURRENT_REVIEWS = 4;

const DecisionSchema = z.union([
  z.object({
    risk: z.enum(['low', 'medium']),
    decision: z.literal('allow'),
    reason: z.string().nullable(),
  }).strict().transform(({ risk }) => ({ decision: 'allow' as const, risk })),
  z.object({
    risk: z.enum(['low', 'medium']),
    decision: z.literal('escalate'),
    reason: z.string().nullable(),
  }).strict().transform(({ risk, reason }) => ({
    decision: 'escalate' as const,
    risk,
    reason: reason === null ? undefined : sliceOnCodePointBoundary(reason, 1000),
  })),
  z.object({
    risk: z.enum(['low', 'medium', 'high']),
    decision: z.literal('deny'),
    reason: z.string().nullable(),
  }).strict().transform(({ risk, reason }) => ({
    decision: 'deny' as const,
    risk,
    reason: reason === null ? undefined : sliceOnCodePointBoundary(reason, 1000),
  })),
]);

const RESPONSE_FORMAT = {
  type: 'json_schema',
  jsonSchema: {
    name: 'auto_review_decision',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        risk: { type: 'string', enum: ['low', 'medium', 'high'] },
        decision: { type: 'string', enum: ['allow', 'deny', 'escalate'] },
        reason: { type: ['string', 'null'] },
      },
      required: ['risk', 'decision', 'reason'],
      additionalProperties: false,
    },
  },
} as const;

type AttemptResult =
  | AutoReviewOutcome
  | {
      readonly decision: 'retry';
      readonly failureReason: AutoReviewFailureReason;
      readonly reason: string;
      readonly retryAfterMs?: number;
    };

interface ReviewTrace {
  usage?: TokenUsage;
  requestId?: string;
}

export class SessionAutoReviewService extends Service implements ISessionAutoReviewService {
  declare readonly _serviceBrand: undefined;
  private activeReviews = 0;
  private readonly reviewSlots: Array<() => void> = [];
  private readonly requesterExecution = createLlmRequesterExecution();

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @IConfigService private readonly configService: IConfigService,
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @ISessionUsageService private readonly usage: ISessionUsageService,
    @ISessionContext private readonly session: ISessionContext,
    @ISessionInstructionsProvider private readonly instructions: ISessionInstructionsProvider,
  ) {
    super();
    if (this.flags.enabled(AUTO_REVIEW_FLAG_ID)) {
      this.assertConfigValid();
    }
  }

  async projectInstructions(): Promise<ProjectInstructions> {
    await this.instructions.ready;
    return {
      agentsMd: this.instructions.agentsMd,
      agentsMdPaths: this.instructions.agentsMdPaths === undefined
        ? undefined
        : [...this.instructions.agentsMdPaths],
    };
  }

  async resolveBinding(mainModelAlias: string, _signal: AbortSignal): Promise<ReviewBinding> {
    const config = this.configService.get<AutoReviewConfig | undefined>(AUTO_REVIEW_SECTION);
    const modelAlias = config?.model ?? mainModelAlias;
    this.assertReviewModelValid(modelAlias);
    return {
      modelAlias,
      ...(config?.effort === undefined ? {} : { effort: config.effort }),
      timeoutMs: config?.timeoutMs ?? DEFAULT_AUTO_REVIEW_TIMEOUT_MS,
    };
  }

  assertConfigValid(): void {
    const configured = this.configService.get<AutoReviewConfig | undefined>(AUTO_REVIEW_SECTION)?.model;
    if (configured !== undefined) this.assertReviewModelValid(configured);
  }

  private assertReviewModelValid(modelAlias: string): void {
    const config = this.configService.get<AutoReviewConfig | undefined>(AUTO_REVIEW_SECTION);
    const configured = config?.model;
    let model;
    try {
      model = this.providerCatalog.get(modelAlias);
    } catch (error) {
      const source = modelAlias === configured ? '[auto_review].model' : 'Auto Review model';
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `${source} "${modelAlias}" could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error, details: { section: AUTO_REVIEW_SECTION, field: 'model', model: modelAlias } },
      );
    }
    if (config?.effort === undefined) return;
    assertModelSupportsConfiguredEffort(
      { section: AUTO_REVIEW_SECTION, field: 'effort', key: '[auto_review].effort' },
      config.effort,
      modelAlias,
      model,
    );
  }

  async execute(input: SessionReviewInput): Promise<SessionReviewResult> {
    const trace: ReviewTrace = {};
    const outcome = await this.runAttempts(input, trace);
    return { outcome, ...trace };
  }

  private async runAttempts(input: SessionReviewInput, trace: ReviewTrace): Promise<AutoReviewOutcome> {
    let acquired = false;
    try {
      await this.acquireSlot(input.signal);
      acquired = true;
      const deadline = createDeadlineAbortSignal(input.signal, input.binding.timeoutMs);
      try {
        for (let attempt = 1; ; attempt += 1) {
          const result = await this.reviewOnce(input, deadline, trace);
          if (result.decision !== 'retry') return result;
          if (attempt === MAX_REVIEW_ATTEMPTS) return unavailable(result.failureReason, result.reason);
          const remainingMs = deadline.remainingMs();
          if (remainingMs <= 0 || deadline.signal.aborted) return deadlineFailure(deadline);
          if (result.retryAfterMs !== undefined && result.retryAfterMs >= remainingMs) {
            return unavailable(result.failureReason, result.reason);
          }
          const delayMs = Math.min(result.retryAfterMs ?? retryBackoffDelay(attempt - 1), remainingMs);
          await sleepForRetry(delayMs, deadline.signal);
        }
      } finally {
        deadline.clear();
      }
    } catch (error) {
      input.signal.throwIfAborted();
      return unavailable('other', error instanceof Error ? error.message : String(error));
    } finally {
      if (acquired) this.releaseSlot();
    }
  }

  private async reviewOnce(
    input: SessionReviewInput,
    deadline: DeadlineAbortSignal,
    trace: ReviewTrace,
  ): Promise<AttemptResult> {
    let lastAttemptRecorded = false;
    let outcome: LlmOutcome;
    try {
      outcome = await this.sendRequest(input, deadline.signal, (event) => {
        if (event.type === 'llm.requested') {
          lastAttemptRecorded = false;
          return;
        }
        if (event.type !== 'llm.retry') return;
        const retryRequestId = llmErrorRequestId(event.error) ?? event.requestId;
        trace.requestId = retryRequestId ?? trace.requestId;
        this.recordAttemptUsage(input, trace, event.usage);
        lastAttemptRecorded = true;
      });
    } catch (error) {
      if (deadline.signal.aborted) return deadlineFailure(deadline);
      const mapped = llmMessageFromError(error);
      if (mapped === undefined) throw error;
      trace.requestId = llmErrorRequestId(mapped) ?? trace.requestId;
      return classifyLlmError(mapped);
    }
    if (!lastAttemptRecorded) {
      const requestId = outcome.type === 'failed'
        ? llmErrorRequestId(outcome.error) ?? outcome.requestId
        : outcome.requestId;
      trace.requestId = requestId ?? trace.requestId;
      this.recordAttemptUsage(input, trace, outcome.usage);
    }
    if (outcome.type === 'aborted') return deadlineFailure(deadline);
    if (outcome.type === 'failed') return classifyFailedOutcome(outcome, deadline);
    if (outcome.message.toolCalls.length > 0) {
      return unavailable('tool_call', 'The reviewer attempted a tool call.');
    }
    const text = outcome.message.content.filter((part) => part.type === 'text').map((part) => part.text).join('');
    const parsed = DecisionSchema.safeParse(parseJson(text));
    if (!parsed.success) {
      return { decision: 'retry', failureReason: 'invalid_response', reason: 'The reviewer returned an invalid decision.' };
    }
    return parsed.data;
  }

  private recordAttemptUsage(
    input: SessionReviewInput,
    trace: ReviewTrace,
    usage: TokenUsage | undefined,
  ): void {
    if (usage === undefined) return;
    if (usageSourceOf(usage) === 'remote') {
      const remote = toPublicUsage(usage);
      trace.usage = trace.usage === undefined ? remote : addUsage(trace.usage, remote);
    }
    void this.usage.record(input.agentContext, input.binding.modelAlias, usage, {
      type: 'operation',
      turnId: input.turnId,
    });
  }

  private sendRequest(
    input: SessionReviewInput,
    signal: AbortSignal,
    onEvent?: (event: LlmRunEvent) => void,
  ): Promise<LlmOutcome> {
    const { binding } = input;
    const model = this.providerCatalog.get(binding.modelAlias);
    const strict = requiresStrictThinkingValidation(this.providerCatalog, model.protocol, model.providerType);
    const thinkingEffort = binding.effort !== undefined
      ? resolveThinkingEffortForModel(binding.effort, undefined, model.spec, strict)
      : lowestThinkingEffortForModel(model.spec);
    const params: InitializedLlmRequestPart = {
      model: {
        cacheKey: `${this.session.sessionId}:kc_auto_review`,
        thinking: { effort: thinkingEffort },
        maxOutputTokens: resolveMaxOutputTokens({ maxOutputSize: model.maxOutputSize }),
      },
    };
    return this.providerCatalog.createRequester(model, params, this.requesterExecution).with({
      model: { responseFormat: RESPONSE_FORMAT },
      profile: {
        systemPrompt: REVIEW_POLICY,
        tools: [],
      },
      content: { messages: input.messages },
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [credentialRecovery],
      },
    }).generate({}, { signal, onEvent });
  }

  private acquireSlot(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    if (this.activeReviews < MAX_CONCURRENT_REVIEWS) {
      this.activeReviews += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = this.reviewSlots.indexOf(grant);
        if (index >= 0) this.reviewSlots.splice(index, 1);
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.reviewSlots.push(grant);
    });
  }

  private releaseSlot(): void {
    const next = this.reviewSlots.shift();
    if (next !== undefined) {
      next();
      return;
    }
    this.activeReviews -= 1;
  }
}

function lowestThinkingEffortForModel(spec: LlmModelSpec): ThinkingEffort {
  if (!modelSupportsThinking(spec)) return 'off';
  const offEffort = spec.thinking?.offEffort?.trim().toLowerCase();
  for (const raw of spec.thinking?.supportEfforts ?? []) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const lower = trimmed.toLowerCase();
    if (lower === 'off' || lower === 'none' || lower === offEffort) continue;
    return trimmed as ThinkingEffort;
  }
  return 'on';
}

function classifyFailedOutcome(
  outcome: Extract<LlmOutcome, { readonly type: 'failed' }>,
  deadline: DeadlineAbortSignal,
): AttemptResult {
  if (deadline.signal.aborted) return deadlineFailure(deadline);
  const error = (outcome.rawError !== undefined ? llmMessageFromError(outcome.rawError) : undefined) ?? outcome.error;
  return classifyLlmError(error);
}

function classifyLlmError(
  error: Extract<LlmOutcome, { readonly type: 'failed' }>['error'],
): AttemptResult {
  const failureReason = classifyApiError(error).kind;
  if (error.kind === 'auth' || (error.kind === 'syntax' && error.code === 'thinking_config')) {
    return {
      decision: 'failed',
      kind: 'config',
      failureReason: error.kind === 'auth' ? 'auth' : 'config',
      reason: error.message,
    };
  }
  if (error.kind === 'context_overflow') {
    return unavailable(failureReason, 'The review context exceeded the model window.');
  }
  if (isRetryableError(error)) {
    return { decision: 'retry', failureReason, reason: error.message, retryAfterMs: readRetryAfterMs(error) };
  }
  return unavailable(failureReason, error.message);
}

function deadlineFailure(deadline: DeadlineAbortSignal): AutoReviewOutcome {
  if (deadline.signal.aborted && !deadline.timedOut()) {
    throw deadline.signal.reason;
  }
  return deadline.timedOut()
    ? unavailable('deadline', 'Review timed out.')
    : unavailable('other', 'Review cancelled.');
}

function unavailable(failureReason: AutoReviewFailureReason, reason: string): AutoReviewOutcome {
  return { decision: 'failed', kind: 'unavailable', failureReason, reason };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
