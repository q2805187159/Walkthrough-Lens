import { describe, expect, it, vi } from 'vitest';
import { getFrameworkSourceHint, type SourceElementLike, type SourceFiberLike } from '../src/probe/framework-source';

function element(fiber?: SourceFiberLike, extra: Record<string, unknown> = {}): SourceElementLike {
  return {
    parentElement: null,
    ...(fiber ? { [`__reactFiber$test`]: fiber } : {}),
    ...extra,
  };
}

describe('framework source hint extraction', () => {
  it('reads React 18 _debugSource and the owning component stack', async () => {
    function CheckoutForm() {}
    const parent: SourceFiberLike = { type: CheckoutForm, return: null };
    const fiber: SourceFiberLike = {
      type: 'button',
      _debugSource: { fileName: 'src/CheckoutForm.tsx', lineNumber: 42, columnNumber: 7 },
      return: parent,
    };

    await expect(getFrameworkSourceHint(element(fiber))).resolves.toEqual({
      framework: 'react18',
      componentStack: ['CheckoutForm'],
      filePath: 'src/CheckoutForm.tsx',
      line: 42,
      column: 7,
      resolutionMethod: 'debugSource',
    });
  });

  it('maps React 19 _debugStack through the page source map resolver', async () => {
    function CheckoutPanel() {}
    const fiber: SourceFiberLike = {
      type: CheckoutPanel,
      _debugStack: new Error('render'),
      return: null,
    };
    const resolveStack = vi.fn(async () => ({ filePath: 'src/CheckoutPanel.tsx', line: 28, column: 5 }));

    await expect(getFrameworkSourceHint(element(fiber), resolveStack)).resolves.toMatchObject({
      framework: 'react19',
      componentStack: ['CheckoutPanel'],
      filePath: 'src/CheckoutPanel.tsx',
      line: 28,
      column: 5,
      resolutionMethod: 'debugStack_sourcemap',
    });
    expect(resolveStack).toHaveBeenCalledWith(expect.stringContaining('Error: render'));
  });

  it('falls back to the React owner stack when the host stack cannot map', async () => {
    function CheckoutPanel() {}
    const owner: SourceFiberLike = { type: CheckoutPanel, _debugStack: 'owner stack' };
    const fiber: SourceFiberLike = { type: 'button', _debugStack: 'host stack', _debugOwner: owner };
    const resolveStack = async (stack: string) => stack === 'owner stack'
      ? { filePath: 'src/CheckoutPanel.tsx', line: 28 }
      : undefined;
    await expect(getFrameworkSourceHint(element(fiber), resolveStack)).resolves.toMatchObject({
      framework: 'react19',
      componentStack: ['CheckoutPanel'],
      filePath: 'src/CheckoutPanel.tsx',
    });
  });

  it('reads Vue 3 type.__file and Vue 2 __vue__ component files', async () => {
    await expect(getFrameworkSourceHint(element(undefined, {
      __vueParentComponent: { type: { name: 'CheckoutView', __file: '/src/CheckoutView.vue' }, parent: null },
    }))).resolves.toMatchObject({
      framework: 'vue3',
      componentStack: ['CheckoutView'],
      filePath: '/src/CheckoutView.vue',
      resolutionMethod: 'vue_sfc',
    });

    await expect(getFrameworkSourceHint(element(undefined, {
      __vue__: { $options: { name: 'LegacyCheckout', __file: '/src/LegacyCheckout.vue' } },
    }))).resolves.toMatchObject({
      framework: 'vue2',
      componentStack: ['LegacyCheckout'],
      filePath: '/src/LegacyCheckout.vue',
      resolutionMethod: 'vue_sfc',
    });
  });

  it('degrades React production fibers to component names without inventing a file path', async () => {
    function MinifiedCheckout() {}
    const fiber: SourceFiberLike = { type: MinifiedCheckout, return: null };

    await expect(getFrameworkSourceHint(element(fiber))).resolves.toEqual({
      framework: 'unknown',
      componentStack: ['MinifiedCheckout'],
      resolutionMethod: 'fallback_dom',
    });
  });
});
