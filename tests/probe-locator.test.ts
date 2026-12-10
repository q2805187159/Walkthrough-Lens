import { describe, expect, it } from 'vitest';
import { buildPlaywrightLocator, findInteractionTarget } from '../src/probe/locator';
import { isIgnoredTarget } from '../src/probe/ignore';
import { isSensitiveField, redactInputValue } from '../src/probe/sensitive';

function element(overrides: Record<string, unknown> = {}) {
  const attributes = new Map<string, string>(Object.entries((overrides.attributes ?? {}) as Record<string, string>));
  return {
    tagName: 'BUTTON',
    type: undefined,
    value: undefined,
    textContent: '',
    dataset: {},
    labels: [],
    parentElement: null,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    hasAttribute: (name: string) => attributes.has(name),
    closest: () => null,
    ...overrides,
  };
}

describe('Playwright semantic locator priority', () => {
  it('prefers data-testid over role, label, text and CSS', () => {
    const target = element({
      tagName: 'BUTTON',
      textContent: 'Save',
      attributes: { 'data-testid': 'save-action', role: 'button', 'aria-label': 'Save changes' },
    }) as unknown as Element;
    expect(buildPlaywrightLocator(target, () => 'main > button:nth-child(2)')).toBe(
      "getByTestId('save-action')",
    );
  });

  it('uses an accessible role before a label or text', () => {
    const target = element({ tagName: 'BUTTON', textContent: 'Continue' }) as unknown as Element;
    expect(buildPlaywrightLocator(target)).toBe("getByRole('button', { name: 'Continue', exact: true })");
  });

  it('resolves the accessible name from aria-labelledby in the target’s tree', () => {
    const labels = new Map([
      ['verb', element({ tagName: 'SPAN', textContent: 'Save' })],
      ['object', element({ tagName: 'SPAN', textContent: 'checkout   changes' })],
    ]);
    const target = element({
      attributes: { 'aria-labelledby': 'verb object', 'aria-label': 'Old label' },
      getRootNode: () => ({ getElementById: (id: string) => labels.get(id) ?? null }),
    }) as unknown as Element;

    expect(buildPlaywrightLocator(target)).toBe(
      "getByRole('button', { name: 'Save checkout changes', exact: true })",
    );
  });

  it('uses an individual referenced label when Playwright cannot address an input by role', () => {
    const labels = new Map([
      ['field', element({ tagName: 'SPAN', textContent: 'Password' })],
      ['hint', element({ tagName: 'SPAN', textContent: 'Required' })],
    ]);
    const target = element({
      tagName: 'INPUT',
      attributes: { type: 'password', 'aria-labelledby': 'field hint' },
      getRootNode: () => ({ getElementById: (id: string) => labels.get(id) ?? null }),
    }) as unknown as Element;

    expect(buildPlaywrightLocator(target)).toBe("getByLabel('Password', { exact: true })");
  });

  it('excludes aria-hidden icon captions from a button’s accessible name', () => {
    const icon = element({
      tagName: 'SVG',
      nodeType: 1,
      attributes: { 'aria-hidden': 'true' },
      textContent: 'Shopping cart icon',
    });
    const target = element({
      textContent: 'Shopping cart icon Place order',
      childNodes: [icon, { nodeType: 3, textContent: 'Place order' }],
    }) as unknown as Element;

    expect(buildPlaywrightLocator(target)).toBe("getByRole('button', { name: 'Place order', exact: true })");
  });

  it.each([
    ['search', 'Search orders', "getByRole('searchbox', { name: 'Search orders', exact: true })"],
    ['password', 'Password', "getByLabel('Password', { exact: true })"],
    ['date', 'Order date', "getByLabel('Order date', { exact: true })"],
    ['image', 'Send order', "getByRole('button', { name: 'Send order', exact: true })"],
  ])('locates the native input type %s by its Playwright semantics', (type, label, expected) => {
    const target = element({
      tagName: 'INPUT',
      attributes: type === 'image' ? { type, alt: label } : { type },
      labels: type === 'image' ? [] : [{ textContent: label }],
    }) as unknown as Element;

    expect(buildPlaywrightLocator(target, () => 'input')).toBe(expected);
  });

  it('uses the submitted button caption for input type submit', () => {
    const target = element({
      tagName: 'INPUT',
      attributes: { type: 'submit', value: 'Place order' },
    }) as unknown as Element;

    expect(buildPlaywrightLocator(target)).toBe("getByRole('button', { name: 'Place order', exact: true })");
  });

  it('uses a label for non-role elements before text and then the unique CSS fallback', () => {
    const labeled = element({ tagName: 'DIV', attributes: { 'aria-label': 'Email address' } }) as unknown as Element;
    expect(buildPlaywrightLocator(labeled)).toBe("getByLabel('Email address', { exact: true })");

    const plain = element({ tagName: 'DIV', textContent: 'Order summary' }) as unknown as Element;
    expect(buildPlaywrightLocator(plain, () => '#order-summary')).toBe(
      "getByText('Order summary', { exact: true })",
    );
  });

  it('uses the shortest unique CSS selector when semantic locators are unavailable', () => {
    const target = element({ tagName: 'DIV' }) as unknown as Element;
    expect(buildPlaywrightLocator(target, () => 'section[data-view="checkout"]')).toBe(
      'locator(\'section[data-view="checkout"]\')',
    );
  });
});

