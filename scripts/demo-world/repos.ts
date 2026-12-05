// Invented git repositories for the demo's own computer, with history, branches and changes not
// committed yet, so Repos has something to show. Needs git; without it nothing is made.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RepoInfo } from '../../src/shared/protocol/index.ts';

const EMAIL = 'alex@acme.example';

const THEME_TOGGLE = (version: 1 | 2) => `import { useEffect, useState } from 'react';
import { applyTheme, readTheme } from './theme';

type Mode = 'light' | 'dark'${version === 2 ? " | 'system'" : ''};

export function ThemeToggle() {
  const [mode, setMode] = useState<Mode>(readTheme());

  useEffect(() => {
    applyTheme(mode);
  }, [mode]);

${version === 2 ? `  useEffect(() => {
    if (mode !== 'system') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const follow = () => applyTheme(query.matches ? 'dark' : 'light');
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, [mode]);

` : ''}  return (
    <label className="theme-toggle">
      Theme
      <select value={mode} onChange={event => setMode(event.target.value as Mode)}>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
${version === 2 ? '        <option value="system">Match my computer</option>\n' : ''}      </select>
    </label>
  );
}
`;

const VALIDATE = `export function validateName(value: string): string | undefined {
  return value.trim() ? undefined : 'Enter your full name.';
}

export function validateEmail(value: string): string | undefined {
  if (!value.trim()) return 'Enter your email address.';
  return /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(value) ? undefined : 'That does not look like an email address.';
}
`;

const THEME_TS = `export type ThemeName = 'light' | 'dark';

export function readTheme(): ThemeName {
  return localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
}

export function applyTheme(name: ThemeName): void {
  document.documentElement.dataset.theme = name;
  localStorage.setItem('theme', name);
}
`;

export function makeRepos(root: string, now: number): boolean {
  const when = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  try {
    const run = (cwd: string, args: string[], date?: string) => execFileSync('git', args, {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_AUTHOR_NAME: 'Alex', GIT_AUTHOR_EMAIL: EMAIL, GIT_COMMITTER_NAME: 'Alex', GIT_COMMITTER_EMAIL: EMAIL, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
    }).trim();
    const repo = (name: string, remote: string) => {
      const dir = join(root, name);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      run(dir, ['init', '-q', '-b', 'main']);
      run(dir, ['config', 'user.email', EMAIL]);
      run(dir, ['config', 'user.name', 'Alex']);
      run(dir, ['remote', 'add', 'origin', `https://github.com/acme-co/${remote}.git`]);
      const put = (file: string, text: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };
      const commit = (message: string, minutesAgo: number) => { run(dir, ['add', '-A']); run(dir, ['commit', '-q', '-m', message], when(minutesAgo)); return run(dir, ['rev-parse', 'HEAD']); };
      return { dir, run, put, commit };
    };

    // acme-web: a branch in progress with changes not committed, and branches to compare.
    const web = repo('acme-web', 'acme-web');
    web.put('README.md', '# Acme web\n\nThe storefront for Acme Co.\n\n## Develop\n\n```sh\nnpm install\nnpm run dev\n```\n');
    web.put('src/checkout/validate.ts', VALIDATE);
    web.put('src/checkout/CheckoutForm.tsx', "import { validateEmail, validateName } from './validate';\n\nexport function CheckoutForm() {\n  return <form>{/* name, email, address */}</form>;\n}\n");
    web.put('src/settings/theme.ts', THEME_TS);
    web.put('src/legacy/old-theme.js', '// Replaced by theme.ts\nexport const oldTheme = "light";\n');
    web.commit('Start the storefront', 60 * 24 * 12);
    web.put('src/cart/total.ts', 'export const total = (items: number[]) => items.reduce((a, b) => a + b, 0);\n');
    web.commit('Add the cart total', 60 * 24 * 9);
    web.put('src/settings/ThemeToggle.tsx', THEME_TOGGLE(1));
    const mainTip = web.commit('Add a theme picker to settings', 60 * 24 * 5);
    web.run(web.dir, ['update-ref', 'refs/remotes/origin/main', mainTip]);
    web.run(web.dir, ['branch', '--set-upstream-to=origin/main', 'main']);
    web.run(web.dir, ['checkout', '-q', '-b', 'fix/cart-total']);
    web.put('src/cart/total.ts', 'export const total = (items: number[], coupon = 0) => Math.max(0, items.reduce((a, b) => a + b, 0) - coupon);\n');
    web.commit('Fix the cart total with a coupon', 60 * 24 * 3);
    web.run(web.dir, ['checkout', '-q', 'main']);
    web.run(web.dir, ['checkout', '-q', '-b', 'feature/dark-mode']);
    web.put('src/settings/theme.css', ':root[data-theme="dark"] {\n  --page: #14161a;\n  --text: #e8eaed;\n}\n');
    web.commit('Add the dark theme colours', 60 * 26);
    web.put('src/checkout/validate.ts', VALIDATE.replace("return value.trim() ? undefined", "return value.trim().length > 1 ? undefined"));
    web.commit('Check names are longer than one letter', 60 * 5);
    web.run(web.dir, ['update-ref', 'refs/remotes/origin/feature/dark-mode', web.run(web.dir, ['rev-parse', 'HEAD~1'])]);
    web.run(web.dir, ['branch', '--set-upstream-to=origin/feature/dark-mode', 'feature/dark-mode']);
    web.run(web.dir, ['update-ref', 'refs/remotes/origin/fix/login-redirect', mainTip]);
    // Not committed: the toggle gains "Match my computer", the old theme file goes, a new stylesheet arrives.
    web.put('src/settings/ThemeToggle.tsx', THEME_TOGGLE(2));
    rmSync(join(web.dir, 'src', 'legacy', 'old-theme.js'));
    web.put('src/settings/print.css', '@media print {\n  :root[data-theme="dark"] {\n    --page: #ffffff;\n    --text: #000000;\n  }\n}\n');

    // acme-api: nothing changed, one commit not pushed.
    const api = repo('acme-api', 'acme-api');
    api.put('README.md', '# Acme API\n\nOrders, invoices and accounts.\n');
    api.put('src/server.ts', "import { createServer } from 'node:http';\n\ncreateServer((_, res) => res.end('ok')).listen(8080);\n");
    const apiTip = api.commit('Start the API', 60 * 24 * 20);
    api.run(api.dir, ['update-ref', 'refs/remotes/origin/main', apiTip]);
    api.run(api.dir, ['branch', '--set-upstream-to=origin/main', 'main']);
    api.put('src/health.ts', "export const health = () => ({ status: 'ok' });\n");
    api.commit('Add a health check', 60 * 3);

    // docs-site: a page being written.
    const docs = repo('docs-site', 'docs-site');
    docs.put('docs/index.md', '# Acme documentation\n\nStart here.\n');
    docs.put('docs/billing.md', '# Billing\n\nHow invoices work.\n');
    const docsTip = docs.commit('First pages', 60 * 24 * 30);
    docs.run(docs.dir, ['update-ref', 'refs/remotes/origin/main', docsTip]);
    docs.run(docs.dir, ['branch', '--set-upstream-to=origin/main', 'main']);
    docs.put('docs/billing.md', '# Billing\n\nHow invoices work.\n\n## Refunds\n\nA refund goes back to the card within five days.\n');
    docs.put('docs/webhooks.md', '# Webhooks\n\nWork in progress.\n');

    // mobile-app: clean and up to date.
    const mobile = repo('mobile-app', 'mobile-app');
    mobile.put('README.md', '# Acme mobile app\n');
    const mobileTip = mobile.commit('Start the mobile app', 60 * 24 * 40);
    mobile.run(mobile.dir, ['update-ref', 'refs/remotes/origin/main', mobileTip]);
    mobile.run(mobile.dir, ['branch', '--set-upstream-to=origin/main', 'main']);
    return true;
  } catch {
    return false;
  }
}

/** The same repositories as another computer would list them (the laptop has its own copies). */
export function laptopRepos(now: number): RepoInfo[] {
  const at = (m: number) => new Date(now - m * 60_000).toISOString();
  const commit = (hash: string, subject: string, m: number) => ({ hash, subject, author: 'Alex', at: at(m) });
  return [
    { path: '/Users/alex/code/acme-web', name: 'acme-web', remote: 'github.com/acme-co/acme-web', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 2, changed: 3, email: 'alex@acme.example', lastCommit: commit('c4d9e10', 'Add a theme picker to settings', 60 * 24 * 5) },
    { path: '/Users/alex/code/acme-billing', name: 'acme-billing', remote: 'github.com/acme-co/acme-billing', branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, changed: 0, email: 'alex@acme.example', lastCommit: commit('91ab2f7', 'Use the new renderer for invoices', 75) },
  ];
}

export function piRepos(now: number): RepoInfo[] {
  const at = (m: number) => new Date(now - m * 60_000).toISOString();
  return [
    { path: '/home/alex/projects/kitchen-display', name: 'kitchen-display', remote: 'github.com/alex-demo/kitchen-display', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, changed: 2, email: 'alex@acme.example', lastCommit: { hash: '7e1c0aa', subject: 'Add a weather widget', author: 'Alex', at: at(205) } },
    { path: '/home/alex/projects/sensor-logger', name: 'sensor-logger', remote: 'github.com/alex-demo/sensor-logger', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, changed: 0, email: 'alex@acme.example', lastCommit: { hash: '0b44d3e', subject: 'Log every minute', author: 'Alex', at: at(60 * 24 * 6) } },
  ];
}
