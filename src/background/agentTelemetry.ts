/**
 * Structured Agent Run Telemetry & Redacted Diagnostic Bundle Export (Phase D).
 *
 * Captures TTFT, subturn count, retries, compactions, token/cache usage, and
 * per-tool latency/error distributions. Guarantees ZERO credentials, API keys,
 * Bearer tokens, cookies, or raw image blobs ever leave the browser in exports.
 */
import { redactSensitiveText } from '../privacy/redactor';
import type { AgentRunRecord } from '../storage/db';
import type { ModelProfile, WalkthroughSession } from '../types/schema';

export interface ToolTelemetrySummary {
  tool: string;
  count: number;
  errors: number;
  totalDurationMs: number;
}

export interface AgentRunTelemetry {
  schemaVersion: 1;
  runId: string;
  sessionId: string;
  mode: 'organize' | 'chat';
  profileName: string;
  modelId: string;
  protocol: ModelProfile['protocol'];
  routeTier: string;
  status: 'completed' | 'failed' | 'aborted' | 'interrupted';
  startedAt: number;
  endedAt: number;
  durationMs: number;
  ttftMs?: number;
  turns: number;
  retryCount: number;
  compactionCount: number;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    totalTokens: number;
    cacheHitRatio: number;
  };
  tools: ToolTelemetrySummary[];
  errorMessage?: string;
}

const EXTRA_SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/-]{8,}\b/gi, 'Bearer [REDACTED]'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_KEY]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_KEY]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, '[REDACTED_KEY]'],
  [/\b(?:api[_-]?key|token|secret|authorization)\s*[:=]\s*[^\s,;]+/gi, '$&'.slice(0, 0) + '[REDACTED_CREDENTIAL]'],
];

export function redactTelemetryText(raw: string): string {
  let out = redactSensitiveText(raw, true);
  for (const [pattern, replacement] of EXTRA_SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export interface TelemetryCollectorInit {
  runId: string;
  sessionId: string;
  mode: 'organize' | 'chat';
  profileName: string;
  modelId: string;
  protocol: ModelProfile['protocol'];
  routeTier: string;
  startedAt?: number;
}

export function createRunTelemetryCollector(init: TelemetryCollectorInit) {
  const startedAt = init.startedAt ?? Date.now();
  let ttftMs: number | undefined;
  let retryCount = 0;
  let compactionCount = 0;
  const usage = { input: 0, output: 0, cacheRead: 0, totalTokens: 0 };
  const toolStats = new Map<string, ToolTelemetrySummary>();

  return {
    recordFirstToken(now = Date.now()) {
      if (ttftMs === undefined) {
        ttftMs = Math.max(0, now - startedAt);
      }
    },
    recordRetry() {
      retryCount += 1;
    },
    recordCompaction() {
      compactionCount += 1;
    },
    recordToolResult(tool: string, durationMs = 0, isError = false) {
      const existing = toolStats.get(tool) ?? { tool, count: 0, errors: 0, totalDurationMs: 0 };
      existing.count += 1;
      if (isError) existing.errors += 1;
      existing.totalDurationMs += Math.max(0, Math.round(durationMs));
      toolStats.set(tool, existing);
    },
    recordUsage(delta: { input: number; output: number; cacheRead?: number; totalTokens?: number }) {
      usage.input += Math.max(0, delta.input);
      usage.output += Math.max(0, delta.output);
      usage.cacheRead += Math.max(0, delta.cacheRead ?? 0);
      usage.totalTokens += Math.max(0, delta.totalTokens ?? delta.input + delta.output);
    },
    finalize(
      status: AgentRunTelemetry['status'],
      turns: number,
      errorMessage?: string,
      endedAt = Date.now(),
    ): AgentRunTelemetry {
      const cacheHitRatio =
        usage.input > 0 ? Number(Math.min(1, usage.cacheRead / usage.input).toFixed(4)) : 0;
      const tools = [...toolStats.values()].sort((a, b) => a.tool.localeCompare(b.tool));
      return {
        schemaVersion: 1,
        runId: init.runId,
        sessionId: init.sessionId,
        mode: init.mode,
        profileName: init.profileName,
        modelId: init.modelId,
        protocol: init.protocol,
        routeTier: init.routeTier,
        status,
        startedAt,
        endedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        ...(ttftMs !== undefined ? { ttftMs } : {}),
        turns,
        retryCount,
        compactionCount,
        usage: { ...usage, cacheHitRatio },
        tools,
        ...(errorMessage ? { errorMessage: redactTelemetryText(errorMessage).slice(0, 500) } : {}),
      };
    },
  };
}

export function buildRedactedDiagnosticBundle(params: {
  session: WalkthroughSession;
  runs: ReadonlyArray<AgentRunRecord>;
  checkpointsCount: number;
  transcriptMessageCount: number;
}): string {
  const sanitizedRuns = params.runs.map((run) => ({
    runId: run.runId,
    mode: run.mode,
    status: run.status,
    turns: run.turns,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
    instructionPreview: redactTelemetryText(run.instruction).slice(0, 160),
    ...(run.errorMessage ? { errorMessage: redactTelemetryText(run.errorMessage).slice(0, 400) } : {}),
    ...(run.usage ? { usage: run.usage } : {}),
    ...(run.telemetry ? { telemetry: run.telemetry } : {}),
  }));

  const bundle = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    redacted: true,
    session: {
      id: params.session.id,
      title: redactTelemetryText(params.session.title),
      mode: params.session.mode,
      durationMs: params.session.durationMs,
      outputTemplateId: params.session.outputTemplateId,
      userGoalPromptPreview: redactTelemetryText(params.session.userGoalPrompt).slice(0, 200),
      pageTitle: redactTelemetryText(params.session.pageContext.title),
      frameworkDetected: params.session.pageContext.frameworkDetected,
    },
    checkpointsCount: params.checkpointsCount,
    transcriptMessageCount: params.transcriptMessageCount,
    runs: sanitizedRuns,
  };

  return redactTelemetryText(JSON.stringify(bundle, null, 2));
}
