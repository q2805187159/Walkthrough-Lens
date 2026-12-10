/**
 * SW 创建会话时的 pageContext 采集（Stage 2 真机 bug 的根因修复）。
 *
 * 背景：SW 无 DOM，原先装配层把 viewport 写成占位 {0,0}，违反
 * PageContextSchema 的 positive 约束 → putSession 抛错 → 录制启动即失败。
 *
 * 采集顺序：
 * 1. content script（capsule.content，注入在 http/https 页）上报真实 CSS 视口——最准确；
 * 2. 不可达（chrome:// 页、未注入、超时、非法值）→ 屏幕尺寸兜底；
 * 3. 兜底也没有 → 固定安全值（保证 schema 永不违反）。
 */
import type { PageContext } from '../types/schema';

export interface TabLike {
  url?: string;
  title?: string;
}

export interface Viewport {
  width: number;
  height: number;
}

const SAFE_FALLBACK: Viewport = { width: 1280, height: 720 };

export const PAGE_CAPTURE_UNAVAILABLE = '此页面受浏览器保护，请改用「录制桌面窗口/全屏」。';

/** 浏览器内置页面和应用商店禁止注入网页采集脚本。 */
export function canUsePageCapture(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { protocol, hostname, pathname } = new URL(url);
    return (protocol === 'http:' || protocol === 'https:') &&
      hostname !== 'chromewebstore.google.com' &&
      !(hostname === 'chrome.google.com' && /^\/webstore(?:\/|$)/.test(pathname)) &&
      !(hostname === 'microsoftedge.microsoft.com' && /^\/addons(?:\/|$)/.test(pathname));
  } catch {
    return false;
  }
}

function isValidViewport(v: unknown): v is Viewport {
  if (typeof v !== 'object' || v === null) return false;
  const { width, height } = v as Partial<Viewport>;
  return (
    Number.isInteger(width) && Number.isInteger(height) && (width ?? 0) > 0 && (height ?? 0) > 0
  );
}

export async function buildPageContext(
  tab: TabLike,
  requestViewportFromContentScript: () => Promise<unknown>,
  getScreenFallback?: () => Viewport | undefined,
  userAgent = '',
): Promise<PageContext> {
  let viewport: Viewport | null = null;
  try {
    const reported = await requestViewportFromContentScript();
    if (isValidViewport(reported)) viewport = reported;
  } catch {
    // content script 不可达：走兜底
  }
  if (!viewport) viewport = getScreenFallback?.() ?? SAFE_FALLBACK;
  if (!isValidViewport(viewport)) viewport = SAFE_FALLBACK;

  // url 必须是合法 URL（PageContextSchema 的 z.url()）：chrome:// / edge:// / 空串
  // 等不可录制的地址兜底为 about:blank（语义「无可走查页面」，录制仍可进行）。
  const rawUrl = tab.url ?? '';
  let url = 'about:blank';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed.href;
  } catch {
    // 非法 URL → about:blank
  }

  return {
    url,
    title: tab.title ?? '',
    viewport,
    userAgent,
    frameworkDetected: 'unknown',
  };
}
