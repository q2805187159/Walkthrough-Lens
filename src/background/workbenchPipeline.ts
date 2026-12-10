import type { AnalysisResult } from '../shared/analysisProtocol';
import type { PipelineStage, WorkbenchPipelineRequest, WorkbenchStreamOptions } from '../shared/workbenchStreamProtocol';

type AnalysisReporter = (stage: Extract<PipelineStage, 'transcribe' | 'keyframes'>, message: string) => void;
type PipelineRequest = Pick<WorkbenchPipelineRequest, 'sessionId'> & Partial<WorkbenchPipelineRequest>;

interface WorkbenchPipelineDeps {
  prepare(request: PipelineRequest, report: AnalysisReporter, signal?: AbortSignal): Promise<AnalysisResult>;
  associate(request: PipelineRequest, signal?: AbortSignal): Promise<unknown>;
  organize(request: PipelineRequest, options: WorkbenchStreamOptions, evidence: unknown): Promise<unknown>;
}

export function createWorkbenchPipeline(deps: WorkbenchPipelineDeps) {
  const running = new Set<string>();
  return async (request: PipelineRequest, options: WorkbenchStreamOptions = {}) => {
    const { signal, emit } = options;
    if (running.has(request.sessionId)) return { ok: false, error: '此会话已在整理中' };
    running.add(request.sessionId);
    try {
      signal?.throwIfAborted();
      const report = (stage: PipelineStage, message: string) => {
        if (!signal?.aborted) emit?.({ type: 'status', message, stage });
      };
      const analysis = await deps.prepare(request, report, signal);
      signal?.throwIfAborted();
      if (!analysis.ok) return analysis;
      report('evidence', '正在关联网页操作、语音及关键帧');
      const evidence = await deps.associate(request, signal);
      signal?.throwIfAborted();
      report('organize', '正在请求多模态模型');
      return await deps.organize(request, options, evidence);
    } finally {
      running.delete(request.sessionId);
    }
  };
}
