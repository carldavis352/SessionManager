// Secrets in what CLIs write are redacted before anything is shown, in every common form, while
// ordinary code and prose come through unchanged; and redaction stays fast whatever the text:
// one worker reads every session's transcript.
// Every secret here is invented, and token-shaped ones are built at run time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCall, redact, redactShort } from '../src/shared/transcripts/index.ts';

const fakeGithub = () => 'ghp_' + 'x'.repeat(36);
/** Shaped like a password or token: letters and digits mixed, 8+ long. */
const fake = () => ['k8Fz', '2q9x', 'Pw7'].join('');

/** Ordinary code and prose about secrets, which must come out exactly as it went in. */
const ORDINARY = [
  'function login(username: string, password: string): Promise<User> {',
  'async function refresh(token: string) {',
  'const token = await getToken();',
  "const res = await fetch(url, { credentials: 'include' });",
  'token_count: 512',
  'tokenizer = AutoTokenizer.from_pretrained("bert-base-uncased")',
  'secret: process.env.SECRET,',
  'if (password === confirm) return true;',
  'Reset your password and try again.',
  'Use Basic authentication.',
  'The access token expired, so sign in again.',
  'const apiKey = config.apiKey;',
  'export GITHUB_TOKEN=$GITHUB_TOKEN',
  'set NPM_TOKEN=%NPM_TOKEN%',
  'password = input("Password: ")',
  'self.secret_key = secret_key',
  '"max_tokens": 4096, "input_tokens": 12',
  'tokens = text.split()',
  'private_key: Optional[str] = None',
  'token = None',
  'Bearer tokens are sent in the Authorization header.',
  'The Authorization: header is missing.',
  'secretName: "db-credentials"',
  "mode: 'same-origin', token: 'abc'",
  'if not password:',
  'password_hash = bcrypt.hash(password)',
  'TOKEN_EXPIRY=3600',
  'access_token_url: "https://example.com/oauth/token"',
  'A Basic plan includes 3 seats.',
  'The api key is stored in the settings page.',
  'Set a Cookie: header from the server.',
  'We discussed -----BEGIN PRIVATE ' + 'KEY----- markers in PEM files.',
  'See -----END PRIVATE ' + 'KEY----- at the end.',
  'git clone ssh://git@example.com/repo.git',
];

test('ordinary code and prose about passwords and tokens is left as it is', () => {
  for (const line of ORDINARY) assert.equal(redact(line), line);
  const all = ORDINARY.join('\n');
  assert.equal(redact(all), all);
});

test('credentials after an auth scheme are redacted, not the scheme', () => {
  const s = fake();
  assert.equal(redact(`Authorization: Bearer ${s}`), 'Authorization: Bearer [REDACTED]');
  assert.equal(redact('curl -H "Authorization: Basic ' + 'dXNlcjpwYXNz" https://example.com'), 'curl -H "Authorization: Basic [REDACTED]" https://example.com');
  assert.equal(redact(`authorization=token ${s}`), 'authorization=token [REDACTED]');
  assert.equal(redact(`sent Bearer ${s}. Done`), 'sent Bearer [REDACTED]. Done');
  assert.equal(redact(`cookie: session=${s}; theme=dark\nnext`), 'cookie: [REDACTED]\nnext');
});

test('settings named as secrets are redacted in env, JSON, YAML and flag form', () => {
  const s = fake();
  const cases: [string, string][] = [
    [`{"workerToken": "${s}", "dashboardToken": "${s}", "token": "${s}", "port": 7410}`,
      '{"workerToken": "[REDACTED]", "dashboardToken": "[REDACTED]", "token": "[REDACTED]", "port": 7410}'],
    [`SM_TOKEN=${s} GITHUB_TOKEN=${s} NPM_TOKEN=${s} next`, 'SM_TOKEN=[REDACTED] GITHUB_TOKEN=[REDACTED] NPM_TOKEN=[REDACTED] next'],
    ['export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY', 'export AWS_SECRET_ACCESS_KEY=[REDACTED]'],
    [`private_key = ${s}`, 'private_key = [REDACTED]'],
    ['password: "my secret pass phrase" ok', 'password: "[REDACTED]" ok'],
    ["cfg = {'client_secret': 'two words', 'user': 'alex'}", "cfg = {'client_secret': '[REDACTED]', 'user': 'alex'}"],
    [`api_key: ${s}`, 'api_key: [REDACTED]'],
    [`--password ${s} --token=${s}`, '--password [REDACTED] --token=[REDACTED]'],
    [`https://example.com/cb?access_token=${s}&state=1`, 'https://example.com/cb?access_token=[REDACTED]&state=1'],
    [`the password is ${s}`, 'the password is [REDACTED]'],
    [`const token = "${s}";`, 'const token = "[REDACTED]";'],
  ];
  for (const [input, want] of cases) assert.equal(redact(input), want, input);
});

