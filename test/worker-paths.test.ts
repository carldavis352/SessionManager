// Paths and programs on Windows: a share is taken only inside an approved folder the owner set on
// one, device paths never; Windows's own tools are run by their full path; ps dates are read in C.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { psStartTime } from '../src/worker/processes.ts';
import { isLocalPath, plainPath } from '../src/worker/files/roots.ts';
import { systemRoot, windowsTool } from '../src/worker/wintools.ts';

test('a share is a place to work only inside an approved folder the owner set on one', () => {
  const roots = ['\\\\wsl.localhost\\Ubuntu\\home\\alex\\projects', 'C:\\work'];
  assert.equal(isLocalPath('\\\\wsl.localhost\\Ubuntu\\home\\alex\\projects\\app', roots), true);
  assert.equal(isLocalPath('\\\\wsl.localhost\\Ubuntu\\home\\alex\\projects', roots), true);
  for (const p of [
    '\\\\wsl.localhost\\Ubuntu\\home\\alex\\.ssh', '\\\\wsl.localhost\\Ubuntu\\home\\alex\\projects\\..\\.ssh',
    '\\\\server\\share\\x', '//server/share/x', '\\\\wsl.localhost\\Ubuntu\\home\\alex\\projects-other',
  ]) assert.equal(isLocalPath(p, roots), false, p);
  // A root realpath gave in its long form counts as the share it is.
  assert.equal(isLocalPath('\\\\server\\share\\app', ['\\\\?\\UNC\\server\\share']), true);
  // Device paths are never taken from a request, even when they name a drive.
  for (const p of ['\\\\?\\C:\\work\\x', '\\\\.\\pipe\\x', '\\??\\C:\\work', '\\\\?\\UNC\\server\\share\\app']) {
    assert.equal(isLocalPath(p, [...roots, '\\\\server\\share']), false, p);
  }
  assert.equal(isLocalPath('C:\\work\\app', roots), true);
});

test('realpath\'s long forms are read as the plain path they are', () => {
  assert.equal(plainPath('\\\\?\\UNC\\server\\share\\app'), '\\\\server\\share\\app');
  assert.equal(plainPath('\\\\?\\C:\\work\\app'), 'C:\\work\\app');
  assert.equal(plainPath('\\\\.\\pipe\\x'), '\\\\.\\pipe\\x');
  assert.equal(plainPath('/home/alex'), '/home/alex');
});

test('Windows\'s own tools are run from the system folder, never whatever PATH finds first', () => {
  const env = { SystemRoot: 'D:\\Windows' };
  assert.equal(windowsTool('whoami', env), 'D:\\Windows\\System32\\whoami.exe');
  assert.equal(windowsTool('icacls', env), 'D:\\Windows\\System32\\icacls.exe');
  assert.equal(windowsTool('tasklist', env), 'D:\\Windows\\System32\\tasklist.exe');
  assert.equal(windowsTool('powershell', env), 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  for (const odd of [undefined, '', 'Windows', '\\\\server\\share', 'C:\\Win"dows', '%TEMP%']) {
    assert.equal(systemRoot({ SystemRoot: odd }), 'C:\\Windows', String(odd));
  }
});

test('ps is asked for a start time in the C locale, so its date can be read', async () => {
  let seen: Record<string, string | undefined> | undefined;
  const at = await psStartTime(42, async (file, args, _ms, env) => {
    assert.deepEqual([file, ...args], ['ps', '-o', 'lstart=', '-p', '42']);
    seen = env;
    return 'Fri Dec  4 09:00:00 2026\n';
  });
  assert.equal(seen?.LC_ALL, 'C');
  assert.equal(seen?.LANG, 'C');
  assert.equal(new Date(at!).getTime(), new Date(2026, 11, 4, 9, 0, 0).getTime());
  assert.equal(await psStartTime(42, async () => 'ven.  4 déc. 09:00:00 2026'), undefined);
  assert.equal(await psStartTime(42, async () => { throw new Error('gone'); }), undefined);
});
