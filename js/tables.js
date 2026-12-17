// Read an uploaded table into per-item scores: CSV, TSV, plain text, Markdown tables and Excel
// (.xlsx, read here without any library). Two layouts are accepted:
//   wide: one row per item, one column per model (or the transpose);
//   long: one row per (model, item) with columns such as model, item, score.
// No DOM here, so the tests in tools/ can run it in Node.

const TRUE = /^(true|yes|correct|pass|passed)$/i, FALSE = /^(false|no|incorrect|fail|failed)$/i;
export const num = s => {
  s = String(s ?? '').trim();
  if (TRUE.test(s)) return 1;
  if (FALSE.test(s)) return 0;
  const v = s === '' ? NaN : Number(s);
  return Number.isFinite(v) ? v : NaN;
};

export function splitLine(line, d) {
  if (d === ' ') return line.trim().split(/\s+/);
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === d) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

// A Markdown table: rows of |-separated cells, with a |---| separator line after the header.
function markdownCells(lines) {
  const rows = lines.filter(l => l.trim().startsWith('|'));
  return rows.filter(l => !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l))
    .map(l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(s => s.trim().replace(/^\*\*(.*)\*\*$/, '$1').replace(/^`(.*)`$/, '$1')));
}

export function cellsFromText(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim() !== '');
  if (lines.filter(l => l.trim().startsWith('|')).length >= 2) return { cells: markdownCells(lines), format: 'Markdown table' };
  const first = lines.find(l => !l.trim().startsWith('#')) ?? '';
  const d = first.includes('\t') ? '\t' : first.includes(',') ? ',' : first.includes(';') ? ';' : ' ';
  const name = { '\t': 'tab-separated', ',': 'comma-separated', ';': 'semicolon-separated', ' ': 'space-separated' }[d];
  return { cells: lines.filter(l => !l.trim().startsWith('#')).map(l => splitLine(l, d)), format: name + ' text' };
}

// ------------------------------------------------------------------ Excel (.xlsx = zip of XML)
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
function zipEntries(b) {
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('NOTZIP');
  const n = u16(b, e + 10), out = new Map();
  let p = u32(b, e + 16);
  for (let k = 0; k < n; k++) {
    if (u32(b, p) !== 0x02014b50) throw new Error('The workbook is damaged.');
    const method = u16(b, p + 10), size = u32(b, p + 20), nl = u16(b, p + 28), xl = u16(b, p + 30), cl = u16(b, p + 32), off = u32(b, p + 42);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl));
    const start = off + 30 + u16(b, off + 26) + u16(b, off + 28);
    out.set(name, { method, data: b.subarray(start, start + size) });
    p += 46 + nl + xl + cl;
  }
  return out;
}
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unxml = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, c) => (c[0] === '#' ? String.fromCodePoint(c[1] === 'x' || c[1] === 'X' ? parseInt(c.slice(2), 16) : Number(c.slice(1))) : ENT[c] ?? m));
const attr = (s, a) => (s.match(new RegExp(`\\b${a}="([^"]*)"`)) || [])[1];
const colIndex = ref => { let c = 0; for (const ch of ref.replace(/\d+$/, '')) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };

