// Takes the pictures in docs/images for the documentation (npm run docs:screenshots): the demo
// manager in its invented world (scripts/demo.ts --world) on a free port from 7520, a browser in dark
// mode at a desktop size (1440x900) and a phone size (390x844), and every important screen. Only
// invented data is shown (workstation, laptop, pi-kitchen, Acme Co, alex): nothing of this computer.
//
//   npm run docs:screenshots                       all of them
//   npm run docs:screenshots -- repos              one group: sessions, repos, work, access, phone
//   npm run docs:screenshots -- ask sign-in        only these pictures
import { rmSync } from 'node:fs';
import { imagesDir, launchBrowser, newShooter, signIn, startDemo } from './screenshots/harness.ts';
import { repoShots } from './screenshots/repos.ts';
import { sessionDialogs, sessionShots } from './screenshots/sessions.ts';
import { accessShots } from './screenshots/access.ts';
import { phoneShots } from './screenshots/phone.ts';
import { workShots } from './screenshots/work.ts';

const GROUPS = ['sessions', 'repos', 'work', 'access', 'phone'];
const args = process.argv.slice(2);
const groups = new Set(args.filter(a => GROUPS.includes(a)));
const names = new Set(args.filter(a => !GROUPS.includes(a)));
const only = names.size ? names : undefined;
const wants = (group: string) => !groups.size || groups.has(group);
if (!args.length) {
  // A whole run starts from nothing, so a picture that is no longer taken does not stay behind.
  rmSync(imagesDir, { recursive: true, force: true });
}

console.log('Starting the demo manager with its invented world…');
const demo = await startDemo();
const browser = await launchBrowser(demo.port);
try {
  console.log('Desktop (1440x900, dark):');
  const desktop = await newShooter(browser, demo, false, only);
  await desktop.page.goto(`${demo.base}/`);
  await desktop.page.locator('#password').waitFor();
  await desktop.shot('sign-in', { around: '.login-card' });
  await signIn(desktop.page, demo);
  if (wants('sessions')) {
    await sessionShots(desktop);
    await sessionDialogs(desktop);
  }
  if (wants('repos')) await repoShots(desktop);
  if (wants('work')) await workShots(desktop);
  if (wants('access')) await accessShots(desktop);
  await desktop.context.close();
  if (wants('phone')) {
    console.log('Phone (390x844, dark):');
    await phoneShots(await newShooter(browser, demo, true, only), demo);
  }
} finally {
  await browser.close();
  await demo.stop();
}
