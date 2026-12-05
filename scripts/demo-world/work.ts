// The demo world's companies, projects, tasks and skills, made through the manager's own API as the
// owner would (so what they look like is what the app does with them). Every name is invented.
export type Call = (method: string, path: string, body?: unknown, token?: string) => Promise<any>;

const web = 'github.com/acme-co/acme-web';
const api = 'github.com/acme-co/acme-api';
const billing = 'github.com/acme-co/acme-billing';
const mobile = 'github.com/acme-co/mobile-app';
const docs = 'github.com/acme-co/docs-site';

export interface WorkIds {
  checkout: string;
  releaseNotes: string;
  invoice: string;
  nightly: string;
  slowQuery: string;
  /** Sessions on the demo's own computer. */
  darkMode: string;
}

export interface Made {
  skills: { review: string; releaseStyle: string; deploy: string };
  companyId: string;
  taskIds: Record<string, number>;
}

export async function seedWork(call: Call, ids: WorkIds, aiToken: string): Promise<Made> {
  const acme = await call('POST', '/api/companies', { name: 'Acme Co', commitEmail: 'alex@acme.example' });
  const studio = await call('POST', '/api/companies', { name: 'Example Studio' });
  for (const repo of [web, api, billing, mobile, docs]) await call('POST', `/api/companies/${acme.id}/repos`, { add: [repo] });

  const site = await call('POST', '/api/projects', { companyId: acme.id, name: 'Website', description: 'The Acme storefront and its documentation.' });
  const billingProject = await call('POST', '/api/projects', { companyId: acme.id, name: 'Billing', description: 'Invoices, payments and the accounts API.' });
  const app = await call('POST', '/api/projects', { companyId: acme.id, name: 'Mobile app', description: 'The customer app for phones.' });
  const news = await call('POST', '/api/projects', { companyId: studio.id, name: 'Newsletter', description: 'The monthly newsletter.' });
  await call('POST', `/api/projects/${site.id}/repos`, { add: [web, docs] });
  await call('POST', `/api/projects/${billingProject.id}/repos`, { add: [api, billing] });
  await call('POST', `/api/projects/${app.id}/repos`, { add: [mobile] });

  const skillBody = (text: string) => text.trim();
  const review = await call('POST', '/api/skills', {
    name: 'Code review checklist', description: 'When asked to review a change.',
    body: skillBody(`
Review the change like a careful teammate.

- Say what the change does in one sentence first.
- Check for missing tests, unhandled errors and anything that touches money.
- List problems from most to least important; skip style nits the formatter catches.
- End with "ready to merge" or "needs changes".`),
  });
  const releaseStyle = await call('POST', '/api/skills', {
    name: 'Release notes style', description: 'When writing release notes or a changelog.',
    body: skillBody(`
Write release notes for customers, not developers.

- Group the changes as **Features**, **Fixes** and **Chores**.
- One line each, starting with a verb; link the pull request number.
- Leave out changes customers cannot see.`),
  });
  const deploy = await call('POST', '/api/skills', {
    name: 'Deploy to staging', description: 'When asked to put a build on staging.',
    body: '', versions: {
      claude: 'Run `npm run build`, then `./scripts/deploy.sh staging`. Report the staging URL and the commit it runs.',
      codex: 'Build with `npm run build` and deploy with `./scripts/deploy.sh staging`. Print the staging URL when done.',
    },
  });
  // A skill an AI app wrote itself: listed with its name beside it.
  await call('POST', '/api/skills', {
    name: 'Answer from Telegram', description: 'When the request comes from a chat app.',
    body: 'Keep answers under five lines. Say which computer and session you used.',
  }, aiToken);
  await call('PUT', '/api/overseer/skills', { skills: [review.id] });

  const taskIds: Record<string, number> = {};
  const task = async (key: string, body: Record<string, unknown>) => { taskIds[key] = (await call('POST', '/api/tasks', body)).id; return taskIds[key]!; };

  const dark = await task('darkMode', { projectId: site.id, title: 'Add a dark mode to the settings page', description: 'A theme picker in Settings with Light, Dark and Match my computer. Remember the choice.', status: 'doing', repos: [web], skills: [review.id] });
  const checkout = await task('checkout', { projectId: site.id, title: 'Check every checkout field when the customer leaves it', description: 'Show a clear message under each field. Cover the email and name checks with tests.', status: 'doing', repos: [web] });
  await task('cart', { projectId: site.id, title: 'Fix the cart total when a coupon is used', description: 'The total counts the coupon twice.', status: 'review', repos: [web] });
  const notes = await task('notes', { projectId: site.id, title: 'Write the release notes for v2.3', description: 'From the pull requests merged since v2.2.', status: 'doing', repos: [web], skills: [releaseStyle.id] });
  await task('coupons', { projectId: site.id, title: 'Add coupon codes', description: 'Customers can enter a code at checkout.', status: 'done', repos: [web] });
  const slow = await task('slow', { projectId: billingProject.id, title: 'Speed up the usage dashboard for big accounts', description: 'It takes four seconds to load. Find the slow query.', status: 'todo', repos: [api] });
  const invoice = await task('invoice', { projectId: billingProject.id, title: 'Move the invoice PDF export to the new renderer', description: 'Same layout as before, but rendered by the new library.', status: 'review', repos: [billing] });
  const nightly = await task('nightly', { projectId: billingProject.id, title: 'Update the nightly dependencies', description: 'Update the packages that changed overnight and run the tests.', status: 'todo', repos: [api] });
  await task('push', { projectId: app.id, title: 'Plan how push notifications will work', description: 'Which events notify the customer, and how they turn them off.', status: 'todo', repos: [mobile] });
  await task('newsletter', { projectId: news.id, title: 'Draft the December newsletter', description: 'Three short items and a photo.', status: 'todo' });
  await task('logo', { projectId: news.id, title: 'Pick the header image', description: '', status: 'done' });

  const link = (task: number, sessionId: string) => call('PATCH', `/api/tasks/${task}`, { linkSession: sessionId });
  await link(checkout, ids.checkout);
  await link(notes, ids.releaseNotes);
  await link(invoice, ids.invoice);
  await link(nightly, ids.nightly);
  await link(slow, ids.slowQuery);
  await link(dark, ids.darkMode);

  await call('POST', `/api/tasks/${invoice}/notes`, { title: 'Report from the session', text: 'The export now uses the new renderer.\n\n- Layout matches the old invoices to the pixel on the 5 samples I compared\n- All 31 tests pass\n- **Needs a look:** the new renderer needs `fonts/` copied into the build; I added that to the deploy script.' });
  await call('POST', `/api/tasks/${checkout}/notes`, { title: 'Context', text: 'Customers abandon checkout when an error appears only after they press Pay. Keep the messages short and polite.', context: true });
  return { skills: { review: review.id, releaseStyle: releaseStyle.id, deploy: deploy.id }, companyId: acme.id, taskIds };
}
