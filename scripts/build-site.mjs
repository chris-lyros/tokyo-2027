#!/usr/bin/env node
// Assembles the GitHub Pages site: site/* plus config/trip.json and the data branch's files.
//
//   node scripts/build-site.mjs --data <data-branch-dir> --out <dir>
//
// A missing data directory or file is fine: the page then says no check has run yet.

import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { data: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--data') args.data = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!args.out) throw new Error('--out <dir> is required');
  return args;
}

const DEFAULTS = {
  'history.json': '{"version":1,"checks":[]}\n',
  'quota.json': '{}\n',
  'insights.json': '{"version":1,"pairs":{}}\n',
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = path.resolve(args.out);
  await cp(path.join(ROOT, 'site'), out, { recursive: true });
  await mkdir(path.join(out, 'data'), { recursive: true });
  await writeFile(path.join(out, 'data', 'trip.json'), await readFile(path.join(ROOT, 'config', 'trip.json')));
  for (const [name, fallback] of Object.entries(DEFAULTS)) {
    let text = fallback;
    if (args.data) {
      try {
        text = await readFile(path.join(args.data, name), 'utf8');
        JSON.parse(text); // refuse to publish a broken data file
      } catch (e) {
        if (e.code !== 'ENOENT') throw new Error(`${name}: ${e.message}`);
        text = fallback;
      }
    }
    await writeFile(path.join(out, 'data', name), text);
  }
  console.log(`Site built in ${out}`);
}

main().catch((e) => {
  console.error(`build-site failed: ${e.message}`);
  process.exit(1);
});