// Returns [{name, cells}] for every worksheet. inflateRaw(Uint8Array) -> Promise<Uint8Array>.
function zipReader(bytes, inflateRaw) {
  const z = zipEntries(bytes);
  return {
    names: [...z.keys()],
    read: async name => {
      const f = z.get(name);
      if (!f) return null;
      const raw = f.method === 0 ? f.data : f.method === 8 ? await inflateRaw(f.data) : null;
      if (!raw) throw new Error('The file uses a compression this page cannot read.');
      return new TextDecoder().decode(raw);
    },
  };
}
export async function xlsxSheets(bytes, inflateRaw) {
  let zr;
  try { zr = zipReader(bytes, inflateRaw); }
  catch { throw new Error('This is not an Excel workbook (.xlsx). Old .xls files need to be saved as .xlsx or CSV first.'); }
  const read = zr.read;
  const wb = await read('xl/workbook.xml');
  if (!wb) throw new Error('This is not an Excel workbook (.xlsx).');
  const rels = (await read('xl/_rels/workbook.xml.rels')) || '';
  const target = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) target[attr(m[0], 'Id')] = attr(m[0], 'Target');
  const shared = [];
  const ss = await read('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    let t = target[attr(m[0], 'r:id')] || '';
    t = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
    const xml = await read(t);
    if (xml) sheets.push({ name: unxml(attr(m[0], 'name') || 'Sheet'), cells: sheetCells(xml, shared) });
  }
  if (!sheets.length) throw new Error('The workbook has no worksheets.');
  return sheets;
}
function sheetCells(xml, shared) {
  const rows = [];
  let r = -1;
  for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const ra = attr(row[1] || row[3] || '', 'r');
    r = ra ? Number(ra) - 1 : r + 1;
    const out = [];
    let c = -1;
    for (const cell of (row[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cell[1], 'r'), t = attr(cell[1], 't'), body = cell[2] || '';
      c = ref ? colIndex(ref) : c + 1;
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let s = '';
      if (t === 's') s = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') s = unxml([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
      else if (t === 'b') s = v === '1' ? 'TRUE' : 'FALSE';
      else if (v !== undefined) s = unxml(v);
      out[c] = s;
    }
    rows[r] = Array.from(out, s => s ?? '');
  }
  const dense = Array.from(rows, x => x ?? []).filter(x => x.some(s => s !== ''));
  const w = Math.max(0, ...dense.map(x => x.length));
  return dense.map(x => Array.from({ length: w }, (_, i) => x[i] ?? ''));
}

// ------------------------------------------------------------------ cells -> scores
const MODEL = /^(model|models|model[ _]?name|system|llm|name|agent|method)$/i;
const ITEM = /^(item|items|item[ _]?id|question|question[ _]?id|id|example|example[ _]?id|doc[ _]?id|sample|sample[ _]?id|prompt[ _]?id|instance|problem|problem[ _]?id|task[ _]?id|idx|index)$/i;
const SCORE = /^(score|scores|correct|is[ _]?correct|acc|accuracy|value|result|pass|passed|exact[ _]?match|em|reward|grade|label)$/i;
const GROUP = /^(task|benchmark|subject|dataset|split|category)$/i;

export function toScores(cells, { transpose = false } = {}) {
  cells = cells.filter(r => r.some(c => String(c).trim() !== '')).map(r => r.map(c => String(c).trim()));
  if (cells.length < 2) throw new Error('The table needs a header or at least two rows.');
  const head = cells[0], notes = [];
  const mc = head.findIndex(h => MODEL.test(h)), ic = head.findIndex(h => ITEM.test(h)), sc = head.findIndex(h => SCORE.test(h));
  if (!transpose && head.length >= 3 && mc >= 0 && ic >= 0 && sc >= 0) return longFormat(cells, mc, ic, sc, head.findIndex(h => GROUP.test(h)));
  let rows = cells;
  if (!transpose && MODEL.test(head[0]) && cells.slice(1).every(r => Number.isNaN(num(r[0])))) { transpose = true; notes.push('read models as rows'); }
  if (transpose) {
    const w = Math.max(...rows.map(r => r.length));
    rows = Array.from({ length: w }, (_, c) => rows.map(r => r[c] ?? ''));
  }
  let names = null, body = rows;
  if (rows[0].some(c => Number.isNaN(num(c)))) { names = rows[0]; body = rows.slice(1); }
  const idCol = body.some(r => Number.isNaN(num(r[0]))) || (names && (names[0] === '' || MODEL.test(names[0]) || ITEM.test(names[0]) || names[0] === '#'));
  if (idCol) { body = body.map(r => r.slice(1)); if (names) names = names.slice(1); }
  const M = body[0]?.length ?? 0, N = body.length;
  if (M < 2) throw new Error('Found only one column of scores. Use one column per model, or columns named model, item and score.');
  if (N < 10 && transpose) throw new Error(`Each model has only ${N} score${N === 1 ? '' : 's'}. This looks like a table of benchmark averages; the method needs every model's score on each item.`);
  if (!names) names = Array.from({ length: M }, (_, j) => `Model ${j + 1}`);
  if (names.length !== M) throw new Error(`The header has ${names.length} model names but the rows have ${M} scores.`);
  const x = new Float64Array(N * M);
  body.forEach((r, i) => {
    if (r.length !== M) throw new Error(`Row ${i + 1} of the data has ${r.length} values, expected ${M}.`);
    r.forEach((c, j) => {
      const v = num(c);
      if (!(v >= 0 && v <= 1)) throw new Error(`Item ${i + 1}, model "${names[j]}": "${c}" is not a score between 0 and 1.`);
      x[i * M + j] = v;
    });
  });
  return { x, N, M, names: names.map((s, j) => s || `Model ${j + 1}`), notes };
}

