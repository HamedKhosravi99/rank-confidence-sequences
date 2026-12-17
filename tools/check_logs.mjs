// Read lm-evaluation-harness, HELM and Inspect logs (a folder given on the command line).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { readLogs, logsToScores } from '../js/tables.js';
const root = process.argv[2];
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const inflate = async u => new Uint8Array(inflateRawSync(u));
for (const sub of ['lm', 'helm', 'inspect']) {
  const files = walk(join(root, sub)).map(p => ({ path: relative(join(root, sub), p), file: new Blob([readFileSync(p)]) }));
  const logs = await readLogs(files, inflate);
  const d = logsToScores(logs, {});
  const means = d.names.map((n, j) => { let s = 0; for (let i = 0; i < d.N; i++) s += d.x[i * d.M + j]; return `${n} ${(100 * s / d.N).toFixed(1)}%`; });
  console.log(`${sub}: kinds=${logs.kinds} metrics=[${logs.metrics.slice(0, 4).join(', ')}] tasks=[${logs.tasks.join(', ')}]\n   N=${d.N} M=${d.M} ${means.join(' | ')}\n   notes: ${d.notes.join('; ')}`);
}
