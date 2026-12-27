import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runImport } from './media';

async function main(argv: string[]): Promise<number> {
  const [sourceDir, repoRoot] = argv;
  if (!sourceDir || !repoRoot) {
    console.error('Usage: npm --prefix tools/importer run import -- <sourceDir> <repoRoot>');
    return 1;
  }
  // `npm --prefix tools/importer run import -- <src> .` runs with cwd=tools/importer; INIT_CWD is the caller's cwd.
  const repoRootAbs = resolve(process.env.INIT_CWD ?? process.cwd(), repoRoot);
  const result = await runImport(sourceDir, repoRootAbs);
  for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
  console.log(
    `Wrote ${join(repoRootAbs, 'generated', 'data', 'weapons.json')} (${Object.keys(result.weapons.weapons).length} weapons, ` +
      `${Object.keys(result.weapons.grenades).length} grenades, ${Object.keys(result.weapons.gear).length} gear, ` +
      `${result.weapons.knives.length} knives)`,
  );
  console.log(
    `Wrote ${join(repoRootAbs, 'generated', 'assets', 'manifest.json')} ` +
      `(${result.files.length} files, ${result.totalBytes} bytes)`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`Import failed: ${(err as Error).message}`);
      process.exitCode = 1;
    },
  );
}
