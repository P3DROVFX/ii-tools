import { rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const SHOT_DIR = 'test-results/screens';

async function takeScreenshot(page: Page, path: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document.getAnimations().map((a) => {
        const timing = a.effect?.getTiming();
        if (timing?.iterations === Infinity) return Promise.resolve();
        return a.finished.catch(() => {});
      }),
    );
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });
  await page.screenshot({ path, animations: 'disabled' });
}

test('pair, lock, unlock, topics restored, screens, offline reload with no console errors', async ({
  page,
  context,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // Ignore only the expected 401 from the initial /web/v1/session check before pairing.
    const locUrl = msg.location()?.url ?? '';
    if (locUrl.includes('/web/v1/session') && msg.text().includes('401')) return;
    consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  // Install prompt appears in browser mode; proceed with "Use it here instead".
  const useHereBtn = page.getByRole('button', { name: /Use it here instead|Usar por aqui mesmo/i });
  await expect(useHereBtn).toBeVisible();
  await useHereBtn.click();

  // Pair screen screenshot.
  await expect(page.getByRole('button', { name: /Connect to this PC|Conectar a este PC/i })).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/pair.png`);

  // Pair with the mock server (auto-approves after MOCK_PAIR_DELAY_MS).
  await page.getByRole('button', { name: /Connect to this PC|Conectar a este PC/i }).click();
  await expect(page.getByTestId('pair-code')).toBeVisible();

  // Home loads once paired and WebSocket connects.
  await expect(page.getByText('fedora-ii')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('home-volume-pct')).toBeVisible();

  // With cover art loaded, the home media card must stay compact (< 320 px) with its title visible.
  const mediaCard = page.getByTestId('home-media-card');
  await expect(mediaCard.locator('img.media-bg-art')).toBeVisible();
  const mediaBox = await mediaCard.boundingBox();
  expect(mediaBox).not.toBeNull();
  expect(mediaBox!.height).toBeLessThan(320);
  await expect(mediaCard.getByText('A Via-Láctea')).toBeVisible();

  await takeScreenshot(page, `${SHOT_DIR}/home.png`);

  // Lock the PC from hero.
  const lockBtn = page.getByTestId('hero-lock-btn');
  await lockBtn.click();
  await expect(lockBtn).toContainText(/Unlock|Desbloquear/i);
  await expect(page.getByTestId('home-volume-pct')).toBeHidden();

  // Open Unlock sheet, capture screenshot, submit wrong password, verify error and cleared field.
  await lockBtn.click();
  const pwInput = page.locator('input[type="password"]');
  await expect(pwInput).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/unlock.png`);

  await pwInput.fill('wrong-password');
  await page.getByRole('dialog').getByRole('button', { name: /^Unlock$|^Desbloquear$/i }).click();
  await expect(page.getByTestId('unlock-error')).toBeVisible();
  await expect(pwInput).toHaveValue('');

  // Submit correct password ("ii"), verify PC unlocks AND volume card + workspaces are visible again
  // even though the server does not resend topics on unlock.
  await pwInput.fill('ii');
  await page.getByRole('dialog').getByRole('button', { name: /^Unlock$|^Desbloquear$/i }).click();
  await expect(lockBtn).toContainText(/^Lock$|^Bloquear$/i);
  await expect(page.getByTestId('home-volume-pct')).toBeVisible();
  await expect(page.getByTestId('ws-btn-3')).toBeVisible();

  // Switch workspace to 3.
  const ws3 = page.getByTestId('ws-btn-3');
  await ws3.click();
  await expect(ws3).toHaveAttribute('aria-pressed', 'true');

  // Adjust volume slider via keyboard & pointer drag, and verify handle geometry at 40%.
  const volSlider = page.getByRole('slider', { name: /Volume/i });
  await volSlider.scrollIntoViewIfNeeded();
  await volSlider.focus();
  await page.keyboard.press('ArrowRight');
  const box = await volSlider.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    // At 40%, the handle's centre must sit within 6 px of 0.4 * width.
    const x40 = box.x + box.width * 0.4;
    await page.mouse.move(x40, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByTestId('home-volume-pct')).toHaveText('40');
    const handleBox = await volSlider.getByTestId('big-slider-handle').boundingBox();
    expect(handleBox).not.toBeNull();
    const handleCenterX = handleBox!.x + handleBox!.width / 2;
    expect(Math.abs(handleCenterX - x40)).toBeLessThanOrEqual(6);

    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  }
  const volPct = Number(await page.getByTestId('home-volume-pct').textContent());
  expect(volPct).toBeGreaterThanOrEqual(70);

  // Toggle media play/pause.
  const playBtn = page.getByTestId('home-media-play');
  const beforeLabel = await playBtn.getAttribute('aria-label');
  await playBtn.click();
  await expect(playBtn).not.toHaveAttribute('aria-label', beforeLabel ?? '');

  // Capture main sub-screens and Settings (390x844).
  const backBtn = () => page.getByRole('button', { name: /^Back$|^Voltar$/i });

  // Scroll Home down, then open Remote: Remote must open at the top with its title in viewport.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const homeScrolledY = await page.evaluate(() => window.scrollY);
  expect(homeScrolledY).toBeGreaterThan(0);

  await page.getByTestId('quick-tool-remote').click();
  const remoteHeading = page.getByRole('heading', { name: /^Remote$|^Controle remoto$/i });
  await expect(remoteHeading).toBeVisible();
  await expect(remoteHeading).toBeInViewport();
  await takeScreenshot(page, `${SHOT_DIR}/remote.png`);
  await backBtn().click();

  // Returning to Home restores its previous scroll position.
  await expect(page.getByText('fedora-ii')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(homeScrolledY - 12);

  await page.getByTestId('quick-tool-audio').click();
  await expect(page.getByRole('heading', { name: /^Audio$|^Áudio$/i })).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/audio.png`);
  await backBtn().click();

  await page.getByTestId('quick-tool-media').click();
  await expect(page.getByRole('heading', { name: /^Media$|^Mídia$/i })).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/media.png`);
  await backBtn().click();

  // Pass over every Phase 2 screen via Tools and capture 390x844 screenshots.
  const openTool = async (name: RegExp) => {
    await page.getByRole('button', { name: /^Tools$|^Ferramentas$/i }).click();
    await expect(page.getByRole('heading', { name: /^Tools$|^Ferramentas$/i })).toBeVisible();
    await page.getByRole('button', { name }).click();
  };

  await openTool(/Player MP3/i);
  await expect(page.getByTestId('player-screen')).toBeVisible();
  await expect(page.getByTestId('player-track-title')).toHaveText('A Via-Láctea');
  await expect(page.getByTestId('player-play-btn')).toBeVisible();
  await expect(page.getByTestId('player-prev-btn')).toBeVisible();
  await expect(page.getByTestId('player-next-btn')).toBeVisible();
  await expect(
    page.getByRole('slider', { name: /Playback position|Posição da reprodução/i }),
  ).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/player-portrait.png`);

  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByTestId('player-track-title')).toBeVisible();
  await expect(page.getByTestId('player-play-btn')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/player-landscape.png`);

  await page.setViewportSize({ width: 390, height: 844 });
  await backBtn().click();

  await openTool(/Touchpad/i);
  await expect(page.getByTestId('touchpad-surface')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/touchpad.png`);
  await backBtn().click();

  await openTool(/Deck/i);
  await expect(page.getByTestId('deck-grid')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/deck.png`);
  await backBtn().click();

  await openTool(/Presenter|Apresentador/i);
  await expect(page.getByTestId('presenter-laser-pad')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/presenter.png`);
  await backBtn().click();

  await openTool(/Performance|Desempenho/i);
  await expect(page.getByTestId('perf-grid')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/perf.png`);
  await backBtn().click();

  await openTool(/Timers/i);
  await expect(page.getByTestId('timers-content')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/timers.png`);
  await backBtn().click();

  await openTool(/Clipboard|Área de transferência/i);
  await expect(page.getByTestId('clip-content')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/clipboard.png`);
  await backBtn().click();

  await openTool(/Send to PC|Enviar ao PC/i);
  await expect(page.getByTestId('send-content')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/send.png`);
  // Picking a file over the 64 MiB limit must show the error immediately without freezing.
  // From disk: Playwright takes no buffer over 50 MB. The file is sparse.
  const oversize = join(tmpdir(), `ii-oversize-${process.pid}.bin`);
  writeFileSync(oversize, '');
  truncateSync(oversize, 64 * 1024 * 1024 + 1);
  await page.getByTestId('send-file-input').setInputFiles(oversize);
  await expect(
    page.getByText(/File exceeds the 64 MiB limit|O arquivo passa do limite de 64 MiB/i),
  ).toBeVisible();
  rmSync(oversize);
  await backBtn().click();

  await openTool(/Voice|Voz/i);
  await expect(page.getByTestId('voice-content')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/voice.png`);
  await backBtn().click();

  // Pass over Phase 3 setup screens (second screen, webcam, microphone) via Tools.
  await openTool(/Second screen|Segunda tela/i);
  await expect(page.getByTestId('screen-setup')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/screen.png`);
  await backBtn().click();

  await openTool(/Webcam/i);
  await expect(page.getByTestId('camera-setup')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/camera.png`);
  await backBtn().click();

  await openTool(/Microphone|Microfone/i);
  await expect(page.getByTestId('mic-setup')).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/mic.png`);
  await backBtn().click();

  await page.getByRole('button', { name: /^Settings$|^Ajustes$/i }).click();
  await expect(page.getByRole('heading', { name: /^Settings$|^Ajustes$/i })).toBeVisible();
  await takeScreenshot(page, `${SHOT_DIR}/settings.png`);

  await page.getByRole('button', { name: /^Home$|^Início$/i }).click();
  await expect(page.getByText('fedora-ii')).toBeVisible();

  // No console errors during normal online operation.
  expect(consoleErrors).toEqual([]);

  // Opening the app with the PC blocked after pairing shows the offline Home, not Pair.
  await page.route('**/web/v1/session', (route) => route.abort('failed'));
  await page.route('**/web/v1/events', (route) => route.abort('failed'));
  await page.reload();
  await expect(page.getByRole('button', { name: /Retry|Tentar novamente/i })).toBeVisible({ timeout: 5_000 });
  await expect(page.getByRole('button', { name: /Connect to this PC|Conectar a este PC/i })).toBeHidden();

  await page.unroute('**/web/v1/session');
  await page.unroute('**/web/v1/events');

  // Also check offline transition while already loaded.
  await context.setOffline(true);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
  await expect(page.getByRole('button', { name: /Retry|Tentar novamente/i })).toBeVisible({ timeout: 5_000 });
  await context.setOffline(false);

  expect(pageErrors).toEqual([]);
});
