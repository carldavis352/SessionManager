// What the documentation's screenshots are taken with: the demo manager in its invented world
// (scripts/demo.ts --world, on a free port from 7520 up, in a temporary folder), and a browser.
// Nothing real is ever opened: no live dashboard, no browser profile, no AI app.
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { chromium } from '@playwright/test';
import { findHits, loadDenylist } from '../check-private.ts';

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
export const imagesDir = join(projectRoot, 'docs', 'images');

/** The address the browser opens: an example name that the browser maps to the demo (nothing else is reachable). */
export const DEMO_NAME = 'manager.example.ts.net';

export interface Demo {
  /** What the browser opens (http://manager.example.ts.net), so addresses in pictures are the documentation's. */
  base: string;
  port: number;
  password: string;
  /** The time the demo's world is counted back from; the browser's clock is set near it. */
  now: number;
  stop: () => Promise<void>;
}

const portFree = (port: number) => new Promise<boolean>(resolve => {
  const probe = createServer();
  probe.once('error', () => resolve(false));
  probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
});

export async function freePort(from = 7520): Promise<number> {
  for (let port = from; port < from + 200; port++) if (port !== 7400 && await portFree(port)) return port;
  throw new Error(`No free port from ${from}`);
}

/**
 * A folder for the demo's computer to work in, whose path shows in screenshots: it must not hold the
 * name of the person taking them. SM_SHOTS_BASE chooses one; otherwise C:\sm-demo or /tmp/sm-demo.
 */
function workFolder(): string {
  const wanted = process.env.SM_SHOTS_BASE ?? (process.platform === 'win32' ? 'C:\\sm-demo' : join('/tmp', 'sm-demo'));
  const personal = [homedir(), userInfo().username].filter(s => s.length > 2);
  if (personal.some(p => wanted.toLowerCase().includes(p.toLowerCase()))) {
    throw new Error('The demo folder must not be under your own home folder, or its path would show in screenshots. Set SM_SHOTS_BASE to a neutral folder.');
  }
  mkdirSync(wanted, { recursive: true });
  return wanted;
}

/** Empties the demo's folder, when it is one the demo made (it holds the demo's marker file). */
function clean(folder: string): void {
  if (!existsSync(join(folder, '.sm-demo'))) return;
  for (const name of readdirSync(folder)) {
    for (let n = 0; n < 5; n++) {
      try { rmSync(join(folder, name), { recursive: true, force: true }); break; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); }
    }
  }
}

export async function startDemo(): Promise<Demo> {
  const port = await freePort();
  const password = `shots-${randomBytes(9).toString('hex')}`;
  const token = `tok-${randomBytes(18).toString('hex')}`;
  const folder = workFolder();
  clean(folder);
  const child: ChildProcess = spawn(process.execPath, ['scripts/demo.ts', '--world', '--port', String(port)], {
    cwd: projectRoot, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, SM_DEMO_BASE: folder, SM_DEMO_PASSWORD: password, SM_DEMO_TOKEN: token },
  });
  const ready = await new Promise<{ port: number; now: number }>((resolve, reject) => {
    let out = '';
    child.stdout!.on('data', chunk => {
      out += String(chunk);
      const m = out.match(/Ready: (\{.*\})/);
      if (m) resolve(JSON.parse(m[1]!) as { port: number; now: number });
    });
    child.once('exit', code => reject(new Error(`The demo manager stopped (${code})`)));
    setTimeout(() => reject(new Error('The demo manager did not start in a minute')), 60_000).unref();
  });
  return {
    base: `http://${DEMO_NAME}`, port: ready.port, password, now: ready.now,
    stop: async () => {
      child.kill();
      await new Promise(resolve => setTimeout(resolve, 1000));
      clean(folder);
    },
  };
}

/** The browser: Playwright's own where installed, else an installed Edge or Chrome (SM_E2E_CHANNEL names one). */
export async function launchBrowser(port: number): Promise<Browser> {
  // The example name leads to the demo, and every other name leads nowhere: no real site is ever reached.
  const args = [`--host-resolver-rules=MAP ${DEMO_NAME} 127.0.0.1:${port}, MAP * ~NOTFOUND`, `--unsafely-treat-insecure-origin-as-secure=http://${DEMO_NAME}`];
  const wanted = process.env.SM_E2E_CHANNEL;
  if (wanted) return chromium.launch({ channel: wanted, args });
  try {
    return await chromium.launch({ args });
  } catch {
    for (const channel of ['msedge', 'chrome']) {
      try { return await chromium.launch({ channel, args }); } catch { /* try the next */ }
    }
    throw new Error('No browser to take screenshots with. Run `npx playwright install chromium`, or set SM_E2E_CHANNEL=msedge (or chrome).');
  }
}

