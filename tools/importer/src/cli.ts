import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGameData, loadTuning, type GameData } from './items';

export interface ImportReport {
  stage: 'data';
  sourceDir: string;
  generatedAt: string;
  counts: { weapons: number; grenades: number; gear: number };
  warnings: string[];
}

/** Data stage of the importer: validates the source root and writes generated/data/*.json. */
export function runDataStage(sourceDir: string, repoRoot: string): { data: GameData; report: ImportReport } {
  const itemsPath = join(sourceDir, 'scripts', 'items', 'items_game.txt');
  const vpkPath = join(sourceDir, 'pak01_dir.vpk');
  const missing = [itemsPath, vpkPath].filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(
      `Invalid reference game directory "${sourceDir}": missing ${missing.join(', ')}. ` +
        'Pass the local reference-game directory that contains scripts/items/items_game.txt and pak01_dir.vpk.',
    );
  }

  const tuningPath = join(repoRoot, 'shared', 'data', 'tuning.json');
  const data = buildGameData(sourceDir, loadTuning(tuningPath));

  const outDir = join(repoRoot, 'generated', 'data');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'weapons.json'), `${JSON.stringify(data, null, 2)}\n`);

  const report: ImportReport = {
    stage: 'data',
    sourceDir: resolve(sourceDir),
    generatedAt: new Date().toISOString(),
    counts: {
      weapons: Object.keys(data.weapons).length,
      grenades: Object.keys(data.grenades).length,
      gear: Object.keys(data.gear).length,
    },
    warnings: [],
  };
  writeFileSync(join(outDir, 'import-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return { data, report };
}

function main(argv: string[]): number {
  const [sourceDir, repoRoot] = argv;
  if (!sourceDir || !repoRoot) {
    console.error('Usage: npm --prefix tools/importer run import -- <sourceDir> <repoRoot>');
    return 1;
  }
  // `npm --prefix tools/importer run import -- <src> .` runs with cwd=tools/importer; INIT_CWD is the caller's cwd.
  const repoRootAbs = resolve(process.env.INIT_CWD ?? process.cwd(), repoRoot);
  const { report } = runDataStage(sourceDir, repoRootAbs);
  const outPath = join(repoRootAbs, 'generated', 'data', 'weapons.json');
  console.log(
    `Wrote ${outPath} (${report.counts.weapons} weapons, ${report.counts.grenades} grenades, ${report.counts.gear} gear)`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`Import failed: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
