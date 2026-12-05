// The app's icons, drawn here rather than kept as binary files: a dark rounded square with three
// session rows, each with a status dot (working, idle, needs you). The PNGs an installed app and
// a phone's home screen need are drawn pixel by pixel, smoothed at the edges, and written with
// node:zlib; the SVG is the same picture for browsers that take one.

import { crc32, deflateSync } from 'node:zlib';

const BACKGROUND = [0x1b, 0x22, 0x2c] as const;
const BAR = [0xd5, 0xdb, 0xe4] as const;
const DOTS = [[0x4c, 0xc2, 0x7f], [0xf0, 0xb3, 0x3a], [0x5b, 0x8d, 0xef]] as const;

/** The picture on a 100-unit square: the rows (x, y, width, height) and their dots (x, y, radius). */
const ROWS = [0, 1, 2].map(i => ({ bar: { x: 40, y: 26 + i * 18, w: 38 - i * 8, h: 10 }, dot: { x: 28, y: 31 + i * 18, r: 6 } }));

/** Signed distance from a point to a rounded rectangle (negative inside). */
function roundedRect(px: number, py: number, x: number, y: number, w: number, h: number, r: number): number {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const qx = Math.abs(px - cx) - (w / 2 - r);
  const qy = Math.abs(py - cy) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const coverage = (distance: number, unit: number) => Math.min(1, Math.max(0, 0.5 - distance / unit));

/**
 * RGBA pixels for a square icon of `size` pixels. `maskable`: the background fills the square
 * and the picture keeps to the middle 80%, as launchers that cut their own shape want.
 */
export function iconPixels(size: number, maskable = false): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const scale = size / 100;
  const inset = maskable ? 10 : 0;
  const zoom = maskable ? 0.8 : 1;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      // In picture units, the pixel's centre.
      const ux = (px + 0.5) / scale;
      const uy = (py + 0.5) / scale;
      const unit = 1 / scale;
      const back = maskable ? 1 : coverage(roundedRect(ux, uy, 2, 2, 96, 96, 20), unit);
      let rgb: number[] = [...BACKGROUND];
      const ix = (ux - inset) / zoom;
      const iy = (uy - inset) / zoom;
      for (const [i, row] of ROWS.entries()) {
        const bar = coverage(roundedRect(ix, iy, row.bar.x, row.bar.y, row.bar.w, row.bar.h, 5) * zoom, unit);
        const dot = coverage((Math.hypot(ix - row.dot.x, iy - row.dot.y) - row.dot.r) * zoom, unit);
        rgb = rgb.map((c, k) => c + (BAR[k]! - c) * bar);
        rgb = rgb.map((c, k) => c + (DOTS[i]![k]! - c) * dot);
      }
      const at = (py * size + px) * 4;
      out[at] = Math.round(rgb[0]!);
      out[at + 1] = Math.round(rgb[1]!);
      out[at + 2] = Math.round(rgb[2]!);
      out[at + 3] = Math.round(back * 255);
    }
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A PNG of RGBA pixels. */
export function png(size: number, pixels: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    rows[y * (size * 4 + 1)] = 0; // no filter
    Buffer.from(pixels.buffer, pixels.byteOffset + y * size * 4, size * 4).copy(rows, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', new Uint8Array()),
  ]);
}

/** An .ico holding one PNG (as every current browser reads them). */
export function ico(size: number, image: Buffer): Buffer {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); // an icon
  head.writeUInt16LE(1, 4); // one image
  head[6] = size >= 256 ? 0 : size;
  head[7] = size >= 256 ? 0 : size;
  head.writeUInt16LE(1, 10); // colour planes
  head.writeUInt16LE(32, 12); // bits per pixel
  head.writeUInt32LE(image.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, image]);
}

const hex = (rgb: readonly number[]) => `#${rgb.map(c => c.toString(16).padStart(2, '0')).join('')}`;

/** The same picture as SVG. */
export function iconSvg(): string {
  const shapes = ROWS.map((row, i) =>
    `<rect x="${row.bar.x}" y="${row.bar.y}" width="${row.bar.w}" height="${row.bar.h}" rx="5" fill="${hex(BAR)}"/>` +
    `<circle cx="${row.dot.x}" cy="${row.dot.y}" r="${row.dot.r}" fill="${hex(DOTS[i]!)}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="2" y="2" width="96" height="96" rx="20" fill="${hex(BACKGROUND)}"/>${shapes}</svg>\n`;
}

/** Every icon file the app uses, by its path under the web folder. */
export function icons(): Record<string, Buffer> {
  return {
    'icons/icon.svg': Buffer.from(iconSvg()),
    'icons/icon-192.png': png(192, iconPixels(192)),
    'icons/icon-512.png': png(512, iconPixels(512)),
    'icons/maskable-512.png': png(512, iconPixels(512, true)),
    'icons/apple-touch-icon.png': png(180, iconPixels(180, true)),
    'favicon.ico': ico(32, png(32, iconPixels(32))),
  };
}
