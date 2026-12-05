// Secrets in what CLIs write are redacted before anything is shown, in every common form, and
// redaction stays fast whatever the text: one worker reads every session's transcript.
// Every secret here is invented, and token-shaped ones are built at run time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCall, redact, redactShort } from '../src/shared/transcripts/index.ts';

const fakeGithub = () => 'ghp_' + 'x'.repeat(36);
const fakeSecret = () => ['not', 'a', 'real', 'secret', '42'].join('-');

test('credentials after an auth scheme are redacted, not the scheme', () => {
  const s = fakeSecret();
  assert.equal(redact(`Authorization: Bearer ${s}`), 'Authorization: Bearer [REDACTED]');
  assert.equal(redact(`curl -H "Authorization: Basic ${s}" https://example.com`), 'curl -H "Authorization: Basic [REDACTED]" https://example.com');
  assert.equal(redact(`authorization=token ${s}`), 'authorization=token [REDACTED]');
  assert.equal(redact(`sent Bearer ${s} along`), 'sent Bearer [REDACTED] along');
  assert.equal(redact(`cookie: session=${s}; theme=dark\nnext`), 'cookie: [REDACTED]\nnext');
  // Words, not credentials.
  for (const prose of ['Basic setup is easy.', 'Token validation failed.', 'a bearer token is needed']) assert.equal(redact(prose), prose);
});

test('settings named as secrets are redacted in env, JSON, YAML and flag form', () => {
  const s = fakeSecret();
  const cases: [string, string][] = [
    [`{"workerToken": "${s}", "dashboardToken": "${s}", "token": "${s}", "port": 7410}`,
      '{"workerToken": "[REDACTED]", "dashboardToken": "[REDACTED]", "token": "[REDACTED]", "port": 7410}'],
    [`SM_TOKEN=${s} GITHUB_TOKEN=${s} NPM_TOKEN=${s} next`, 'SM_TOKEN=[REDACTED] GITHUB_TOKEN=[REDACTED] NPM_TOKEN=[REDACTED] next'],
    [`export AWS_SECRET_ACCESS_KEY=${s}`, 'export AWS_SECRET_ACCESS_KEY=[REDACTED]'],
    [`private_key = ${s}`, 'private_key = [REDACTED]'],
    ['password: "my secret pass phrase" ok', 'password: "[REDACTED]" ok'],
    ["cfg = {'client_secret': 'two words', 'user': 'alex'}", "cfg = {'client_secret': '[REDACTED]', 'user': 'alex'}"],
    ['api_key: some value here', 'api_key: [REDACTED]'],
    [`--password ${s} --token=${s}`, '--password [REDACTED] --token=[REDACTED]'],
    [`https://example.com/cb?access_token=${s}&state=1`, 'https://example.com/cb?access_token=[REDACTED]&state=1'],
    ['the password is hunter2', 'the password is [REDACTED]'],
  ];
  for (const [input, want] of cases) assert.equal(redact(input), want, input);
  // Counts of tokens are not secrets.
  assert.equal(redact('"max_tokens": 4096, "input_tokens": 12'), '"max_tokens": 4096, "input_tokens": 12');
  assert.equal(redact('"token": null'), '"token": null');
});

test('passwords in URLs are redacted, the rest of the URL kept', () => {
  assert.equal(redact('git clone https://alex:hunter2@example.com/repo.git'), 'git clone https://alex:[REDACTED]@example.com/repo.git');
  assert.equal(redact('postgres://u:p@db.example.com:5432/app'), 'postgres://u:[REDACTED]@db.example.com:5432/app');
  assert.equal(redact(`https://x-access-token:${fakeGithub()}@github.com/o/r`), 'https://x-access-token:[REDACTED]@github.com/o/r');
  assert.equal(redact(`https://${'a1b2c3d4'.repeat(3)}@example.com/x`), 'https://[REDACTED]@example.com/x', 'a user name as long as a token');
  assert.equal(redact('ssh://git@example.com/repo.git'), 'ssh://git@example.com/repo.git');
});

test('a private key is redacted even when its end is missing or cut off', () => {
  const begin = '-----BEGIN OPENSSH PRIVATE KEY-----';
  assert.equal(redact(`a\n${begin}\nAAAA\nBBBB`), 'a\n[REDACTED]');
  assert.equal(redact('BBBB\nCCCC\n-----END OPENSSH PRIVATE KEY-----\nafter'), '[REDACTED]\nafter');
});

test('worst-case text is redacted in well under 50 ms', () => {
  const inputs: [string, string][] = [
    ['a name then 60 KB of spaces', 'password' + ' '.repeat(60_000)],
    ['40,000 unterminated key starts', '-----BEGIN RSA PRIVATE KEY-----\n'.repeat(40_000)],
    ['a 60 KB name made of keywords', 'token'.repeat(12_000)],
    ['dashes between letters', 'a-'.repeat(30_000)],
    ['unclosed quoted values', ('token="' + 'x'.repeat(100)).repeat(600)],
    ['a colon value of many words', 'password: ' + 'a '.repeat(30_000)],
    ['scheme starts without a URL', 'a://'.repeat(15_000)],
    ['dotted keywords', '.secret'.repeat(8_000)],
    ['schemes without credentials', 'Bearer '.repeat(10_000)],
    ['headers without values', 'authorization: '.repeat(4_000)],
    ['URL user names without @', ('https://' + 'u'.repeat(200) + ':').repeat(300)],
  ];
  for (const [what, text] of inputs) {
    const started = performance.now();
    redact(text);
    const ms = performance.now() - started;
    assert.ok(ms < 50, `${what}: ${ms.toFixed(1)} ms`);
  }
});

test('long text is cut before it is redacted, and half a secret at a cut is never shown', () => {
  const token = fakeGithub();
  // A secret exactly where the start is cut, and one where the end begins.
  const text = 'a'.repeat(2395) + ` ${token} ` + 'b '.repeat(40_000) + ` password=${'p'.repeat(30)} ` + 'c'.repeat(1590);
  for (const max of [4000, 4007, 3990]) {
    const out = redactShort(text, max);
    assert.ok(out.length < max + 100, `${out.length}`);
    assert.ok(!/x{6}|p{6}/.test(out), out.slice(0, 200));
    assert.match(out, /characters left out/);
  }
  // A whole huge tool input or output is never handed to the patterns: still fast.
  const huge = ('password' + ' '.repeat(1000)).repeat(4000);
  const started = performance.now();
  const step = describeCall('Bash', { command: huge });
  assert.ok(performance.now() - started < 50);
  assert.ok(step.input!.length < 2100 && step.title!.length <= 200);
});