function longFormat(cells, mc, ic, sc, gc) {
  const models = new Map(), items = new Map(), val = new Map();
  cells.slice(1).forEach((r, i) => {
    const m = r[mc], it = (gc >= 0 ? r[gc] + ' / ' : '') + r[ic], v = num(r[sc]);
    if (!m || r[ic] === undefined || r[ic] === '') throw new Error(`Row ${i + 2} has no model or item.`);
    if (!(v >= 0 && v <= 1)) throw new Error(`Row ${i + 2}: score "${r[sc]}" is not between 0 and 1.`);
    if (!models.has(m)) models.set(m, models.size);
    if (!items.has(it)) items.set(it, items.size);
    const key = items.get(it) * 1e6 + models.get(m);
    if (val.has(key)) throw new Error(`Model "${m}" has two scores for item "${it}".`);
    val.set(key, v);
  });
  const M = models.size;
  if (M < 2) throw new Error('Found only one model.');
  const keep = [...items.values()].filter(i => { for (let j = 0; j < M; j++) if (!val.has(i * 1e6 + j)) return false; return true; });
  if (!keep.length) throw new Error('No item has a score for every model.');
  const x = new Float64Array(keep.length * M);
  keep.forEach((i, r) => { for (let j = 0; j < M; j++) x[r * M + j] = val.get(i * 1e6 + j); });
  const notes = ['long format: one row per model and item'];
  if (keep.length < items.size) notes.push(`kept the ${keep.length} items scored for every model, dropped ${items.size - keep.length}`);
  return { x, N: keep.length, M, names: [...models.keys()], notes };
}

// ------------------------------------------------------------------ evaluation logs
// Per-sample logs of lm-evaluation-harness (samples_<task>_<time>.jsonl, from --log_samples),
// HELM (per_instance_stats.json with run_spec.json, in run folders) and Inspect (.eval or .json).
// Files are {path, file} with a Blob-like file; folders give the model names where needed.

const scoreValue = v => {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string') { const u = v.trim().toUpperCase(); return u === 'C' ? 1 : u === 'I' || u === 'N' ? 0 : u === 'P' ? 0.5 : num(v); }
  if (Array.isArray(v) && v.length) { const a = v.map(scoreValue); return a.every(Number.isFinite) ? a.reduce((x, y) => x + y, 0) / a.length : NaN; }
  return NaN;
};
const dirOf = p => p.split('/').slice(0, -1).join('/');
const baseOf = p => p.split('/').pop();
const unsanitize = s => s.replace(/__/g, '/');
const NOT_SCORE = /^num_|batch_size|tokens|_time|runtime|truncat|finish|logprob|bytes|length|inference|cost|perplexity|bits_per|calibration|ece_|platt|selective|max_prob|_count$/i;
const PRIORITY = ['acc', 'exact_match', 'acc_norm', 'prompt_level_strict_acc', 'chain_of_thought_correctness', 'quasi_exact_match',
  'match', 'accuracy', 'choice', 'includes', 'model_graded_qa', 'ifeval_strict_accuracy', 'omni_math_accuracy', 'wildbench_score_rescaled'];

