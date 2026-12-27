// Reports raw and gzip sizes of served generated output: generated/webroot + generated/assets.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = 'generated';
const groups = new Map();
let totalRaw = 0;
let totalGz = 0;

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(abs);
      continue;
    }
    const data = readFileSync(abs);
    const gz = gzipSync(data, { level: 9 }).length;
    totalRaw += data.length;
    totalGz += gz;
    const rel = relative(root, abs).split(sep);
    let key;
    if (rel[0] === 'webroot') key = 'webroot';
    else if (rel[0] === 'assets') key = `assets/${rel.slice(1, 3).join('/')}`;
    else continue;
    const g = groups.get(key) ?? { files: 0, raw: 0, gz: 0 };
    g.files += 1;
    g.raw += data.length;
    g.gz += gz;
    groups.set(key, g);
  }
}

for (const dir of ['webroot', 'assets']) {
  if (statSync(join(root, dir)).isDirectory()) walk(join(root, dir));
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
for (const [key, g] of [...groups].sort((a, b) => b[1].gz - a[1].gz)) {
  console.log(`${key.padEnd(28)} ${String(g.files).padStart(4)} files  raw ${mb(g.raw).padStart(8)}  gzip ${mb(g.gz).padStart(8)}`);
}
console.log(`${'TOTAL (webroot+assets)'.padEnd(28)} ${' '.repeat(4)}        raw ${mb(totalRaw).padStart(8)}  gzip ${mb(totalGz).padStart(8)}`);
