import { z } from 'zod';
import type { StartSession } from '../shared/protocol';

export type CountdownDecision = 'continue' | 'skip' | 'cancel';
export const CountdownUpdateSchema = z.object({
  id: z.uuid(),
  beat: z.number().int().min(0).max(3),
});

export function nextCountdownDecision(key: string): CountdownDecision | undefined {
  if (key === 'Escape') return 'cancel';
  if (key === ' ' || key === 'Spacebar') return 'skip';
  return undefined;
}

export function countdownLabel(value: number): string {
  return value > 0 ? String(value) : '开始';
}

export function recordingStartPayload({ micDeviceId, ...session }: StartSession): StartSession {
  return micDeviceId ? { ...session, micDeviceId } : session;
}

export function createPageCountdown(window: Window) {
  let id: string | undefined;
  let decision: CountdownDecision = 'continue';
  let overlay: HTMLDivElement | undefined;
  let activeLabel: HTMLDivElement | undefined;
  let displayTimeout: number | undefined;
  const hide = () => {
    overlay?.remove();
    overlay = undefined;
    activeLabel = undefined;
    window.clearTimeout(displayTimeout);
    window.removeEventListener('keydown', keydown, true);
  };
  function keydown(event: KeyboardEvent) {
    const next = nextCountdownDecision(event.key);
    if (!event.isTrusted || !next) return;
    decision = next;
    event.preventDefault();
    event.stopImmediatePropagation();
    hide();
  }
  return {
    update(next: z.infer<typeof CountdownUpdateSchema>): CountdownDecision {
      if (next.id !== id) {
        hide();
        id = next.id;
        decision = 'continue';
      }
      if (!next.beat || decision !== 'continue') {
        hide();
        return decision;
      }
      if (!overlay) {
        overlay = window.document.createElement('div');
        overlay.setAttribute('data-walkthrough-ignore', 'true');
        const shadow = overlay.attachShadow({ mode: 'closed' });
        const style = window.document.createElement('style');
        style.textContent = `
          :host { all: initial; }
          .countdown-overlay { box-sizing: border-box; position: fixed; inset: 0px; z-index: 2147483645;
            background: rgba(0, 0, 0, 0.55); backdrop-filter: blur(4px); display: flex;
            flex-direction: column; align-items: center; justify-content: center; gap: 12px;
            pointer-events: none; font-family: system-ui, sans-serif; }
          .countdown-num { box-sizing: border-box; width: 80px; height: 80px; border-radius: 50%;
            border: 4px solid #3b82f6; display: flex; align-items: center; justify-content: center;
            font-size: 32px; font-weight: 700; font-variant-numeric: tabular-nums; color: #fff;
            background: rgba(9, 11, 16, 0.9); box-shadow: 0 0 24px rgba(59, 130, 246, 0.4); }
          .countdown-hint { color: rgba(255, 255, 255, 0.7); font-size: 12px; text-align: center; }
        `;
        const backdrop = window.document.createElement('div');
        backdrop.className = 'countdown-overlay';
        const label = window.document.createElement('div');
        label.className = 'countdown-num';
        label.setAttribute('role', 'status');
        const hint = window.document.createElement('div');
        hint.className = 'countdown-hint';
        hint.textContent = '准备开始录制 · 按 Space 跳过 · Esc 取消';
        backdrop.append(label, hint);
        shadow.append(style, backdrop);
        overlay.setAttribute('data-walkthrough-countdown', '');
        window.document.documentElement.append(overlay);
        window.addEventListener('keydown', keydown, true);
        activeLabel = label;
      }
      if (activeLabel) activeLabel.textContent = countdownLabel(next.beat);
      window.clearTimeout(displayTimeout);
      displayTimeout = window.setTimeout(hide, 1450);
      return decision;
    },
    hide,
  };
}
