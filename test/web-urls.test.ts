// Links in the page: only web and mail addresses, or paths that stay on this very site; a link
// whose words name another site says where it really goes; pasted text cannot press keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiddenHost, safeUrl } from '../web/src/logic/urls.ts';
import { cleanPaste } from '../web/src/logic/keys.ts';

const ORIGIN = 'http://manager.example.ts.net:7400';

test('paths in the app stay on its origin; other addresses only for the web and mail', () => {
  assert.equal(safeUrl('/sessions/abc?x=1#y', ORIGIN), '/sessions/abc?x=1#y');
  for (const away of ['/\x5cevil.example/x', '/\t/evil.example', '//evil.example', '/\x5c\x5cevil.example', ' //evil.example']) {
    assert.equal(safeUrl(away, ORIGIN), undefined, JSON.stringify(away));
  }
  assert.equal(safeUrl('https://example.com/a', ORIGIN), 'https://example.com/a');
  assert.equal(safeUrl('mailto:someone@example.com', ORIGIN), 'mailto:someone@example.com');
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'relative/path', 'file:///etc/passwd', 'ftp://example.com']) {
    assert.equal(safeUrl(bad, ORIGIN), undefined, bad);
  }
});

test('a link whose words name another host shows where it really goes', () => {
  assert.equal(hiddenHost('https://bank.example/login', 'https://evil.example/login'), 'evil.example');
  assert.equal(hiddenHost('bank.example', 'https://evil.example/'), 'evil.example');
  assert.equal(hiddenHost('www.example.com/docs', 'https://example.com/docs'), undefined, 'the same host');
  assert.equal(hiddenHost('the docs', 'https://example.com/docs'), undefined, 'not an address');
  assert.equal(hiddenHost('someone@example.com', 'mailto:someone@example.com'), undefined);
});

test('pasted text keeps tabs and line breaks and loses every other control character', () => {
  assert.equal(cleanPaste('a\tb\r\nc'), 'a\tb\r\nc');
  assert.equal(cleanPaste('ok\x1b[201~\x03rm -rf /\x1b'), 'ok[201~rm -rf /');
  assert.equal(cleanPaste('\x9b6n\x7fé漢'), '6né漢');
});