async function* lines(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { yield buf.slice(0, i); buf = buf.slice(i + 1); }
  }
  if (buf.trim()) yield buf;
}

export function isLogFile(path) {
  const b = baseOf(path).toLowerCase();
  return b.endsWith('.jsonl') || b.endsWith('.eval') || b.endsWith('.json');
}

export async function readLogs(files, inflateRaw) {
  const recs = [], kinds = new Set(), notes = [];
  const add = (model, task, item, metric, v) => { if (Number.isFinite(v)) recs.push({ model, task, item: task + ' #' + item, metric, v }); };
  const byDir = new Map();
  for (const f of files) { const d = dirOf(f.path); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(f); }
  // lm-evaluation-harness: the latest samples file per (model, task)
  const lmLatest = new Map();
  for (const [dir, fs] of byDir) {
    let model = null;
    for (const f of fs) {
      if (!/^results_.*\.json$/i.test(baseOf(f.path))) continue;
      try {
        const j = JSON.parse(await f.file.text());
        model = j.model_name || (String(j.config?.model_args || '').match(/pretrained=([^,]+)/) || [])[1] || (j.model_name_sanitized && unsanitize(j.model_name_sanitized)) || model;
      } catch { /* not an lm-eval results file */ }
    }
    if (!model && dir) model = unsanitize(baseOf(dir));
    for (const f of fs) {
      const b = baseOf(f.path);
      if (!/\.jsonl$/i.test(b)) continue;
      const m = b.match(/^samples_(.+?)_(\d{4}-\d{2}-\d{2}T[\d\-.:]+)\.jsonl$/i);
      const task = m ? m[1] : b.replace(/^samples_/i, '').replace(/\.jsonl$/i, '');
      const who = model || b.replace(/\.jsonl$/i, '');
      const key = who + '\u0000' + task, stamp = m ? m[2] : '';
      if (!lmLatest.has(key) || lmLatest.get(key).stamp < stamp) lmLatest.set(key, { f, model: who, task, stamp });
    }
  }
  for (const { f, model, task } of lmLatest.values()) {
    let n = 0;
    for await (const line of lines(f.file)) {
      if (!line.trim()) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.doc_id === undefined) continue;
      n++;
      const filt = o.filter && o.filter !== 'none' ? ` (${o.filter})` : '';
      for (const k of o.metrics || []) add(model, task, o.doc_id, k + filt, scoreValue(o[k]));
    }
    if (n) kinds.add('lm-evaluation-harness');
  }
  // HELM run folders
  for (const [dir, fs] of byDir) {
    const stats = fs.find(f => baseOf(f.path) === 'per_instance_stats.json');
    if (!stats) continue;
    const specF = fs.find(f => baseOf(f.path) === 'run_spec.json');
    let spec = null; if (specF) try { spec = JSON.parse(await specF.file.text()); } catch { /* ignore */ }
    const run = baseOf(dir) || spec?.name || 'run';
    const model = spec?.adapter_spec?.model || ((run.match(/model=([^,]+)/) || [])[1] || '').replace('_', '/') || run;
    const task = (spec?.name || run).split(':')[0];
    for (const e of JSON.parse(await stats.file.text())) {
      if ((e.train_trial_index || 0) !== 0) continue;
      for (const st of e.stats || []) {
        const n = st.name || {};
        if (n.perturbation || (n.split && n.split !== 'test') || NOT_SCORE.test(n.name)) continue;
        add(model, task, e.instance_id, n.name, st.mean);
      }
    }
    kinds.add('HELM');
  }
  // Inspect logs
  for (const f of files) {
    const b = baseOf(f.path).toLowerCase();
    let head = null, samples = [];
    if (b.endsWith('.eval')) {
      let zr; try { zr = zipReader(new Uint8Array(await f.file.arrayBuffer()), inflateRaw); } catch { continue; }
      head = JSON.parse((await zr.read('header.json')) || 'null');
      for (const n of zr.names) if (/^samples\/.+\.json$/.test(n)) samples.push(JSON.parse(await zr.read(n)));
    } else if (b.endsWith('.json') && !/^results_/.test(b) && b !== 'per_instance_stats.json' && b !== 'run_spec.json') {
      let j; try { j = JSON.parse(await f.file.text()); } catch { continue; }
      if (!j || !j.eval || !Array.isArray(j.samples)) continue;
      head = j; samples = j.samples;
    } else continue;
    if (!head?.eval) continue;
    const model = head.eval.model, task = head.eval.task;
    for (const sm of samples) {
      const sc = sm.scores || (sm.score ? { score: sm.score } : {});
      for (const [k, s] of Object.entries(sc)) add(model, task, sm.id, k, scoreValue(s?.value));
    }
    kinds.add('Inspect');
  }
  if (!recs.length) throw new Error('No per-item scores found. Expected lm-evaluation-harness samples_*.jsonl files (run with --log_samples), HELM run folders, or Inspect logs.');
  // metrics whose values all lie in [0, 1], most widely available first
  const stat = new Map();
  for (const r of recs) {
    if (!stat.has(r.metric)) stat.set(r.metric, { n: 0, models: new Set(), ok: true });
    const s = stat.get(r.metric); s.n++; s.models.add(r.model); if (r.v < 0 || r.v > 1) s.ok = false;
  }
  const rank = m => { const i = PRIORITY.indexOf(m.replace(/ \(.*\)$/, '')); return i < 0 ? PRIORITY.length : i; };
  const metrics = [...stat].filter(([, s]) => s.ok && s.models.size >= 2)
    .sort((a, b) => b[1].models.size - a[1].models.size || rank(a[0]) - rank(b[0]) || b[1].n - a[1].n).map(([m]) => m);
  if (!metrics.length) throw new Error('Found scores for only one model, or no score between 0 and 1. Drop the logs of at least two models.');
  const tasks = [...new Set(recs.map(r => r.task))].sort();
  return { recs, metrics, tasks, kinds: [...kinds], notes };
}