describe('interaction target selection', () => {
  it('records the owning button when the user clicks a nested SVG path', () => {
    const iconPath = element({ tagName: 'path' }) as unknown as Element;
    const icon = element({ tagName: 'svg', attributes: { 'data-testid': 'checkout-icon' } }) as unknown as Element;
    const button = element({ attributes: { 'data-testid': 'checkout-submit' } }) as unknown as Element;
    const fallback = element({ tagName: 'SECTION' }) as unknown as Element;
    const target = findInteractionTarget([iconPath, icon, button], fallback);

    expect(target && buildPlaywrightLocator(target)).toBe("getByTestId('checkout-submit')");
  });

  it('keeps the nearest interactive ARIA element in the composed path', () => {
    const title = element({ tagName: 'SPAN', textContent: 'Open' }) as unknown as Element;
    const item = element({
      tagName: 'DIV',
      attributes: { role: 'menuitem', 'aria-label': 'Open order' },
    }) as unknown as Element;
    const menu = element({ tagName: 'DIV', attributes: { role: 'menu' } }) as unknown as Element;

    const target = findInteractionTarget([title, item, menu], title);
    expect(target && buildPlaywrightLocator(target)).toBe(
      "getByRole('menuitem', { name: 'Open order', exact: true })",
    );
  });

  it('keeps the original page element when the path has no interactive owner', () => {
    const text = element({ tagName: 'SPAN', textContent: 'Order status' }) as unknown as Element;
    const wrapper = element({ tagName: 'DIV' }) as unknown as Element;

    const target = findInteractionTarget([new EventTarget(), text, wrapper], wrapper);
    expect(target && buildPlaywrightLocator(target)).toBe("getByText('Order status', { exact: true })");
  });
});

describe('sensitive form input redaction', () => {
  it.each([
    ['password type', { type: 'password', value: 'secret' }],
    ['revealed current password', { type: 'text', autocomplete: 'current-password', value: 'secret' }],
    ['revealed new password', { type: 'text', autocomplete: 'section-signup new-password', value: 'secret' }],
    ['credit card autocomplete', { type: 'text', autocomplete: 'cc-number', value: '4111111111111111' }],
    ['data-sensitive marker', { type: 'text', attributes: { 'data-sensitive': '' }, value: 'private' }],
  ])('replaces %s with [REDACTED]', (_, props) => {
    const target = element(props);
    expect(isSensitiveField(target)).toBe(true);
    expect(redactInputValue(target)).toBe('[REDACTED]');
  });

  it('preserves ordinary values', () => {
    const target = element({ type: 'text', value: 'hello' });
    expect(isSensitiveField(target)).toBe(false);
    expect(redactInputValue(target)).toBe('hello');
  });
});

describe('extension UI event filtering', () => {
  it('ignores extension UI nodes and descendants marked data-walkthrough-ignore=true', () => {
    const ignoredRoot = { getAttribute: (name: string) => name === 'data-walkthrough-ignore' ? 'true' : null };
    const child = { closest: () => ignoredRoot };
    expect(isIgnoredTarget(child)).toBe(true);
  });

  it('does not ignore page targets without the marker', () => {
    const target = { closest: () => null };
    expect(isIgnoredTarget(target)).toBe(false);
  });
});
