interface IgnoreMarkerNode {
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

function hasIgnoreMarker(value: unknown): value is IgnoreMarkerNode {
  return typeof value === 'object' && value !== null;
}

export function isIgnoredTarget(
  target: unknown,
  composedPath: readonly unknown[] = [],
): boolean {
  const candidates = [target, ...composedPath];
  for (const candidate of candidates) {
    if (!hasIgnoreMarker(candidate)) continue;
    if (candidate.getAttribute?.('data-walkthrough-ignore') === 'true') return true;
    if (candidate.closest?.('[data-walkthrough-ignore="true"]') != null) return true;
  }
  return false;
}
