interface LocalPath {
  volume: string;
  segments: string[];
  absolute: boolean;
}

function parseLocalPath(value: string): LocalPath | undefined {
  const path = value.trim().replaceAll('\\', '/');
  if (!path || path.startsWith('//') ||
    [...path].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return;
  const volume = /^[A-Za-z]:\//.exec(path)?.[0].slice(0, 2) ?? '';
  const rest = volume ? path.slice(2) : path;
  if (rest.includes(':')) return undefined;
  const segments = rest.split('/').filter((part) => part !== '' && part !== '.');
  if (segments.some((part) => /^(?:\.|%2e){1,2}$/i.test(part) || /%(?:2f|5c)/i.test(part))) {
    return undefined;
  }
  return { volume, segments, absolute: rest.startsWith('/') };
}

export function codeLocationLabel(filePath: string, line?: number): string {
  return line !== undefined && Number.isSafeInteger(line) && line > 0 ? `${filePath}:${line}` : filePath;
}

export function vscodeLocationHref(root: string | undefined, filePath: string, line?: number): string | undefined {
  const base = root && parseLocalPath(root);
  const target = parseLocalPath(filePath);
  if (!base || !base.absolute || !target || target.segments.length === 0) return;

  const windows = Boolean(base.volume);
  const same = (first: string, second: string | undefined) =>
    windows ? first.toLowerCase() === second?.toLowerCase() : first === second;
  if (target.absolute && (!same(base.volume, target.volume) ||
    !base.segments.every((part, index) => same(part, target.segments[index])))) return;

  const relative = target.absolute ? target.segments.slice(base.segments.length) : target.segments;
  if (relative.length === 0) return;
  const segments = [...base.segments, ...relative];
  if (windows && segments.some((part) => /[. ]$|[<>"|?*]/u.test(part))) return;
  const encoded = segments.map(encodeURIComponent).join('/');
  return `vscode://file/${base.volume ? `${base.volume}/` : ''}${codeLocationLabel(encoded, line)}`;
}
