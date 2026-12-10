import { describe, expect, it } from 'vitest';
import {
  classifyRecordingFailure,
  controlsForState,
  resolveCaptureMode,
} from '../src/background/statusPoll';
import { countdownLabel, nextCountdownDecision, recordingStartPayload } from '../src/probe/recordingCountdown';
import { humanizeError } from '../src/shared/humanizeToolUi';
import { StartSessionSchema } from '../src/shared/protocol';

describe('controlsForState（popup 按钮按状态切换；真机 bug：暂停后没有「继续」按钮）', () => {
  it('recording → 暂停 / 完成 / 取消', () => {
    expect(controlsForState('recording')).toEqual(['pause', 'finish', 'cancel']);
  });

  it('paused → 继续 / 完成 / 取消（不得再显示「暂停」）', () => {
    expect(controlsForState('paused')).toEqual(['resume', 'finish', 'cancel']);
  });

  it('preparing → 仅取消；processing → 无死取消按钮', () => {
    expect(controlsForState('preparing')).toEqual(['cancel']);
    expect(controlsForState('processing')).toEqual([]);
  });

  it('idle / ready / failed / cancelled / 未知 → 无控制按钮', () => {
    for (const s of ['idle', 'ready', 'failed', 'cancelled', 'bogus', undefined]) {
      expect(controlsForState(s)).toEqual([]);
    }
  });
});

describe('popup protectedPage mode & failure humanization (V3 Phase 5)', () => {
  it('forces screen mode when protectedPage is true and respects user choice otherwise', () => {
    expect(resolveCaptureMode('tab', true)).toBe('screen');
    expect(resolveCaptureMode('screen', true)).toBe('screen');
    expect(resolveCaptureMode('tab', false)).toBe('tab');
    expect(resolveCaptureMode('screen', false)).toBe('screen');
  });

  it('humanizes recording failure details without exposing [wl:...] internal prefixes', () => {
    const micErr = humanizeError('[wl:mic] 用户拒绝了麦克风授权');
    expect(micErr).not.toContain('[wl:');
    expect(micErr.length).toBeGreaterThan(0);

    const startErr = humanizeError('[wl:start] 模式 A 缺少 streamId：Extension has not been invoked');
    expect(startErr).not.toContain('[wl:');

    const offscreenErr = humanizeError('[wl:offscreen] 引擎就绪握手超时（10000ms）');
    expect(offscreenErr).not.toContain('[wl:');
  });

  it('classifies recording failure causes for contextual recovery actions', () => {
    expect(classifyRecordingFailure('[wl:mic] NotAllowedError')).toBe('mic');
    expect(classifyRecordingFailure('Cannot capture a tab with an active stream')).toBe('tab');
    expect(classifyRecordingFailure('Unexpected disk error')).toBe('other');
  });
});

describe('popup countdown keyboard controls', () => {
  it('lets Space skip and Escape cancel while leaving unrelated keys alone', () => {
    expect(nextCountdownDecision(' ')).toBe('skip');
    expect(nextCountdownDecision('Escape')).toBe('cancel');
    expect(nextCountdownDecision('Enter')).toBeUndefined();
  });

  it('labels each countdown beat and its completion', () => {
    expect([countdownLabel(3), countdownLabel(2), countdownLabel(1), countdownLabel(0)]).toEqual(['3', '2', '1', '开始']);
  });
});

describe('popup recording request', () => {
  it('omits an empty device selection so the default microphone can start a recording', () => {
    const input = { mode: 'screen' as const, outputTemplateId: 'builtin:auto-smart', micDeviceId: '' };
    expect(StartSessionSchema.parse(recordingStartPayload(input))).not.toHaveProperty('micDeviceId');
    expect(StartSessionSchema.parse(recordingStartPayload({ ...input, micDeviceId: 'usb-mic' })))
      .toHaveProperty('micDeviceId', 'usb-mic');
  });
});
