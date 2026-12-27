// Generates shared/map/siesta.json from tools/mapgen/siesta.mjs.
// Usage: node tools/mapgen/build_siesta.mjs
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSiesta } from './siesta.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../../shared/map/siesta.json');
const text = renderSiesta();
writeFileSync(out, text, 'utf8');
const data = JSON.parse(text);
const ramps = data.solids.filter((s) => s.kind === 'ramp').length;
const props = data.props.length;
console.log(`siesta.json: ${data.solids.length} solids (${ramps} ramps), ${props} props, ${data.callouts.length} callouts`);
