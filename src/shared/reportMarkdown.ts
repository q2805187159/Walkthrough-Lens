import { Marked } from 'marked';

export interface ReportMarkdownImage {
  src: string;
  width?: number;
  height?: number;
  id?: string;
}

export function escapeReportHtml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  };
  return value.replace(/[&<>"']/g, (character) => entities[character]!);
}

export function renderReportMarkdown(
  markdown: string,
  resolveImage: (reference: string) => ReportMarkdownImage | undefined,
): string {
  const parser = new Marked({
    gfm: true,
    renderer: {
      html({ text, block }) {
        return block ? `<p>${escapeReportHtml(text.trimEnd())}</p>\n` : escapeReportHtml(text);
      },
      image({ href, text }) {
        const image = resolveImage(href);
        if (!image || !/^(?:blob:|data:image\/png;base64,[A-Za-z\d+/=]+$)/.test(image.src)) {
          return escapeReportHtml(text || '截图不可用');
        }
        const size = image.width && image.height ? ` width="${Number(image.width)}" height="${Number(image.height)}"` : '';
        const identifier = image.id ? ` data-screenshot-id="${escapeReportHtml(image.id)}"` : '';
        return `<img src="${escapeReportHtml(image.src)}" alt="${escapeReportHtml(text)}"${size}${identifier}>`;
      },
      link({ href, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (!/^https?:\/\//i.test(href)) return label;
        return `<a href="${escapeReportHtml(href)}" rel="noopener noreferrer">${label}</a>`;
      },
    },
  });
  return parser.parse(markdown, { async: false });
}
