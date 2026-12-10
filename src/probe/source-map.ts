export interface SourceMapLike {
  version: number;
  sourceRoot?: string;
  sources: string[];
  names?: string[];
  mappings: string;
}

export interface SourceFrame {
  filePath: string;
  line: number;
  column?: number;
}

export interface GeneratedSourceFrame {
  filePath: string;
  line: number;
  column: number;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeVlq(segment: string): number[] | undefined {
  const values: number[] = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    const digit = BASE64.indexOf(char);
    if (digit < 0) return undefined;
    if (shift > 30) return undefined;
    value += (digit & 31) * 2 ** shift;
    if ((digit & 32) !== 0) {
      shift += 5;
      continue;
    }
    const negative = value % 2 === 1;
    const decoded = Math.floor(value / 2);
    values.push(negative ? -decoded : decoded);
    value = 0;
    shift = 0;
  }
  return shift === 0 ? values : undefined;
}

export function parseGeneratedStackFrames(stack: string): GeneratedSourceFrame[] {
  const frames: GeneratedSourceFrame[] = [];
  const lines = stack.slice(0, 8_192).split('\n', 26);
  const reactStack = lines[0]?.trim() === 'Error: react-stack-top-frame';
  for (const frame of lines.slice(reactStack ? 2 : 0)) {
    if (reactStack && frame.includes('react_stack_bottom_frame')) break;
    const match = /(?:^|\(|\s|@)([^\s()]+):(\d+):(\d+)\)?\s*$/.exec(frame.trim());
    if (!match) continue;
    const line = Number(match[2]);
    const column = Number(match[3]);
    if (Number.isSafeInteger(line) && Number.isSafeInteger(column) && line > 0 && column > 0) {
      frames.push({ filePath: match[1]!, line, column: column - 1 });
    }
  }
  return frames;
}

function resolveSource(sourceRoot: string, source: string): string {
  if (source.startsWith('/') || /^(?:https?|file|webpack|vite):\/\//.test(source)) return source;
  if (/^(?:https?|file|webpack|vite):\/\//.test(sourceRoot)) {
    try {
      return new URL(source, sourceRoot.endsWith('/') ? sourceRoot : `${sourceRoot}/`).toString();
    } catch {
      return `${sourceRoot.replace(/\/$/, '')}/${source}`;
    }
  }
  return [sourceRoot.replace(/\/$/, ''), source.replace(/^\//, '')].filter(Boolean).join('/');
}

export function parseSourceMapStackFrame(
  stack: string,
  map: SourceMapLike,
  sourceRoot = map.sourceRoot ?? '',
): SourceFrame | undefined {
  const [frame] = parseGeneratedStackFrames(stack);
  return frame ? mapSourceFrame(frame, map, sourceRoot) : undefined;
}

export function mapSourceFrame(
  frame: GeneratedSourceFrame,
  map: SourceMapLike,
  sourceRoot = map.sourceRoot ?? '',
): SourceFrame | undefined {
  if (map.version !== 3) return undefined;
  const generatedLines = map.mappings.split(';');
  if (frame.line > generatedLines.length) return undefined;

  let previousSource = 0;
  let previousOriginalLine = 0;
  let previousOriginalColumn = 0;
  let matched: { sourceIndex: number; line: number; column: number } | undefined;

  for (let lineIndex = 0; lineIndex < frame.line; lineIndex += 1) {
    let generatedColumn = 0;
    const segments = generatedLines[lineIndex]?.split(',') ?? [];
    for (const segment of segments) {
      if (!segment) continue;
      const decoded = decodeVlq(segment);
      if (!decoded || (decoded.length !== 1 && decoded.length !== 4 && decoded.length !== 5)) return undefined;
      generatedColumn += decoded[0] ?? 0;
      const isQueryLine = lineIndex === frame.line - 1;
      if (isQueryLine && generatedColumn > frame.column) break;
      if (decoded.length === 1) {
        if (isQueryLine) matched = undefined;
        continue;
      }

      previousSource += decoded[1] ?? 0;
      previousOriginalLine += decoded[2] ?? 0;
      previousOriginalColumn += decoded[3] ?? 0;
      if (
        isQueryLine &&
        previousSource >= 0 &&
        previousSource < map.sources.length &&
        previousOriginalLine >= 0 &&
        previousOriginalColumn >= 0
      ) {
        matched = {
          sourceIndex: previousSource,
          line: previousOriginalLine + 1,
          column: previousOriginalColumn,
        };
      }
    }
  }

  if (!matched) return undefined;
  const source = map.sources[matched.sourceIndex];
  if (!source) return undefined;
  return {
    filePath: resolveSource(sourceRoot, source),
    line: matched.line,
    column: matched.column,
  };
}
