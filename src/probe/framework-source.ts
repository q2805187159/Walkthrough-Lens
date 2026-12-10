import type { SourceHint } from '../types/schema';
import type { SourceFrame } from './source-map';

export interface SourceFiberLike {
  type?: unknown;
  elementType?: unknown;
  return?: SourceFiberLike | null;
  _debugSource?: {
    fileName?: string;
    lineNumber?: number;
    columnNumber?: number;
  };
  _debugStack?: string | { stack?: string };
  _debugOwner?: SourceFiberLike | null;
}

export interface SourceElementLike {
  parentElement: SourceElementLike | null;
  [key: string]: unknown;
}

export type ResolveSourceStack = (stack: string) => Promise<SourceFrame | undefined>;

interface VueComponentLike {
  type?: { name?: string; __name?: string; __file?: string };
  parent?: VueComponentLike | null;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined;
}

function findReactFiber(element: SourceElementLike): SourceFiberLike | undefined {
  let current: SourceElementLike | null = element;
  while (current) {
    const key = Object.getOwnPropertyNames(current).find((name) => name.startsWith('__reactFiber$'));
    const fiber = key ? current[key] : undefined;
    if (typeof fiber === 'object' && fiber !== null) return fiber as SourceFiberLike;
    current = current.parentElement;
  }
  return undefined;
}

function componentName(value: unknown): string | undefined {
  if (typeof value === 'function') {
    const component = value as { displayName?: string; name?: string };
    return component.displayName || component.name || undefined;
  }
  const object = objectValue(value);
  if (!object) return undefined;
  const render = objectValue(object.render);
  const nestedType = objectValue(object.type);
  const name = object.displayName ?? object.name ?? render?.displayName ?? render?.name ??
    nestedType?.displayName ?? nestedType?.name;
  return typeof name === 'string' && name.length > 0 ? name : undefined;
}

function reactOwners(fiber: SourceFiberLike): SourceFiberLike[] {
  const owners: SourceFiberLike[] = [];
  const candidates = [fiber];
  while (candidates.length && owners.length < 16) {
    const owner = candidates.shift();
    if (!owner || owners.includes(owner)) continue;
    owners.push(owner);
    if (owner._debugOwner) candidates.push(owner._debugOwner);
    if (owner.return) candidates.push(owner.return);
  }
  return owners;
}

function stackText(value: SourceFiberLike['_debugStack']): string | undefined {
  if (typeof value === 'string') return value;
  const stack = objectValue(value)?.stack;
  return typeof stack === 'string' ? stack : undefined;
}

function vue3Source(element: SourceElementLike): SourceHint | undefined {
  let current: SourceElementLike | null = element;
  while (current) {
    const instance = objectValue(current.__vueParentComponent) as VueComponentLike | undefined;
    if (instance?.type) {
      const componentStack: string[] = [];
      let owner: VueComponentLike | null | undefined = instance;
      for (let depth = 0; owner && depth < 16 && componentStack.length < 8; depth += 1) {
        const name = owner.type?.name ?? owner.type?.__name;
        if (name && !componentStack.includes(name)) componentStack.push(name);
        owner = owner.parent;
      }
      return {
        framework: 'vue3',
        componentStack,
        ...(instance.type.__file ? { filePath: instance.type.__file } : {}),
        resolutionMethod: instance.type.__file ? 'vue_sfc' : 'fallback_dom',
      };
    }
    current = current.parentElement;
  }
  return undefined;
}

function vue2Source(element: SourceElementLike): SourceHint | undefined {
  let current: SourceElementLike | null = element;
  while (current) {
    const instance = objectValue(current.__vue__);
    const options = objectValue(instance?.$options);
    if (instance && options) {
      const name = typeof options.name === 'string' ? options.name : undefined;
      const filePath = typeof options.__file === 'string' ? options.__file : undefined;
      return {
        framework: 'vue2',
        componentStack: name ? [name] : [],
        ...(filePath ? { filePath } : {}),
        resolutionMethod: filePath ? 'vue_sfc' : 'fallback_dom',
      };
    }
    current = current.parentElement;
  }
  return undefined;
}

export async function getFrameworkSourceHint(
  element: SourceElementLike,
  resolveStack?: ResolveSourceStack,
): Promise<SourceHint> {
  const fiber = findReactFiber(element);
  if (fiber) {
    const owners = reactOwners(fiber);
    const componentStack = [...new Set(owners.flatMap((owner) => {
      const name = componentName(owner.type) ?? componentName(owner.elementType);
      return name ? [name] : [];
    }))].slice(0, 8);
    for (const owner of owners) {
      const source = owner._debugSource;
      if (source?.fileName && typeof source.lineNumber === 'number') {
        return {
          framework: 'react18',
          componentStack,
          filePath: source.fileName,
          line: source.lineNumber,
          ...(typeof source.columnNumber === 'number' ? { column: source.columnNumber } : {}),
          resolutionMethod: 'debugSource',
        };
      }
    }

    const stacks = [...new Set(owners.map((owner) => stackText(owner._debugStack)).filter(Boolean))];
    if (stacks.length > 0) {
      const fallback: SourceHint = {
        framework: 'react19',
        componentStack,
        resolutionMethod: 'fallback_dom',
      };
      if (!resolveStack) return fallback;
      const lookups = stacks.slice(0, 4).map(async (stack) => {
        try {
          return await resolveStack(stack!);
        } catch {
          return undefined;
        }
      });
      for (const lookup of lookups) {
        const mapped = await lookup;
        if (mapped) return { ...fallback, ...mapped, resolutionMethod: 'debugStack_sourcemap' };
      }
      return fallback;
    }

    return {
      framework: 'unknown',
      componentStack,
      resolutionMethod: 'fallback_dom',
    };
  }

  return vue3Source(element) ?? vue2Source(element) ?? {
    framework: 'unknown',
    componentStack: [],
    resolutionMethod: 'fallback_dom',
  };
}
