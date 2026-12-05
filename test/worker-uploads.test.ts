// Pictures and files sent from the dashboard are saved under safe names, where the owner chose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { MAX_FILE_BYTES, MAX_IMAGE_BYTES, chosenFolder, imageType, saveUpload, uploadsFolder } from '../src/worker/files/uploads.ts';

// The smallest real files of each kind are not needed: the type is told from the first bytes.
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a picture')]);
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('rest')]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]);

test('a picture is recognised by its content, not its name', () => {
  assert.equal(imageType(png), 'png');
  assert.equal(imageType(jpg), 'jpg');
  assert.equal(imageType(Buffer.from('GIF89a....')), 'gif');
  assert.equal(imageType(webp), 'webp');
  assert.equal(imageType(Buffer.from('#!/bin/sh\nrm -rf ~\n')), undefined);
  assert.equal(imageType(Buffer.from('RIFF....WAVEfmt ')), undefined);
  assert.equal(imageType(Buffer.alloc(0)), undefined);
});

test('the uploads folder is the one set, with ~ for the home folder, or Downloads', () => {
  const home = resolve('/home/alex');
  assert.equal(uploadsFolder(undefined, home), join(home, 'Downloads'));
  assert.equal(uploadsFolder('  ', home), join(home, 'Downloads'));
  assert.equal(uploadsFolder('~', home), home);
  assert.equal(uploadsFolder('~/inbox', home), join(home, 'inbox'));
  assert.equal(uploadsFolder(resolve('/srv/uploads'), home), resolve('/srv/uploads'));
});

test('pictures and files are saved in the uploads folder under a safe name, and nothing there is removed', async () => {
  const folder = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-uploads-'))), 'Downloads');
  try {
    const now = new Date('2026-10-06T23:15:09Z');
    // Made when it is missing; a name cannot move it elsewhere.
    const path = await saveUpload(folder, '../../My Screen Shot (1).PNG', png, 'picture', now);
    assert.equal(dirname(path), folder);
    assert.equal(basename(path), '20261006-231509-My Screen Shot (1).png');
    assert.deepEqual(readFileSync(path), png);
    // A picture's extension follows its content, and a second one in the same second gets its own name.
    assert.equal(basename(await saveUpload(folder, 'photo.png', jpg, 'picture', now)), '20261006-231509-photo.jpg');
    assert.equal(basename(await saveUpload(folder, 'photo.png', jpg, 'picture', now)), '20261006-231509-photo-2.jpg');
    assert.equal(basename(await saveUpload(folder, '???', webp, 'picture', now)), '20261006-231509-___.webp');
    // Names Windows or a shell would read as more are made safe (sanitizeFileName).
    assert.equal(basename(await saveUpload(folder, 'aux', webp, 'picture', now)), '20261006-231509-_aux.webp');
    assert.equal(basename(await saveUpload(folder, 'a:b*c|d.png', webp, 'picture', now)), '20261006-231509-a_b_c_d.webp');
    await assert.rejects(saveUpload(folder, 'script.png', Buffer.from('#!/bin/sh\n'), 'picture', now), /Only PNG, JPEG, GIF and WebP/);
    await assert.rejects(saveUpload(folder, 'empty.png', Buffer.alloc(0), 'picture', now), /picture is empty/);
    await assert.rejects(saveUpload(folder, 'huge.png', Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES)]), 'picture', now), /larger than 15 MB/);

    // Any other file keeps the extension of its name.
    const report = await saveUpload(folder, 'Q3 report.pdf', Buffer.from('%PDF-1.7 ...'), 'file', now);
    assert.equal(basename(report), '20261006-231509-Q3 report.pdf');
    assert.equal(basename(await saveUpload(folder, '/etc/passwd', Buffer.from('x'), 'file', now)), '20261006-231509-passwd');
    assert.equal(basename(await saveUpload(folder, '.env', Buffer.from('x'), 'file', now)), '20261006-231509-file.env');
    await assert.rejects(saveUpload(folder, 'empty.txt', Buffer.alloc(0), 'file', now), /file is empty/);
    await assert.rejects(saveUpload(folder, 'huge.bin', Buffer.alloc(MAX_FILE_BYTES + 1), 'file', now), /larger than 20 MB/);

    // What was in the folder already is left alone.
    writeFileSync(join(folder, 'mine.txt'), 'the owner\'s own');
    await saveUpload(folder, 'later.png', png, 'picture', new Date('2026-12-01T00:00:00Z'));
    assert.ok(readdirSync(folder).includes('mine.txt'));
    assert.ok(readdirSync(folder).includes('20261006-231509-My Screen Shot (1).png'));

    // Several at once in the same second each get a name of their own.
    const many = await Promise.all([1, 2, 3].map(() => saveUpload(folder, 'burst.png', png, 'picture', now)));
    assert.equal(new Set(many).size, 3);
  } finally {
    rmSync(dirname(folder), { recursive: true, force: true });
  }
});

test('a folder chosen in the dashboard is a whole path or one from the home folder', () => {
  const home = resolve('/home/alex');
  assert.equal(chosenFolder('~/pictures', home), join(home, 'pictures'));
  assert.equal(chosenFolder('~', home), home);
  assert.equal(chosenFolder(resolve('/srv/inbox'), home), resolve('/srv/inbox'));
  for (const bad of ['pictures', './x', '', 'C:relative', `${resolve('/srv')}\nx`]) {
    if (bad === 'C:relative' && process.platform !== 'win32') continue;
    assert.throws(() => chosenFolder(bad, home), /Not a whole path/, bad);
  }
});
