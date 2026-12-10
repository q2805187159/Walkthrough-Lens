/**
 * MV3 扩展环境下的 V3 报告交互运行时（供 Side Panel 实时预览与 report-viewer 全屏查看页复用）。
 * 通过 `<iframe sandbox="allow-same-origin">`（禁用 iframe 内联脚本）+ 扩展主脚本显式挂载，
 * 零 MV3 CSP 报错、零内联 XSS 风险，与 renderHtmlReport.ts 中的离线 REPORT_SCRIPT 保持 100% 交互一致。
 */
export function attachReportRuntime(doc: Document): () => void {
  const root = doc.documentElement;
  if (root.dataset.wlRuntimeBound === '1') return () => undefined;
  root.dataset.wlRuntimeBound = '1';

  const cleanups: Array<() => void> = [];
  const win = doc.defaultView;

  const listen = <K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K | string,
    handler: EventListener,
  ) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fallback below
    }
    const area = doc.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    doc.body.appendChild(area);
    area.select();
    let ok: boolean;
    try {
      ok = doc.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  };

  // 1. 三态阅读视图切换（精读 / 研发 / AI 交接）+ 一键复制给 AI
  const audienceButtons = [...doc.querySelectorAll<HTMLButtonElement>('[data-audience-btn]')];
  const techDrawers = [
    ...doc.querySelectorAll<HTMLDetailsElement>('details.wl-tech-drawer, details.wl-locator-fold'),
  ];
  const applyAudience = (mode: string) => {
    root.dataset.audience = mode;
    for (const btn of audienceButtons) {
      const active = btn.getAttribute('data-audience-btn') === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (mode === 'engineer') {
      for (const drawer of techDrawers) drawer.open = true;
    } else if (mode === 'reader') {
      for (const drawer of techDrawers) drawer.open = false;
    }
  };
  applyAudience(root.dataset.audience || 'reader');
  for (const btn of audienceButtons) {
    listen(btn, 'click', () => {
      applyAudience(btn.getAttribute('data-audience-btn') || 'reader');
    });
  }

  for (const aiCopyBtn of doc.querySelectorAll<HTMLButtonElement>('[data-action="copy-ai-handoff"]')) {
    listen(aiCopyBtn, 'click', () => {
      const text = doc.getElementById('wl-ai-handoff-text')?.textContent ?? '';
      void copyText(text).then((ok) => {
        const labelEl = aiCopyBtn.querySelector('span') ?? aiCopyBtn;
        const prev = labelEl.textContent;
        labelEl.textContent = ok ? '已复制完整提示词' : '复制失败';
        window.setTimeout(() => {
          labelEl.textContent = prev || '一键复制给 AI';
        }, 2000);
      });
    });
  }

  // 2. 亮 / 暗主题切换
  const themeButtons = [...doc.querySelectorAll<HTMLButtonElement>('[data-action="toggle-theme"]')];
  const syncThemeUi = () => {
    const isDark = root.dataset.theme === 'dark';
    for (const btn of themeButtons) {
      const labelEl = btn.querySelector('span');
      if (labelEl) labelEl.textContent = isDark ? '切换亮色' : '切换暗色';
      else btn.textContent = isDark ? '切换亮色' : '切换暗色';
      btn.setAttribute('aria-pressed', String(isDark));
    }
  };
  syncThemeUi();
  for (const btn of themeButtons) {
    listen(btn, 'click', () => {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      syncThemeUi();
    });
  }

  // 3. 打印按钮
  for (const printBtn of doc.querySelectorAll<HTMLButtonElement>('[data-action="print-report"]')) {
    listen(printBtn, 'click', () => {
      win?.print();
    });
  }

  // 4. 视觉路径节点点击平滑滚动并闪烁高亮 1.2s
  const scrollToSection = (targetId: string | null | undefined, onHighlight?: (id: string) => void) => {
    if (!targetId) return;
    if (root.dataset.audience === 'ai') {
      applyAudience('reader');
    }
    const target = doc.getElementById(targetId);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    onHighlight?.(targetId);
    target.classList.remove('wl-pulse-highlight');
    void target.offsetWidth;
    target.classList.add('wl-pulse-highlight');
    window.setTimeout(() => target.classList.remove('wl-pulse-highlight'), 1200);
  };

  for (const nodeBtn of doc.querySelectorAll<HTMLElement>('[data-flow-target]')) {
    listen(nodeBtn, 'click', () => {
      scrollToSection(nodeBtn.getAttribute('data-flow-target'));
    });
  }

  // 5. 时间戳点击通知宿主跳转视频进度
  for (const seekBtn of doc.querySelectorAll<HTMLElement>('[data-seek-ms]')) {
    listen(seekBtn, 'click', () => {
      const timestampMs = Number(seekBtn.getAttribute('data-seek-ms'));
      if (!Number.isFinite(timestampMs)) return;
      try {
        (win?.parent ?? window).postMessage({ type: 'wl-report-seek', timestampMs }, '*');
      } catch {
        // ignore
      }
    });
  }

  // 6. 目录点击拦截（严防 srcdoc iframe 触发父 URL 导航导致沙箱卡死在“正在加载报告…”）+ 滚动高亮
  const mobileToc = doc.querySelector<HTMLDetailsElement>('details.wl-mobile-toc');
  const allTocLinks = [...doc.querySelectorAll<HTMLAnchorElement>('.wl-toc-link')];
  const desktopTocLinks = [...doc.querySelectorAll<HTMLAnchorElement>('.wl-toc .wl-toc-link')];
  const linksById = new Map<string, HTMLAnchorElement[]>();
  for (const link of allTocLinks) {
    const id = link.getAttribute('href')?.replace(/^#/, '');
    if (!id) continue;
    const list = linksById.get(id) ?? [];
    list.push(link);
    linksById.set(id, list);
  }
  const setActive = (id: string | undefined) => {
    for (const link of allTocLinks) link.classList.remove('is-active');
    if (id) {
      for (const link of linksById.get(id) ?? []) link.classList.add('is-active');
    }
  };
  for (const link of allTocLinks) {
    listen(link, 'click', (event) => {
      event.preventDefault();
      const id = link.getAttribute('href')?.replace(/^#/, '');
      if (mobileToc && link.closest('details.wl-mobile-toc')) {
        mobileToc.open = false;
      }
      scrollToSection(id, setActive);
    });
  }
  if (desktopTocLinks.length > 0 && win && 'IntersectionObserver' in win) {
    setActive(desktopTocLinks[0]?.getAttribute('href')?.replace(/^#/, ''));
    const observer = new win.IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) setActive(visible[0].target.id);
      },
      { rootMargin: '-12% 0px -70% 0px', threshold: 0.05 },
    );
    for (const id of linksById.keys()) {
      const target = doc.getElementById(id);
      if (target) observer.observe(target);
    }
    cleanups.push(() => observer.disconnect());
  }

  // 7. Before / After 交互对比滑块
  for (const section of doc.querySelectorAll<HTMLElement>('[data-block-type="before_after"]')) {
    const toggleBtn = section.querySelector<HTMLButtonElement>('[data-action="toggle-ba-mode"]');
    const slider = section.querySelector<HTMLElement>('.wl-ba-slider');
    const range = section.querySelector<HTMLInputElement>('[data-ba-slider]');
    if (toggleBtn) {
      listen(toggleBtn, 'click', () => {
        const next = section.getAttribute('data-ba-mode') === 'slider' ? 'side_by_side' : 'slider';
        section.setAttribute('data-ba-mode', next);
        toggleBtn.textContent = next === 'slider' ? '切换并排对比' : '切换滑动对比';
      });
    }
    if (slider && range) {
      listen(range, 'input', () => {
        slider.style.setProperty('--pos', `${range.value}%`);
      });
    }
  }

  // 8. 升级高清截图灯箱 Modal（左右切图 / 计数 / 100% 缩放 / 标注显隐）
  const lightbox = doc.getElementById('screenshot-lightbox') as HTMLDialogElement | null;
  const lightboxImg = lightbox?.querySelector<HTMLImageElement>('.wl-lightbox-stage img') ?? null;
  const lightboxOverlay = lightbox?.querySelector<HTMLElement>('.wl-lightbox-overlay') ?? null;
  const lightboxCaption = lightbox?.querySelector<HTMLElement>('.wl-lightbox-caption') ?? null;
  const lightboxCounter = lightbox?.querySelector<HTMLElement>('.wl-lightbox-counter') ?? null;
  const prevBtn = lightbox?.querySelector<HTMLButtonElement>('[data-lightbox-nav="prev"]') ?? null;
  const nextBtn = lightbox?.querySelector<HTMLButtonElement>('[data-lightbox-nav="next"]') ?? null;
  const zoomBtn = lightbox?.querySelector<HTMLButtonElement>('[data-lightbox-action="zoom"]') ?? null;
  const annoBtn =
    lightbox?.querySelector<HTMLButtonElement>('[data-lightbox-action="annotations"]') ?? null;
  const triggers = [...doc.querySelectorAll<HTMLElement>('[data-lightbox-src]')];
  let currentIndex = 0;

  const renderLightboxOverlay = (focusJson: string) => {
    if (!lightboxOverlay) return;
    lightboxOverlay.textContent = '';
    if (!focusJson) return;
    try {
      const focus = JSON.parse(focusJson) as {
        nx?: number;
        ny?: number;
        pinNumber?: number;
        box?: { x: number; y: number; w: number; h: number };
      };
      if (focus.box) {
        const rect = doc.createElement('span');
        rect.className = 'wl-focus-rect';
        rect.style.left = `${(focus.box.x * 100).toFixed(2)}%`;
        rect.style.top = `${(focus.box.y * 100).toFixed(2)}%`;
        rect.style.width = `${(focus.box.w * 100).toFixed(2)}%`;
        rect.style.height = `${(focus.box.h * 100).toFixed(2)}%`;
        lightboxOverlay.appendChild(rect);
      }
      if (typeof focus.nx === 'number' && typeof focus.ny === 'number') {
        const pin = doc.createElement('span');
        pin.className = 'wl-focus-pin';
        pin.style.left = `${(focus.nx * 100).toFixed(2)}%`;
        pin.style.top = `${(focus.ny * 100).toFixed(2)}%`;
        const pulse = doc.createElement('span');
        pulse.className = 'wl-focus-pulse';
        const dot = doc.createElement('span');
        dot.className = 'wl-focus-dot';
        dot.textContent = focus.pinNumber !== undefined ? String(focus.pinNumber) : '•';
        pin.appendChild(pulse);
        pin.appendChild(dot);
        lightboxOverlay.appendChild(pin);
      }
    } catch {
      // ignore invalid focus payload
    }
  };

  const showLightboxAt = (idx: number) => {
    if (!lightbox || !lightboxImg || triggers.length === 0) return;
    currentIndex = (idx + triggers.length) % triggers.length;
    const trigger = triggers[currentIndex]!;
    const src = trigger.getAttribute('data-lightbox-src') || '';
    const alt = trigger.getAttribute('data-lightbox-alt') || '';
    const focusJson = trigger.getAttribute('data-lightbox-focus') || '';
    lightboxImg.src = src;
    lightboxImg.alt = alt;
    if (lightboxCaption) lightboxCaption.textContent = alt;
    if (lightboxCounter) lightboxCounter.textContent = `${currentIndex + 1} / ${triggers.length}`;
    if (prevBtn) prevBtn.disabled = triggers.length <= 1;
    if (nextBtn) nextBtn.disabled = triggers.length <= 1;
    if (annoBtn) annoBtn.hidden = !focusJson;
    renderLightboxOverlay(focusJson);
  };

  triggers.forEach((trigger, index) => {
    listen(trigger, 'click', () => {
      if (!lightbox) return;
      showLightboxAt(index);
      if (!lightbox.open) lightbox.showModal();
    });
  });

  if (lightbox) {
    if (prevBtn) listen(prevBtn, 'click', () => showLightboxAt(currentIndex - 1));
    if (nextBtn) listen(nextBtn, 'click', () => showLightboxAt(currentIndex + 1));
    if (zoomBtn) {
      listen(zoomBtn, 'click', () => {
        const next = lightbox.dataset.zoom === 'actual' ? 'fit' : 'actual';
        lightbox.dataset.zoom = next;
        zoomBtn.textContent = next === 'actual' ? '适应窗口' : '原始 100%';
      });
    }
    if (annoBtn) {
      listen(annoBtn, 'click', () => {
        const hidden = lightbox.dataset.hideAnnotations === 'true';
        lightbox.dataset.hideAnnotations = hidden ? 'false' : 'true';
        const label = annoBtn.querySelector('span') ?? annoBtn;
        label.textContent = hidden ? '隐藏标注' : '显示标注';
      });
    }
    listen(lightbox, 'keydown', (event) => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.key === 'ArrowLeft') {
        keyEvent.preventDefault();
        showLightboxAt(currentIndex - 1);
      } else if (keyEvent.key === 'ArrowRight') {
        keyEvent.preventDefault();
        showLightboxAt(currentIndex + 1);
      }
    });
    listen(lightbox, 'close', () => {
      if (lightboxImg) lightboxImg.removeAttribute('src');
      if (lightboxOverlay) lightboxOverlay.textContent = '';
      lightbox.dataset.zoom = 'fit';
      if (zoomBtn) zoomBtn.textContent = '原始 100%';
    });
    const outside = (event: PointerEvent) => {
      const rect = lightbox.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let downOutside = false;
    listen(lightbox, 'pointerdown', (event) => {
      downOutside = outside(event as PointerEvent);
    });
    listen(lightbox, 'pointerup', (event) => {
      if (downOutside && outside(event as PointerEvent) && lightbox.open) lightbox.close();
    });
  }

  // 9. 代码块一键复制
  for (const copyBtn of doc.querySelectorAll<HTMLButtonElement>('[data-action="copy-code"]')) {
    listen(copyBtn, 'click', () => {
      const card = copyBtn.closest('.wl-code-card');
      const text = card?.querySelector('pre code')?.textContent ?? '';
      void copyText(text).then((ok) => {
        const labelEl = copyBtn.querySelector('span') ?? copyBtn;
        const prev = labelEl.textContent;
        labelEl.textContent = ok ? '已复制' : '复制失败';
        window.setTimeout(() => {
          labelEl.textContent = prev || '复制代码';
        }, 1800);
      });
    });
  }

  // 10. 可勾选行动建议清单（localStorage 持久化 + 百分比进度条）
  const storageKey = `wl-report-checks-${root.dataset.reportHash || 'default'}`;
  let savedChecks: Record<string, boolean> = {};
  try {
    const raw = (win?.localStorage ?? window.localStorage).getItem(storageKey);
    if (raw) savedChecks = (JSON.parse(raw) as Record<string, boolean>) ?? {};
  } catch {
    savedChecks = {};
  }

  const persistChecks = () => {
    try {
      (win?.localStorage ?? window.localStorage).setItem(storageKey, JSON.stringify(savedChecks));
    } catch {
      // ignore storage quota / file:// restriction
    }
  };

  for (const section of doc.querySelectorAll<HTMLElement>('[data-block-type="action_checklist"]')) {
    const boxes = [...section.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const badge = section.querySelector<HTMLElement>('[data-checklist-progress]');
    const bar = section.querySelector<HTMLElement>('[data-checklist-bar]');
    const updateProgress = () => {
      const checkedCount = boxes.filter((box) => box.checked).length;
      const pct = boxes.length > 0 ? Math.round((checkedCount / boxes.length) * 100) : 0;
      if (badge) badge.textContent = `已完成 ${checkedCount} / ${boxes.length} (${pct}%)`;
      if (bar) bar.style.width = `${pct}%`;
    };
    for (const box of boxes) {
      const key = box.dataset.checklistItem || '';
      if (key && savedChecks[key] === true) {
        box.checked = true;
        box.closest('.wl-check-item')?.classList.add('is-checked');
      }
      listen(box, 'change', () => {
        if (key) {
          savedChecks[key] = box.checked;
          persistChecks();
        }
        box.closest('.wl-check-item')?.classList.toggle('is-checked', box.checked);
        updateProgress();
      });
    }
    updateProgress();
  }

  return () => {
    for (const dispose of cleanups) dispose();
    delete root.dataset.wlRuntimeBound;
  };
}
