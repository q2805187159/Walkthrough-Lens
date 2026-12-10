import { describe, expect, it } from 'vitest';
import { parseSourceMapStackFrame, type SourceMapLike } from '../src/probe/source-map';

describe('Source Map stack frame parsing', () => {
  it('maps a React 19 generated stack frame to its original source path and line', () => {
    const map: SourceMapLike = {
      version: 3,
      sourceRoot: '../src',
      sources: ['components/Checkout.tsx'],
      names: [],
      mappings: 'AAAA',
    };

    expect(parseSourceMapStackFrame(' at Checkout (http://localhost:5173/assets/app.js:1:1)', map)).toEqual({
      filePath: '../src/components/Checkout.tsx',
      line: 1,
      column: 0,
    });
  });

  it('selects the closest preceding generated column mapping on the matching line', () => {
    const map: SourceMapLike = {
      version: 3,
      sources: ['src/page.tsx'],
      names: [],
      mappings: 'AACA;KAAK',
    };

    expect(parseSourceMapStackFrame('at Page (https://app.test/app.js:2:8)', map)).toEqual({
      filePath: 'src/page.tsx',
      line: 2,
      column: 5,
    });
  });

  it('returns undefined when the frame, source, or mapping is unavailable', () => {
    const map: SourceMapLike = { version: 3, sources: ['src/a.ts'], mappings: '' };
    expect(parseSourceMapStackFrame('at fn (app.js:1:1)', map)).toBeUndefined();
    expect(parseSourceMapStackFrame('at fn (http://app.test/app.js:1:1)', map)).toBeUndefined();
  });

  it('leaves source paths absolute and does not map across an unmapped segment', () => {
    const map: SourceMapLike = { version: 3, sources: ['/src/Checkout.tsx'], mappings: 'AAAA,K' };
    expect(parseSourceMapStackFrame('https://app.test/app.js:1:1', map)).toMatchObject({
      filePath: '/src/Checkout.tsx',
    });
    expect(parseSourceMapStackFrame('at Checkout (https://app.test/app.js:1:8)', map)).toBeUndefined();
  });
});
