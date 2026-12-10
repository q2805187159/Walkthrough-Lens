import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useLayoutEffect, useRef } from 'react';
import './assistant-markdown.css';

const tags = [
  'p', 'br', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4',
  'blockquote', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr',
];

function frame(element: Element, className: string) {
  const wrapper = document.createElement('div');
  wrapper.className = className;
  element.replaceWith(wrapper);
  wrapper.append(element);
  return wrapper;
}

export function AssistantMarkdown({ text }: { text: string }) {
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = content.current;
    if (!root) return;
    const events = new AbortController();
    const timers = new Set<number>();
    const fragment = DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: true, async: false }), {
      ALLOWED_TAGS: tags,
      ALLOWED_ATTR: ['href'],
      ALLOWED_URI_REGEXP: /^https?:\/\//i,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      RETURN_DOM_FRAGMENT: true,
    });

    for (const link of fragment.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    for (const table of fragment.querySelectorAll('table')) frame(table, 'md-table-scroll');
    for (const code of fragment.querySelectorAll('pre > code')) {
      const wrapper = frame(code.parentElement!, 'md-code-block');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'md-copy-btn';
      button.textContent = '复制';
      let reset: number | undefined;
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(code.textContent ?? '');
          button.textContent = '已复制';
        } catch {
          button.textContent = '复制失败';
        }
        if (events.signal.aborted) return;
        if (reset !== undefined) {
          window.clearTimeout(reset);
          timers.delete(reset);
        }
        reset = window.setTimeout(() => {
          timers.delete(reset!);
          reset = undefined;
          button.textContent = '复制';
        }, 1500);
        timers.add(reset);
      }, { signal: events.signal });
      wrapper.append(button);
    }

    root.replaceChildren(fragment);
    return () => {
      events.abort();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [text]);

  return <div ref={content} className="md-body" />;
}
