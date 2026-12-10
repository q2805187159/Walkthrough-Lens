import { describe, expect, it, vi } from 'vitest';
import { startLocalCaptionRecognition, type LocalRecognition } from '../src/media/localCaptions';

function fakeRecognition(status = 'available') {
  const start = vi.fn();
  const abort = vi.fn();
  let instance: LocalRecognition | undefined;
  const register = (value: LocalRecognition) => { instance = value; };
  class Recognition implements LocalRecognition {
    static available = vi.fn(async () => status);
    lang = '';
    processLocally = false;
    continuous = false;
    interimResults = false;
    onresult: LocalRecognition['onresult'] = null;
    onerror: LocalRecognition['onerror'] = null;
    onend: LocalRecognition['onend'] = null;
    constructor() { register(this); }
    start = start;
    abort = abort;
  }
  return { Recognition, start, abort, instance: () => instance };
}

describe('local-only live captions', () => {
  const track = { kind: 'audio', readyState: 'live' } as MediaStreamTrack;

  it('only starts after a local language pack is verified and uses the existing audio track', async () => {
    const fake = fakeRecognition();
    const words = vi.fn();
    const stop = startLocalCaptionRecognition(fake.Recognition, track, 'zh-CN', words);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledWith(track));
    expect(fake.Recognition.available).toHaveBeenCalledWith({ langs: ['zh-CN'], processLocally: true });
    expect(fake.instance()).toMatchObject({ lang: 'zh-CN', processLocally: true });
    fake.instance()?.onresult?.({ results: [[{ transcript: '  实际字幕  ' }]] });
    expect(words).toHaveBeenCalledWith('实际字幕');
    stop();
    expect(fake.abort).toHaveBeenCalled();
    expect(words).toHaveBeenLastCalledWith('');
  });

  it('never starts a network recognition or language installation when a pack is unavailable', async () => {
    for (const status of ['unavailable', 'downloadable', 'downloading']) {
      const fake = fakeRecognition(status);
      const stop = startLocalCaptionRecognition(fake.Recognition, track, 'zh-CN', vi.fn());
      await Promise.resolve();
      expect(fake.start).not.toHaveBeenCalled();
      stop();
    }
  });

  it('does not start a result which arrives after pause or teardown', async () => {
    const fake = fakeRecognition();
    const stop = startLocalCaptionRecognition(fake.Recognition, track, 'zh-CN', vi.fn());
    stop();
    await vi.waitFor(() => expect(fake.Recognition.available).toHaveBeenCalled());
    expect(fake.start).not.toHaveBeenCalled();
  });
});
