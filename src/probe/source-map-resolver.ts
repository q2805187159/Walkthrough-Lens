import {
  mapSourceFrame,
  parseGeneratedStackFrames,
  type SourceFrame,
  type SourceMapLike,
} from './source-map';

export interface SourceMapFetchResponse {
  ok: boolean;
  text(): Promise<string>;
}

export interface SourceMapResolverOptions {
  pageUrl: string;
  isLoadedScript(url: string): boolean;
  fetchText(url: string, init: RequestInit, maxBytes: number): Promise<SourceMapFetchResponse>;
  signal?: AbortSignal;
}

const SCRIPT_LIMIT = 4 * 1024 * 1024;
const MAP_LIMIT = 8 * 1024 * 1024;
const MAX_LOOKUPS = 40;

export async function readSourceMapResponse(
  response: Response,
  maxBytes: number,
): Promise<SourceMapFetchResponse> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    return { ok: false, text: async () => '' };
  }
  return {
    ok: true,
    async text() {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let transferred = 0;
      let text = '';
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return text + decoder.decode();
          transferred += chunk.value.byteLength;
          if (transferred > maxBytes) {
            await reader.cancel();
            return '';
          }
          text += decoder.decode(chunk.value, { stream: true });
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
}

function sourceMapShape(value: unknown): SourceMapLike | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const map = value as Partial<SourceMapLike>;
  if (map.version !== 3 || !Array.isArray(map.sources) || typeof map.mappings !== 'string') return undefined;
  if (!map.sources.every((source) => typeof source === 'string')) return undefined;
  if (map.sourceRoot !== undefined && typeof map.sourceRoot !== 'string') return undefined;
  return {
    version: map.version,
    sourceRoot: map.sourceRoot,
    sources: map.sources,
    mappings: map.mappings,
  };
}

function decodeDataSourceMap(url: string): string | undefined {
  const comma = url.indexOf(',');
  if (comma < 0) return undefined;
  const metadata = url.slice(0, comma);
  const content = url.slice(comma + 1);
  try {
    if (metadata.endsWith(';base64')) {
      const binary = atob(content);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(content);
  } catch {
    return undefined;
  }
}

function sourceMappingUrl(source: string): string | undefined {
  const trimmed = source.trimEnd();
  const lastLine = trimmed.slice(trimmed.lastIndexOf('\n') + 1).trimStart();
  return /^\/\/[#@]\s*sourceMappingURL\s*=\s*(\S+)$/u.exec(lastLine)?.[1] ??
    /\/\*[#@][^\S\r\n]*sourceMappingURL[^\S\r\n]*=[^\S\r\n]*([^\s*]+)[^\S\r\n]*\*\/$/u.exec(trimmed)?.[1];
}

export function createSourceMapResolver(options: SourceMapResolverOptions): (stack: string) => Promise<SourceFrame | undefined> {
  const page = new URL(options.pageUrl);
  const maps = new Map<string, Promise<SourceMapLike | undefined>>();

  async function loadMap(scriptUrl: string): Promise<SourceMapLike | undefined> {
    try {
      const timeout = AbortSignal.timeout(1_000);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const init: RequestInit = {
        credentials: 'omit',
        redirect: 'error',
        mode: 'same-origin',
        referrerPolicy: 'no-referrer',
        signal,
      };
      const scriptResponse = await options.fetchText(scriptUrl, init, SCRIPT_LIMIT);
      if (!scriptResponse.ok || signal.aborted) return undefined;
      const text = await scriptResponse.text();
      if (text.length > SCRIPT_LIMIT || signal.aborted) return undefined;
      const directive = sourceMappingUrl(text);
      if (!directive) return undefined;

      if (directive.startsWith('data:')) {
        const data = decodeDataSourceMap(directive);
        return data ? sourceMapShape(JSON.parse(data)) : undefined;
      }

      const mapUrl = new URL(directive, scriptUrl);
      if (mapUrl.origin !== page.origin || mapUrl.username || mapUrl.password || !mapUrl.pathname.endsWith('.map')) {
        return undefined;
      }
      const mapResponse = await options.fetchText(mapUrl.href, init, MAP_LIMIT);
      if (!mapResponse.ok) return undefined;
      const mapText = await mapResponse.text();
      return mapText.length <= MAP_LIMIT ? sourceMapShape(JSON.parse(mapText)) : undefined;
    } catch {
      return undefined;
    }
  }

  return async (stack) => {
    if (options.signal?.aborted) return undefined;
    const candidates = parseGeneratedStackFrames(stack).flatMap((frame) => {
      try {
        const script = new URL(frame.filePath, page.href);
        script.hash = '';
        if (
          script.origin !== page.origin || script.username || script.password ||
          !options.isLoadedScript(script.href)
        ) return [];
        return [{ frame, url: script.href }];
      } catch {
        return [];
      }
    }).slice(0, 8);
    const lookups = candidates.map(({ frame, url }) => {
      let mapRequest = maps.get(url);
      if (!mapRequest && maps.size < MAX_LOOKUPS) {
        mapRequest = loadMap(url);
        maps.set(url, mapRequest);
      }
      return mapRequest?.then((map) => map && mapSourceFrame(frame, map));
    });
    for (const lookup of lookups) {
      const mapped = await lookup;
      if (mapped && !options.signal?.aborted) return mapped;
    }
    return undefined;
  };
}
