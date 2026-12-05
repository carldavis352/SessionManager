// Checks the documentation's links (npm run docs:check): every relative link, image and #anchor in
// the Markdown files must lead somewhere. Fails on the first broken ones, and says which images are
// never used. External links are not fetched.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { headings, markdownFiles, read, references, root, targetOf } from './docs/shared.ts';

const files = markdownFiles();
const anchors = new Map<string, Set<string>>();
const anchorsOf = (file: string): Set<string> => {
  if (!anchors.has(file)) anchors.set(file, new Set(headings(read(file)).map(h => h.slug)));
  return anchors.get(file)!;
};

const problems: string[] = [];
const used = new Set<string>();
let checked = 0;

for (const file of files) {
  for (const ref of references(read(file))) {
    const target = targetOf(file, ref.href);
    checked++;
    if (target.kind === 'external') continue;
    if (target.kind === 'github') {
      if (ref.kind === 'image') problems.push(`${file}: the image ${ref.href} is outside the repository`);
      continue;
    }
    if (target.kind === 'anchor') {
      if (target.fragment && !anchorsOf(target.file).has(target.fragment)) problems.push(`${file}: no heading for #${target.fragment}`);
      continue;
    }
    if (!existsSync(join(root, target.file))) {
      problems.push(`${file}: ${ref.kind === 'image' ? 'image' : 'link'} ${ref.href} points at ${target.file}, which does not exist`);
      continue;
    }
    if (ref.kind === 'image') used.add(target.file);
    if (target.fragment && target.file.endsWith('.md') && !anchorsOf(target.file).has(target.fragment)) {
      problems.push(`${file}: ${ref.href} has no heading #${target.fragment} in ${target.file}`);
    }
  }
}

const images = existsSync(join(root, 'docs', 'images')) ? readdirSync(join(root, 'docs', 'images')).filter(f => f.endsWith('.png')).map(f => `docs/images/${f}`) : [];
const unused = images.filter(f => !used.has(f));
for (const f of unused) console.log(`note: ${f} is not used by any document`);

if (problems.length) {
  console.error(`docs:check: ${problems.length} broken ${problems.length === 1 ? 'reference' : 'references'}:`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`docs:check: ${files.length} documents, ${checked} links and images checked, ${images.length} pictures: all lead somewhere.`);
