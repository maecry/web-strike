// Generates shared/map/{siesta,medina,zoco}.json from tools/mapgen/*.mjs.
// Usage: node tools/mapgen/build_all.mjs
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMedina } from './medina.mjs';
import { renderSiesta } from './siesta.mjs';
import { renderZoco } from './zoco.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const maps = [
  ['siesta', renderSiesta],
  ['medina', renderMedina],
  ['zoco', renderZoco],
];
for (const [name, render] of maps) {
  const out = resolve(here, `../../shared/map/${name}.json`);
  const text = render();
  writeFileSync(out, text, 'utf8');
  const data = JSON.parse(text);
  const ramps = data.solids.filter((s) => s.kind === 'ramp').length;
  console.log(`${name}.json: ${data.solids.length} solids (${ramps} ramps), ${data.props.length} props, ${data.callouts.length} callouts`);
}
