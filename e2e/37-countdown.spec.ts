import { expect, test } from '@playwright/test';
import { envelope, launchExtension, openContentPage } from './helpers';

test('countdown shows a circular status and supports skip and cancel', async () => {
  const { context, extOrigin } = await launchExtension();
  try {
    const page = await openContentPage(context);
    const popup = await context.newPage();
    await popup.goto(`${extOrigin}/popup.html`);
    const target = await popup.evaluate(async (url) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((tab) => tab.url === url)?.id;
    }, page.url());
    expect(target).toBeDefined();
    const countdownId = crypto.randomUUID();
    const update = (beat: number, id = countdownId) => popup.evaluate(
      ({ targetId, message }) => chrome.tabs.sendMessage(targetId!, message),
      { targetId: target, message: envelope('wl/capsule', 'recording-countdown', { id, beat }) },
    );
    await expect.poll(async () => update(3).catch(() => undefined)).toBe('continue');
    const cdp = await context.newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const nodes = (await cdp.send('DOM.getFlattenedDocument', { depth: -1, pierce: true })).nodes;
    const digit = nodes.find((node) => node.attributes?.includes('countdown-num'));
    expect(digit).toBeDefined();
    const styles = (await cdp.send('CSS.getComputedStyleForNode', { nodeId: digit!.nodeId })).computedStyle;
    expect(styles.find(({ name }) => name === 'border-top-left-radius')?.value).toBe('50%');
    expect(styles.find(({ name }) => name === 'width')?.value).toBe('80px');
    await page.screenshot({ path: test.info().outputPath('countdown.png') });
    expect(await update(2)).toBe('continue');
    expect(await update(1)).toBe('continue');
    const updatedNodes = (await cdp.send('DOM.getFlattenedDocument', { depth: -1, pierce: true })).nodes;
    expect(updatedNodes.some((node) => node.nodeName === '#text' && node.nodeValue === '1')).toBe(true);
    await page.bringToFront();
    await page.keyboard.press('Space');
    expect(await update(2)).toBe('skip');
    await expect(page.locator('[data-walkthrough-countdown]')).toHaveCount(0);
    const nextId = crypto.randomUUID();
    expect(await update(3, nextId)).toBe('continue');
    await page.keyboard.press('Escape');
    expect(await update(2, nextId)).toBe('cancel');
  } finally {
    await context.close();
  }
});