test('passwords in URLs are redacted, the rest of the URL kept', () => {
  assert.equal(redact(`git clone https://alex:${'hun' + 'ter2'}@example.com/repo.git`), 'git clone https://alex:[REDACTED]@example.com/repo.git');
  assert.equal(redact('postgres://u:p@db.example.com:5432/app'), 'postgres://u:[REDACTED]@db.example.com:5432/app');
  assert.equal(redact(`https://x-access-token:${fakeGithub()}@github.com/o/r`), 'https://x-access-token:[REDACTED]@github.com/o/r');
  assert.equal(redact(`https://${'a1b2c3d4'.repeat(3)}@example.com/x`), 'https://[REDACTED]@example.com/x', 'a user name as long as a token');
});

test('a private key block is redacted whole; a marker alone keeps the text around it', () => {
  const body = ('Q'.repeat(64) + '\n').repeat(3);
  const begin = '-----BEGIN OPENSSH PRIVATE ' + 'KEY-----';
  const end = '-----END OPENSSH PRIVATE ' + 'KEY-----';
  assert.equal(redact(`a\n${begin}\n${body}${end}\nb`), 'a\n[REDACTED]\nb');
  // Cut off: only the key lines beside the marker go.
  assert.equal(redact(`a\n${begin}\n${body}and then words`), `a\n${begin}\n[REDACTED]\nand then words`);
  assert.equal(redact(`words first\n${body}${end}\nafter`), `words first\n[REDACTED]\n${end}\nafter`);
  // Named in prose: nothing before or after is lost.
  const prose = `Keys start with ${begin} and end with a line.\nThe rest of this message stays.`;
  assert.equal(redact(prose), prose);
  const ended = `Some text before.\nMore text.\n${end} closes it.`;
  assert.equal(redact(ended), ended);
});

test('worst-case text is redacted in well under 50 ms', () => {
  const inputs: [string, string][] = [
    ['a name then 60 KB of spaces', 'password' + ' '.repeat(60_000)],
    ['40,000 unterminated key starts', '-----BEGIN RSA PRIVATE ' + 'KEY-----\n'.repeat(40_000)],
    ['40,000 key ends', '-----END RSA PRIVATE ' + 'KEY-----\n'.repeat(40_000)],
    ['a long key body with no end', '-----BEGIN RSA PRIVATE ' + 'KEY-----\n' + ('A'.repeat(64) + '\n').repeat(20_000)],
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
    // The best of three runs: the time the work takes, not a busy machine's pauses.
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      redact(text);
      best = Math.min(best, performance.now() - started);
    }
    assert.ok(best < 50, `${what}: ${best.toFixed(1)} ms`);
  }
});

test('long text is cut before it is redacted, and no part of a secret at a cut is shown', () => {
  const token = fakeGithub();
  // A secret exactly where the start is cut, and one where the end begins.
  const text = 'a'.repeat(2395) + ` ${token} ` + 'b '.repeat(40_000) + ` password=${fake()}${'p'.repeat(30)} ` + 'c'.repeat(1590);
  for (const max of [4000, 4007, 3990]) {
    const out = redactShort(text, max);
    assert.ok(out.length < max + 100, `${out.length}`);
    assert.ok(!/x{6}|p{6}/.test(out), out.slice(0, 200));
    assert.match(out, /characters left out/);
  }
  // An unbroken secret of unknown shape, longer than any margin, across either cut: none of it shown.
  const blob = () => 'Z9'.repeat(1500);
  for (const long of ['w '.repeat(1190) + blob() + ' ' + 'v '.repeat(5000), 'v '.repeat(5000) + blob() + ' ' + 'w '.repeat(600)]) {
    assert.ok(!redactShort(long, 4000).includes('Z9'), 'a word straddling a cut is left out whole');
  }
  // A whole huge tool input or output is never handed to the patterns: still fast.
  const huge = ('password' + ' '.repeat(1000)).repeat(4000);
  const started = performance.now();
  const step = describeCall('Bash', { command: huge });
  assert.ok(performance.now() - started < 50);
  assert.ok(step.input!.length < 2100 && step.title!.length <= 200);
});