// One leaderboard from the logs: a metric, and one task or all tasks pooled.
export function logsToScores(logs, { metric, task = '' } = {}) {
  metric = metric || logs.metrics[0];
  const models = new Map(), items = new Map(), sum = new Map(), cnt = new Map();
  for (const r of logs.recs) {
    if (r.metric !== metric || (task && r.task !== task)) continue;
    if (!models.has(r.model)) models.set(r.model, models.size);
    if (!items.has(r.item)) items.set(r.item, items.size);
    const key = items.get(r.item) * 1e5 + models.get(r.model);
    sum.set(key, (sum.get(key) || 0) + r.v); cnt.set(key, (cnt.get(key) || 0) + 1);
  }
  const M = models.size;
  if (M < 2) throw new Error(`Only one model has "${metric}"${task ? ` on ${task}` : ''}. Choose another metric or task.`);
  const keep = [...items.values()].filter(i => { for (let j = 0; j < M; j++) if (!cnt.has(i * 1e5 + j)) return false; return true; });
  if (!keep.length) throw new Error('No item has a score for every model.');
  const x = new Float64Array(keep.length * M);
  let repeats = false;
  keep.forEach((i, r) => { for (let j = 0; j < M; j++) { const k = i * 1e5 + j; x[r * M + j] = sum.get(k) / cnt.get(k); if (cnt.get(k) > 1) repeats = true; } });
  const notes = [`${logs.kinds.join(' and ')} logs`, `metric ${metric}`];
  if (keep.length < items.size) notes.push(`kept the ${keep.length} items scored for every model, dropped ${items.size - keep.length}`);
  if (repeats) notes.push('repeated scores of an item (epochs) averaged');
  return { x, N: keep.length, M, names: [...models.keys()], notes };
}
