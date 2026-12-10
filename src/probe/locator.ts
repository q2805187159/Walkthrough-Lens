import { finder } from '@medv/finder';

interface LabelLike {
  textContent?: string | null;
}

interface LocatorElementLike extends Element {
  labels?: ArrayLike<LabelLike> | null;
}

const INTERACTIVE_ROLES = new Set([
  'button', 'checkbox', 'combobox', 'link', 'listbox', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'searchbox',
  'slider', 'spinbutton', 'switch', 'tab', 'textbox', 'treeitem',
]);
const CONTENT_NAME_ROLES = new Set([
  'button', 'cell', 'checkbox', 'columnheader', 'gridcell', 'heading',
  'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option',
  'radio', 'row', 'rowheader', 'switch', 'tab', 'tooltip', 'treeitem',
]);

function quote(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n')}'`;
}

function normalizeName(text: string | null | undefined): string {
  return (text ?? '').trim().replace(/\s+/g, ' ');
}

function asElement(node: EventTarget | null): Element | undefined {
  if (node && 'tagName' in node && typeof node.tagName === 'string') return node as Element;
}

function explicitRole(element: Element): string | undefined {
  return element.getAttribute('role')?.trim().split(/\s+/, 1)[0] || undefined;
}

function inputType(element: Element): string {
  return (element as HTMLInputElement).type || element.getAttribute('type')?.toLowerCase() || 'text';
}

const LEAF_ICON_TAGS = new Set([
  'path', 'svg', 'circle', 'rect', 'line', 'polygon', 'use', 'polyline', 'ellipse', 'g', 'i', 'span',
]);

function isSemanticInteractive(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  return (
    (tag === 'input' && inputType(element) !== 'hidden') ||
    (tag === 'a' && element.hasAttribute('href')) ||
    ['button', 'select', 'textarea', 'summary'].includes(tag) ||
    INTERACTIVE_ROLES.has(explicitRole(element) ?? '')
  );
}

function hasPointerCursor(element: Element): boolean {
  try {
    if (typeof globalThis.getComputedStyle === 'function') {
      const style = globalThis.getComputedStyle(element);
      if (style?.cursor === 'pointer') return true;
    }
  } catch {
    // Mock elements in Node unit tests may not be real DOM Nodes.
  }
  const inlineCursor = (element as HTMLElement).style?.cursor;
  return inlineCursor === 'pointer';
}

function isFocusableOrTestId(element: Element): boolean {
  if (element.hasAttribute('data-testid')) return true;
  const htmlEl = element as HTMLElement;
  if (typeof htmlEl.tabIndex === 'number' && htmlEl.tabIndex >= 0) return true;
  const rawTabIndex = element.getAttribute('tabindex');
  return rawTabIndex !== null && Number.isFinite(Number(rawTabIndex)) && Number(rawTabIndex) >= 0;
}

function isCompactClickableContainer(element: Element): boolean {
  if (typeof element.getBoundingClientRect !== 'function') return true;
  const rect = element.getBoundingClientRect();
  const vw =
    (typeof document !== 'undefined' && document.documentElement?.clientWidth) ||
    (typeof window !== 'undefined' && window.innerWidth) ||
    1280;
  const vh =
    (typeof document !== 'undefined' && document.documentElement?.clientHeight) ||
    (typeof window !== 'undefined' && window.innerHeight) ||
    720;
  return rect.width < vw * 0.6 && rect.height < vh * 0.5;
}

export function findInteractionTarget(
  path: readonly EventTarget[],
  fallback: EventTarget | null,
): Element | undefined {
  const elements: Element[] = [];
  for (const node of path) {
    const element = asElement(node);
    if (!element) continue;
    elements.push(element);
    if (isSemanticInteractive(element)) return element;
  }
  const firstElement = elements[0] ?? asElement(fallback);
  if (!firstElement) return undefined;

  const firstTag = firstElement.tagName.toLowerCase();
  if (LEAF_ICON_TAGS.has(firstTag)) {
    const ancestors: Element[] = [];
    if (elements.length > 1) {
      ancestors.push(...elements.slice(1, 5));
    } else {
      let current = firstElement.parentElement;
      while (current && ancestors.length < 4) {
        ancestors.push(current);
        current = current.parentElement;
      }
    }
    for (const ancestor of ancestors) {
      if (isSemanticInteractive(ancestor)) return ancestor;
      if (
        (hasPointerCursor(ancestor) || isFocusableOrTestId(ancestor)) &&
        isCompactClickableContainer(ancestor)
      ) {
        return ancestor;
      }
    }
  }
  return firstElement;
}

function contentName(node: Node, depth = 0): string {
  if (depth >= 24) return '';
  const element = asElement(node);
  if (depth > 0 && element) {
    const tag = element.tagName.toLowerCase();
    if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true' ||
      tag === 'style' || tag === 'script') return '';
    if (tag === 'img') return element.getAttribute('alt') ?? '';
  }
  if (!node.childNodes?.length) return node.textContent ?? '';
  let text = '';
  for (const child of node.childNodes) text += contentName(child, depth + 1);
  return text;
}

function labelsFor(element: LocatorElementLike): string[] {
  const reference = element.getAttribute('aria-labelledby');
  if (reference) {
    const root = element.getRootNode() as Document | ShadowRoot;
    const labels = reference.trim().split(/\s+/).flatMap((id) => {
      const label = root.getElementById?.(id);
      return label ? [normalizeName(contentName(label))] : [];
    });
    if (labels.length > 0) return labels;
  }
  const ariaLabel = normalizeName(element.getAttribute('aria-label'));
  if (ariaLabel) return [ariaLabel];
  return Array.from(element.labels ?? [], (label) => normalizeName(label.textContent)).filter(Boolean);
}

function accessibleName(element: LocatorElementLike, role: string, labels: string[]): string {
  if (labels.length > 0) return labels.filter(Boolean).join(' ');
  const tag = element.tagName.toLowerCase();
  if (tag === 'img' || (tag === 'input' && inputType(element) === 'image')) {
    return normalizeName(element.getAttribute('alt') ?? element.getAttribute('title'));
  }
  if (tag === 'input' && role === 'button') {
    return normalizeName(element.getAttribute('value') ?? element.getAttribute('title'));
  }
  const content = CONTENT_NAME_ROLES.has(role) ? normalizeName(contentName(element)) : '';
  return content || normalizeName(element.getAttribute('title'));
}

function implicitRole(element: LocatorElementLike): string | undefined {
  const tag = element.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a' && element.hasAttribute('href')) return 'link';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') {
    return element.hasAttribute('multiple') || Number(element.getAttribute('size')) > 1 ? 'listbox' : 'combobox';
  }
  if (tag === 'option') return 'option';
  if (tag === 'img' && element.getAttribute('alt')) return 'img';
  if (tag === 'nav') return 'navigation';
  if (tag === 'main') return 'main';
  if (tag === 'form' && (element.getAttribute('aria-label') || element.getAttribute('aria-labelledby'))) return 'form';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'input') {
    const type = inputType(element);
    if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'range') return 'slider';
    if (type === 'number') return 'spinbutton';
    if (['text', 'search', 'email', 'tel', 'url'].includes(type)) {
      if ((element as HTMLInputElement).list) return 'combobox';
      return type === 'search' ? 'searchbox' : 'textbox';
    }
  }
  return undefined;
}

export function buildPlaywrightLocator(
  element: Element,
  findCss: (element: Element) => string = finder,
): string | undefined {
  const target = element as LocatorElementLike;
  const testId = target.getAttribute('data-testid');
  if (testId) return `getByTestId(${quote(testId)})`;

  const labels = labelsFor(target);
  const role = explicitRole(target) ?? implicitRole(target);
  if (role && role !== 'none' && role !== 'presentation') {
    const name = accessibleName(target, role, labels);
    if (name) return `getByRole(${quote(role)}, { name: ${quote(name)}, exact: true })`;
  }

  const label = labels.find(Boolean);
  if (label) return `getByLabel(${quote(label)}, { exact: true })`;

  const text = normalizeName(target.textContent);
  if (text && text.length <= 80) return `getByText(${quote(text)}, { exact: true })`;

  try {
    const css = findCss(element).trim();
    return css ? `locator(${quote(css)})` : undefined;
  } catch {
    return undefined;
  }
}