/** Keeps blinking, animation and scrollbars out of a picture. */
const STILL = `
  *, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; scroll-behavior: auto !important; }
  .xterm-cursor-layer, .xterm-cursor { visibility: hidden !important; }
  .spinner { animation: none !important; }
`;
/** The bar about a computer waiting to join is hidden, except where a picture is about it. */
const HIDE_PENDING = '#pending-bar { display: none !important; }';

export interface ShotOptions {
  clip?: { x: number; y: number; width: number; height: number };
  /** The open dialog only (with a little around it), or this element. */
  around?: 'dialog' | string;
}

export interface Shooter {
  context: BrowserContext;
  page: Page;
  /** Shows or hides the bar about a computer waiting to join. */
  pending: (visible: boolean) => Promise<void>;
  /** Takes a picture of the page as it is, once it has settled. */
  shot: (name: string, options?: ShotOptions) => Promise<void>;
}

/**
 * Refuses to take a picture of a page that shows something personal: anything on the maintainer's
 * private list (CLAUDE.local.md), or this account's name, this computer's name or home folder.
 */
const personal = (): string[] => [...loadDenylist(), userInfo().username, hostname(), homedir()].filter(s => s.length > 2);
async function noPersonalDetails(page: Page, name: string): Promise<void> {
  // The project's own address (its GitHub owner) is in the join commands and is not a secret.
  const text = (await page.evaluate(() => document.body.innerText)).replaceAll('carldavis352', '');
  const hits = findHits(text, personal(), name);
  if (hits.length) throw new Error(`${name}: the page shows something that is not invented (entry #${personal().indexOf(hits[0]!.entry) + 1} of the private list, or this account's own name): not taking the picture.`);
}

export async function newShooter(browser: Browser, demo: Demo, phone: boolean, only: Set<string> | undefined): Promise<Shooter> {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone,
    colorScheme: 'dark', timezoneId: 'UTC', locale: 'en-US', reducedMotion: 'reduce',
    // The app's own page rules refuse an added style sheet; the pictures need a few (still, no blinking).
    bypassCSP: true,
  });
  const page = await context.newPage();
  // Relative times ("18m ago") are counted from the moment the demo's world was made.
  await page.clock.setFixedTime(new Date(demo.now + 4_000));
  await page.addInitScript(({ css, hide }) => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);
      const hidden = document.createElement('style');
      hidden.id = 'sm-hide-pending';
      hidden.textContent = hide;
      document.head.append(hidden);
    });
  }, { css: STILL, hide: HIDE_PENDING });
  mkdirSync(imagesDir, { recursive: true });
  const shot: Shooter['shot'] = async (name, options = {}) => {
    if (only && !only.has(name)) return;
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(450);
    await noPersonalDetails(page, name);
    let clip = options.clip;
    if (options.around) {
      const box = await page.locator(options.around === 'dialog' ? 'dialog[open]' : options.around).last().boundingBox();
      const size = page.viewportSize()!;
      if (box) {
        const pad = 18;
        const x = Math.max(0, Math.floor(box.x - pad));
        const y = Math.max(0, Math.floor(box.y - pad));
        clip = { x, y, width: Math.min(size.width - x, Math.ceil(box.width + 2 * pad)), height: Math.min(size.height - y, Math.ceil(box.height + 2 * pad)) };
      }
    }
    await page.screenshot({ path: join(imagesDir, `${name}.png`), ...(clip ? { clip } : {}) });
    console.log(`  ${name}.png`);
  };
  const pending = async (visible: boolean): Promise<void> => {
    await page.evaluate(({ v, hide }) => {
      document.getElementById('sm-hide-pending')?.remove();
      if (v) return;
      const style = document.createElement('style');
      style.id = 'sm-hide-pending';
      style.textContent = hide;
      document.head.append(style);
    }, { v: visible, hide: HIDE_PENDING });
  };
  return { context, page, shot, pending };
}

export async function signIn(page: Page, demo: Demo): Promise<void> {
  await page.goto(`${demo.base}/`);
  await page.locator('#password').fill(demo.password);
  await page.locator('#password').press('Enter');
  await page.waitForFunction(() => /devices connected/.test(document.querySelector('#summary')?.textContent ?? ''));
}

export const exists = (path: string): boolean => existsSync(path);
