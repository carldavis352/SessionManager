// The web app's files: what the build lists as hashed (assets.json) is kept for a year; anything
// else, a name that only looks hashed included, is checked each time. And the security headers
// let the page's own forms and fetches say where they come from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DASHBOARD_TOKEN, startServer } from './manager-server-helpers.ts';

test('only the files the build lists as hashed are immutable', async () => {
  const s = await startServer();
  try {
    mkdirSync(join(s.webDir, 'icons'));
    writeFileSync(join(s.webDir, 'icons', 'apple-touch-icon.png'), 'png');
    writeFileSync(join(s.webDir, 'assets', 'old-1234abcd.js'), 'old');
    writeFileSync(join(s.webDir, 'assets.json'), JSON.stringify({ hashed: ['assets/app-3f9a1c2b.js'] }));
    const auth = { authorization: `Bearer ${DASHBOARD_TOKEN}` };
    const cache = async (path: string) => (await fetch(s.base + path, { headers: auth })).headers.get('cache-control');
    assert.equal(await cache('/assets/app-3f9a1c2b.js'), 'public, max-age=31536000, immutable');
    assert.equal(await cache('/assets/old-1234abcd.js'), 'no-cache', 'not listed');
    assert.equal(await cache('/icons/apple-touch-icon.png'), 'no-cache', 'a name that only looks hashed');
    assert.equal(await cache('/style.css'), 'no-cache');
  } finally { await s.close(); }
});

test('the referrer policy keeps the Origin of the page\'s own requests', async () => {
  const s = await startServer();
  try {
    const res = await fetch(`${s.base}/style.css`);
    // no-referrer would make a browser send "Origin: null" on the sign-in form and the page's fetches.
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.match(res.headers.get('content-security-policy') ?? '', /style-src 'self';/);
  } finally { await s.close(); }
});
