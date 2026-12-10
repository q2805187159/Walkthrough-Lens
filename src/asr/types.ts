import type { TranscriptSegment } from '../types/schema';

export interface CloudAsrConfig {
  protocol: 'openai_compatible' | 'google_gemini';
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}

export interface CloudAsrInput {
  sessionId: string;
  audio: Blob;
  durationMs: number;
  prompt?: string;
  redact?: boolean;
}

export interface CloudAsrDependencies {
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  retryDelaysMs?: number[];
  timeoutMs?: number;
  makeId?: () => string;
}

export type AsrTranscript = TranscriptSegment[];
