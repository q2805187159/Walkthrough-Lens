import { describe, expect, it } from 'vitest';
import {
  EngineControlSchema,
  EnvelopeSchema,
  MicPermissionResultSchema,
  StartTabCaptureSchema,
  parseEnvelope,
  makeEnvelope,
  StopSessionSchema,
  StartDisplayCaptureSchema,
  StartSessionSchema,
  EventsBatchSchema,
  PageProbeControlSchema,
  PageProbeSourceRequestSchema,
  PageProbeSourceResponseSchema,
  CapsuleStateEventSchema,
  CapsuleAudioLevelEventSchema,
  AnnotationCaptureRequestSchema,
  AnnotationCaptureResultSchema,
} from '../src/shared/protocol';

const uuid = '0190a5e6-0000-7000-8000-000000000001';

describe('EnvelopeSchema', () => {
  const valid = {
    v: 1,
    channel: 'wl/media',
    type: 'start-tab-capture',
    payload: { sessionId: uuid, streamId: 'abc' },
    requestId: 'req-1',
    ts: 1700000000000,
  };

  it('接受合法信封', () => {
    expect(EnvelopeSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ['v 错误', { ...valid, v: 2 }],
    ['channel 非法', { ...valid, channel: 'wl/other' }],
    ['channel 漏斜杠', { ...valid, channel: 'wlmedia' }],
    ['type 空', { ...valid, type: '' }],
    ['requestId 空', { ...valid, requestId: '' }],
    ['ts 负', { ...valid, ts: -1 }],
    ['ts 非整数', { ...valid, ts: 1.5 }],
    ['缺 payload', (({ payload, ...rest }) => rest)(valid) ],
  ])('拒绝：%s', (_, bad) => {
    expect(EnvelopeSchema.safeParse(bad).success).toBe(false);
  });
});

describe('parseEnvelope / makeEnvelope', () => {
  it('makeEnvelope 生成可被 parseEnvelope 接受的信封', () => {
    const env = makeEnvelope('wl/panel', 'start-session', { mode: 'tab' }, 'req-9');
    expect(() => parseEnvelope(JSON.parse(JSON.stringify(env)))).not.toThrow();
    expect(env.channel).toBe('wl/panel');
    expect(env.requestId).toBe('req-9');
  });

  it('makeEnvelope 自动生成 requestId 与 ts', () => {
    const env = makeEnvelope('wl/media', 'pause', {});
    expect(env.requestId.length).toBeGreaterThan(8);
    expect(env.ts).toBeGreaterThan(0);
  });

  it('parseEnvelope 拒绝坏信封并抛可辨识错误（防宿主页面伪造）', () => {
    expect(() => parseEnvelope({ v: 1, channel: 'evil', type: 'x', payload: {}, requestId: 'r', ts: 0 })).toThrow(
      /\[wl:protocol\]/,
    );
    expect(() => parseEnvelope('not-an-object')).toThrow(/\[wl:protocol\]/);
    expect(() => parseEnvelope(null)).toThrow(/\[wl:protocol\]/);
  });
});

describe('EventsBatchSchema', () => {
  it('accepts schema-valid captured events grouped by session', () => {
    expect(
      EventsBatchSchema.safeParse({
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        events: [
          {
            id: '0190a5e6-0000-7000-8000-000000000002',
            sessionId: '0190a5e6-0000-7000-8000-000000000001',
            timestampMs: 125,
            kind: 'click',
            coords: { x: 10, y: 20, viewportW: 1280, viewportH: 720 },
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('rejects events that do not belong to the batch session or exceed the batch limit', () => {
    const batch = {
      sessionId: '0190a5e6-0000-7000-8000-000000000001',
      events: [
        {
          id: '0190a5e6-0000-7000-8000-000000000002',
          sessionId: '0190a5e6-0000-7000-8000-000000000003',
          timestampMs: 125,
          kind: 'click',
        },
      ],
    };
    expect(EventsBatchSchema.safeParse(batch).success).toBe(false);
    expect(EventsBatchSchema.safeParse({ ...batch, events: Array.from({ length: 101 }, (_, index) => ({
      id: `0190a5e6-0000-7000-8000-${String(index + 100).padStart(12, '0')}`,
      sessionId: batch.sessionId,
      timestampMs: index,
      kind: 'click',
    })) }).success).toBe(false);
  });
});

describe('page probe message schemas', () => {
  it('accepts attach/detach controls with recording start time', () => {
    expect(PageProbeControlSchema.safeParse({
      marker: 'wl/isolate/v1',
      type: 'attach',
      nonce: uuid,
      startedAt: 1000,
    }).success).toBe(true);
    expect(PageProbeControlSchema.safeParse({ marker: 'wl/isolate/v1', type: 'detach', nonce: uuid }).success).toBe(true);
    expect(PageProbeControlSchema.safeParse({ marker: 'wl/isolate/v1', type: 'attach' }).success).toBe(false);
  });

  it('validates source hint requests and responses', () => {
    const request = { marker: 'wl/isolate/v1', type: 'source-hint-request', nonce: uuid, requestId: 'req-1', cssSelector: '#checkout' };
    expect(PageProbeSourceRequestSchema.safeParse(request).success).toBe(true);
    expect(PageProbeSourceRequestSchema.safeParse({ ...request, cssSelector: '' }).success).toBe(false);
    expect(PageProbeSourceResponseSchema.safeParse({
      marker: 'wl/page-probe/v1',
      type: 'source-hint-response',
      nonce: uuid,
      requestId: 'req-1',
      sourceHint: { framework: 'unknown', componentStack: [], resolutionMethod: 'fallback_dom' },
    }).success).toBe(true);
  });
});

describe('capsule state and annotation messages', () => {
  it('validates per-session capsule state and audio level updates', () => {
    expect(CapsuleStateEventSchema.safeParse({
      sessionId: uuid,
      state: 'recording',
      startedAt: 1000,
    }).success).toBe(true);
    expect(CapsuleStateEventSchema.safeParse({ sessionId: uuid, state: 'unknown' }).success).toBe(false);
    expect(CapsuleAudioLevelEventSchema.safeParse({ sessionId: uuid, level: 0.5 }).success).toBe(true);
    expect(CapsuleAudioLevelEventSchema.safeParse({ sessionId: uuid, level: 2 }).success).toBe(false);
  });

  it('validates annotation screenshot requests and results', () => {
    expect(AnnotationCaptureRequestSchema.safeParse({ sessionId: uuid }).success).toBe(true);
    expect(AnnotationCaptureRequestSchema.safeParse({ sessionId: 'bad' }).success).toBe(false);
    expect(AnnotationCaptureResultSchema.safeParse({
      screenshotId: uuid,
      width: 1280,
      height: 720,
    }).success).toBe(true);
    expect(AnnotationCaptureResultSchema.safeParse({ screenshotId: 'bad', width: 0, height: 720 }).success).toBe(false);
  });
});

describe('命令 payload schema', () => {
  it('StartTabCapture：sessionId 必须 UUID、streamId 非空', () => {
    expect(StartTabCaptureSchema.safeParse({ sessionId: uuid, streamId: 'a' }).success).toBe(true);
    expect(StartTabCaptureSchema.safeParse({ sessionId: 'bad', streamId: 'a' }).success).toBe(false);
    expect(StartTabCaptureSchema.safeParse({ sessionId: uuid, streamId: '' }).success).toBe(false);
  });

  it('StartDisplayCapture', () => {
    expect(StartDisplayCaptureSchema.safeParse({ sessionId: uuid }).success).toBe(true);
    expect(StartDisplayCaptureSchema.safeParse({ sessionId: 'bad' }).success).toBe(false);
  });

  it('EngineControl / StopSession', () => {
    expect(EngineControlSchema.safeParse({ sessionId: uuid }).success).toBe(true);
    expect(StopSessionSchema.safeParse({ sessionId: uuid, reason: 'finish' }).success).toBe(true);
    expect(StopSessionSchema.safeParse({ sessionId: uuid, reason: 'destroy' }).success).toBe(false);
  });

  it('StartSession（panel）', () => {
    const ok = StartSessionSchema.safeParse({
      mode: 'tab',
      outputTemplateId: 'builtin:walkthrough-review',
    });
    expect(ok.success).toBe(true);
    expect(StartSessionSchema.safeParse({ mode: 'window', outputTemplateId: 'x' }).success).toBe(false);
    expect(StartSessionSchema.safeParse({ mode: 'screen' }).success).toBe(false);
  });

  it('MicPermissionResult', () => {
    expect(MicPermissionResultSchema.safeParse({ granted: true }).success).toBe(true);
    expect(
      MicPermissionResultSchema.safeParse({ granted: false, error: 'denied' }).success,
    ).toBe(true);
    expect(MicPermissionResultSchema.safeParse({ granted: 'yes' }).success).toBe(false);
  });
});
