import * as R from './rcs.js';
import { peekRun, duelRun } from './sim.js';
import { cellsFromText, toScores, xlsxSheets, readLogs, logsToScores, isLogFile } from './tables.js';
import { Runner, columnMeans } from './runner.js';

{
const $ = s => document.querySelector(s);
const fmt = n => Math.round(n).toLocaleString('en-US');
const pct = (v, d = 0) => (100 * v).toFixed(d) + '%';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = s => { const i = s.indexOf('__'); return i >= 0 ? s.slice(i + 2) : s; };
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const NS = 'http://www.w3.org/2000/svg';
const sleep = () => new Promise(r => setTimeout(r, 0));
const speedOf = id => Number(document.getElementById(id)?.value) || 1;

async function fetchBytes(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  if (!res.body || !onProgress) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length; onProgress(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const fetchJSON = async url => JSON.parse(new TextDecoder().decode(await fetchBytes(url)));

function unpack(text, N, M, d = {}) {
  const bin = atob(new TextDecoder().decode(text).trim()), buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  if (d.encoding === 'u16') {  // little-endian uint16, score x d.scale
    const x = new Float64Array(N * M);
    for (let k = 0; k < N * M; k++) x[k] = (buf[2 * k] | (buf[2 * k + 1] << 8)) / d.scale;
    return x;
  }
  const B = (M + 7) >> 3, x = new Float64Array(N * M);
  for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) x[i * M + j] = (buf[i * B + (j >> 3)] >> (j & 7)) & 1;
  return x;
}
const naiveRank = mean => Array.from(mean, v => (isNaN(v) ? NaN : 1 + Array.from(mean).filter(u => u > v).length));
const wrongCount = (D, theta, M) => { let n = 0; if (!D) return 0; for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (D[j * M + l] && !(theta[j] > theta[l])) n++; return n; };

let MAN = [], RES = null;
const ready = Promise.all([fetchJSON('data/manifest.json'), fetchJSON('data/results.json')])
  .then(([m, r]) => { MAN = m; RES = r; });

// ---------------------------------------------------------------- hero: the race
const race = { frames: [], i: 0, timer: null, playing: !reduce, seen: true };
async function heroInit() {
  await ready;
  const d = MAN.find(m => m.id === 'mmlu_hero');
  const buf = await fetchBytes('data/' + d.file);
  const N = d.items, M = d.models.length, x = unpack(buf, N, M), theta = columnMeans(x, N, M);
  const order = Array.from({ length: M }, (_, j) => j).sort((a, b) => theta[b] - theta[a]);
  const trueRank = Array.from(theta, v => 1 + Array.from(theta).filter(u => u > v).length);
  Object.assign(race, { x, N, M, theta, order, trueRank, names: d.models });
  $('#raceTicks').innerHTML = [1, 5, 10, 15, 20].map(r => `<span style="left:${(r - 0.5) / M * 100}%">${r}</span>`).join('');
  $('#raceRows').innerHTML = order.map(j => `<div class="hrow" id="hr${j}"><span class="hname"></span><span class="hacc"></span>` +
    `<div class="track" style="--m:${M}"><i class="bd"></i><i class="rg" style="left:${(trueRank[j] - 0.5) / M * 100}%"></i><i class="dt"></i></div></div>`).join('');
  order.forEach(j => { const n = $(`#hr${j} .hname`); n.textContent = short(d.models[j]); n.title = d.models[j]; });
  heroRun(1 + Math.floor(Math.random() * 1e6));
  new IntersectionObserver(es => { race.seen = es[0].isIntersecting; heroTick(); }).observe($('.race'));
}
function heroRun(seed) {
  const { x, N, M } = race;
  const run = new Runner(x, N, M, { alpha: 0.05, finite: false, method: 'pooling', bet: 'mixture', shuffle: true, seed, every: 0.005 });
  while (!run.step(1e9));
  race.frames = run.looks;
  $('#raceScrub').max = race.frames.length - 1;
  heroShow(Math.round((race.frames.length - 1) * (reduce ? 0.5 : 0.1)));  // open with structure already visible
  heroTick();
}
function heroShow(i) {
  race.i = i;
  const f = race.frames[i], { M, theta } = race, nr = naiveRank(f.mean);
  for (let j = 0; j < M; j++) {
    const row = document.getElementById('hr' + j);
    const bd = row.querySelector('.bd'), dt = row.querySelector('.dt');
    bd.style.left = (f.L[j] - 1) / M * 100 + '%';
    bd.style.width = (f.U[j] - f.L[j] + 1) / M * 100 + '%';
    row.classList.toggle('exact', f.L[j] === f.U[j]);
    dt.style.display = isNaN(nr[j]) ? 'none' : '';
    if (!isNaN(nr[j])) dt.style.left = (nr[j] - 0.5) / M * 100 + '%';
    row.querySelector('.hacc').textContent = isNaN(f.mean[j]) ? '–' : (100 * f.mean[j]).toFixed(1);
  }
  $('#raceScrub').value = i;
  $('#cItems').textContent = pct(f.t / race.N);
  $('#cItemsL').textContent = `of items evaluated (${fmt(f.t)})`;
  $('#cPairs').textContent = f.nCert;
  $('#cTiers').textContent = f.tier ? Math.max(...f.tier) : '–';
  $('#cWrong').textContent = wrongCount(f.D, theta, M);
}
function heroTick() {
  clearTimeout(race.timer);
  const btn = $('#racePlay');
  btn.textContent = race.playing ? 'Pause' : 'Play';
  btn.setAttribute('aria-label', race.playing ? 'Pause' : 'Play');
  if (!race.playing || !race.seen || !race.frames.length) return;
  const last = race.frames.length - 1;
  race.timer = setTimeout(() => {
    heroShow(race.i >= last ? 0 : race.i + 1);
    heroTick();
  }, race.i >= last ? 2600 : 110 / speedOf('raceSpeed'));
}
$('#racePlay').addEventListener('click', () => { race.playing = !race.playing; heroTick(); });
$('#raceSpeed').addEventListener('change', heroTick);
// for tools/record_video.py: step the live leaderboard frame by frame
window.rcsHero = { count: () => race.frames.length, seed: k => heroRun(k), show: i => { race.playing = false; heroTick(); heroShow(i); } };
$('#raceScrub').addEventListener('input', e => { race.playing = false; heroShow(Number(e.target.value)); heroTick(); });
$('#raceNew').addEventListener('click', () => { if (!race.x) return; race.playing = !reduce; heroRun(1 + Math.floor(Math.random() * 1e6)); });

// ---------------------------------------------------------------- line charts
function svgEl(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function spread(labels, minGap, lo, hi) { // push end labels apart vertically
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < minGap) labels[i].y = labels[i - 1].y + minGap;
  const over = labels.length ? labels[labels.length - 1].y - hi : 0;
  if (over > 0) labels.forEach(l => { l.y -= over; });
  labels.forEach(l => { l.y = Math.max(lo, l.y); });
  return labels;
}
// series: [{name, color, dash, pts: [[x, y]], label}], x/y scale functions built here
function lineChart(svg, { series, xDomain, yMax, xLog, xTicks, yTicks, xFmt, yFmt, hline, vline, rightPad = 120 }) {
  const W = svg.clientWidth || 600, H = Number(svg.getAttribute('height')), m = { l: 44, r: rightPad, t: 12, b: 34 };
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();
  const ink = css('--ink'), mute = css('--mute'), line = css('--line');
  const xs = v => m.l + (W - m.l - m.r) * (xLog ? (Math.log(v) - Math.log(xDomain[0])) / (Math.log(xDomain[1]) - Math.log(xDomain[0])) : (v - xDomain[0]) / (xDomain[1] - xDomain[0]));
  const ys = v => H - m.b - (H - m.t - m.b) * v / yMax;
  for (const v of yTicks) {
    svgEl('line', { x1: m.l, x2: W - m.r, y1: ys(v), y2: ys(v), stroke: line }, svg);
    svgEl('text', { x: m.l - 8, y: ys(v) + 4, 'text-anchor': 'end', 'font-size': 12, fill: mute }, svg).textContent = yFmt(v);
  }
  for (const v of xTicks) svgEl('text', { x: xs(v), y: H - m.b + 18, 'text-anchor': 'middle', 'font-size': 12, fill: mute }, svg).textContent = xFmt(v);
  if (hline) {
    svgEl('line', { x1: m.l, x2: W - m.r, y1: ys(hline.y), y2: ys(hline.y), stroke: ink, 'stroke-width': 1.2, 'stroke-dasharray': '2 3' }, svg);
  }
  if (vline !== undefined) svgEl('line', { x1: xs(vline), x2: xs(vline), y1: m.t, y2: H - m.b, stroke: ink, 'stroke-width': 1.5, opacity: 0.5 }, svg);
  const labels = hline ? [{ x: W - m.r, y: ys(hline.y) + 4, text: hline.label, color: ink, weight: 500 }] : [];
  for (const s of series) {
    if (!s.pts.length) continue;
    svgEl('path', { d: s.pts.map((p, i) => (i ? 'L' : 'M') + xs(p[0]).toFixed(1) + ' ' + ys(p[1]).toFixed(1)).join(''), fill: 'none',
      stroke: s.color, 'stroke-width': s.width || 2.5, 'stroke-dasharray': s.dash || '', 'stroke-linejoin': 'round' }, svg);
    if (s.dots) for (const p of s.pts) svgEl('circle', { cx: xs(p[0]), cy: ys(p[1]), r: 3.2, fill: s.color }, svg);
    const p = s.pts[s.pts.length - 1];
    labels.push({ x: xs(p[0]), y: ys(p[1]) + 4, text: s.label, color: s.color });
  }
  for (const l of spread(labels, 16, m.t + 8, H - m.b)) svgEl('text', { x: l.x + 8, y: l.y, 'font-size': 13, 'font-weight': l.weight || 700, fill: l.color }, svg).textContent = l.text;
}

// ---------------------------------------------------------------- peeking
let peekScenario = 'all_tied';
function drawPeek() {
  if (!RES) return;
  const P = RES.peeking, sc = P.scenarios[peekScenario], looks = P.looks;
  const names = { holm_ztest: 'z-test', holm_mcnemar: 'McNemar', ours_exact: 'ours' };
  const color = { holm_ztest: css('--base2'), holm_mcnemar: css('--base'), ours_exact: css('--res') };
  const series = Object.keys(names).map(k => ({ pts: sc.methods[k].map((r, i) => [looks[i], r.p]), color: color[k], dots: true,
    dash: k === 'ours_exact' ? '' : k === 'holm_ztest' ? '6 4' : '2 4', width: k === 'ours_exact' ? 3 : 2,
    label: `${names[k]} ${(100 * sc.methods[k][looks.length - 1].p).toFixed(1)}%` }));
  const top = Math.max(0.1, ...series.flatMap(s => s.pts.map(p => p[1]))) * 1.08;
  const step = top > 0.3 ? 0.1 : 0.05;
  lineChart($('#peekChart'), { series, xDomain: [1, 200], xLog: true, yMax: top, xTicks: looks, xFmt: v => v,
    yTicks: Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step), yFmt: v => Math.round(100 * v) + '%',
    hline: { y: 0.05, label: 'α = 5%' }, rightPad: 112 });
}
$('#peekSeg').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  peekScenario = b.dataset.s;
  for (const o of $('#peekSeg').children) o.setAttribute('aria-pressed', String(o === b));
  drawPeek();
});
const peekRO = new ResizeObserver(() => drawPeek());
peekRO.observe($('#peekChart'));

let peekExact = null, peekBusy = false;
const RUNS = 200;
function wafReset() {
  for (const id of ['#wafZ', '#wafM', '#wafO']) {
    $(id + ' .g').innerHTML = '<i></i>'.repeat(RUNS);
    $(id + ' h4 span').textContent = '–';
  }
}
async function peekGo() {
  if (peekBusy) return;
  peekBusy = true;
  const btn = $('#peekRun'), looks = Number($('#peekLooks').value);
  btn.disabled = true;
  if (!peekExact) peekExact = new R.Exact(6, 0.05);
  wafReset();
  const cells = ['#wafZ', '#wafM', '#wafO'].map(id => $(id + ' .g').children);
  const keys = ['z', 'mcnemar', 'ours'], bad = [0, 0, 0], base = Math.floor(Math.random() * 1e9);
  for (let s = 0; s < RUNS;) {
    const end = performance.now() + 30;
    while (s < RUNS && performance.now() < end) {
      const o = peekRun(base + s, { looks, exact: peekExact });
      keys.forEach((k, i) => { cells[i][s].className = o[k] ? 'bad' : 'ok'; if (o[k]) bad[i]++; });
      s++;
    }
    ['#wafZ', '#wafM', '#wafO'].forEach((id, i) => { $(id + ' h4 span').textContent = `${bad[i]} of ${s} runs wrong (${(100 * bad[i] / s).toFixed(1)}%)`; });
    btn.textContent = `Running… ${s} of ${RUNS}`;
    await sleep();
  }
  btn.textContent = `Run ${RUNS} more simulations`;
  btn.disabled = false;
  peekBusy = false;
}
$('#peekRun').addEventListener('click', peekGo);
wafReset();
const peekIO = new IntersectionObserver(es => { if (es[0].isIntersecting && !peekBusy && !reduce) { peekIO.disconnect(); peekGo(); } }, { threshold: 0.4 });
peekIO.observe($('#wafZ'));

// ---------------------------------------------------------------- explainer: three models
const X = { names: ['A', 'B', 'C'], acc: [0.74, 0.60, 0.54], timer: null };
const orderLabel = v => {
  const lev = [...new Set(v)].sort((a, b) => b - a);
  return lev.map(l => X.names.filter((_, j) => v[j] === l).join(' = ')).join(' > ');
};
function xReset(pre = 0, seed = 7 + Math.floor(Math.random() * 1e6)) {
  X.w = new R.Wealth(3, { N: null, bet: 'mixture' });
  X.ex = new R.Exact(3, 0.05);
  X.r = R.rng(seed);
  X.t = 0;
  for (let i = 0; i < pre; i++) xStep(false);
  xDraw();
}
function xStep(draw = true) {
  const x = X.acc.map(a => (X.r() < a ? 1 : 0));
  X.w.update(x); X.t++;
  X.D = X.ex.update(X.w.logWealth());
  if (draw) xDraw();
}
function xDraw() {
  const lw = X.w.logWealth(), M = 3, D = X.ex.dominance();
  $('#xT').textContent = fmt(X.t);
  const cap = Math.log(120), hit = Math.log(20);
  let bets = '';
  for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) {
    if (j === l) continue;
    const v = lw[j * M + l], W = Math.exp(v);
    bets += `<div class="meter${v >= hit ? ' hit' : ''}"><span>${X.names[j]} beats ${X.names[l]}</span><span class="bar"><i style="width:${Math.max(0, Math.min(1, v / cap)) * 100}%"></i><s style="left:${hit / cap * 100}%"></s></span><span>×${W >= 1000 ? (W / 1000).toFixed(1) + 'k' : W.toFixed(W < 10 ? 2 : 1)}</span></div>`;
  }
  $('#xBets').innerHTML = bets + '<p class="note" style="margin:6px 0 0">The tick marks a wealth of 20. Bars turn blue past it.</p>';
  const means = X.ex.orderMeans(lw), trueV = X.acc.map(a => X.acc.filter(b => b < a).length);
  const idx = X.ex.levels.map((v, i) => i).sort((a, b) => new Set(X.ex.levels[b]).size - new Set(X.ex.levels[a]).size);
  $('#xOrders').innerHTML = idx.map(i => {
    const v = X.ex.levels[i], dead = !X.ex.alive[i], isTrue = v.every((lv, j) => Math.sign(lv - v[(j + 1) % 3]) === Math.sign(trueV[j] - trueV[(j + 1) % 3]));
    const f = Math.max(0, Math.min(1, Math.log(Math.max(means[i], 1)) / Math.log(20)));
    return `<div class="ord${dead ? ' dead' : ''}${isTrue ? ' true' : ''}"><b>${orderLabel(v)}</b>${isTrue ? ' <span class="note">true</span>' : ''}<i style="width:${f * 100}%"></i></div>`;
  }).join('');
  const surv = X.ex.surviving, sets = X.ex.rankSets(), tier = R.tiers(D, 3);
  const said = [];
  for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (D[j * M + l]) said.push(`${X.names[j]} ranks above ${X.names[l]}`);
  const or = a => (a.length === 1 ? `rank ${a[0]}` : 'rank ' + a.slice(0, -1).join(', ') + ' or ' + a[a.length - 1]);
  const tiersTxt = tier ? [...new Set(tier)].sort().map(t => `tier ${t}: ${X.names.filter((_, j) => tier[j] === t).join(', ')}`).join(' · ') : '–';
  $('#xRep').innerHTML = `<p style="margin:0"><b>${surv} of 13</b> orderings remain.</p>` +
    `<p style="margin:8px 0 0;font-weight:700">Certified</p><ul>${said.length ? said.map(s => `<li>${s}</li>`).join('') : '<li>nothing yet</li>'}</ul>` +
    `<p style="margin:8px 0 0;font-weight:700">Rank sets</p><ul>${sets.map((s, j) => `<li>${X.names[j]}: ${s.length ? or(s) : '–'}</li>`).join('')}</ul>` +
    `<p style="margin:8px 0 0;font-weight:700">Tiers</p><p style="margin:2px 0 0">${tiersTxt}</p>`;
}
function xPlay(on) {
  clearInterval(X.timer); X.timer = null;
  $('#xPlay').textContent = on ? 'Pause' : 'Play';
  if (!on) return;
  X.timer = setInterval(() => {
    xStep(false); xStep();
    if (X.ex.surviving <= 1 || X.t >= 5000) xPlay(false);
  }, 45);
}
$('#xSliders').innerHTML = X.names.map((n, j) => `<div class="sl"><label for="xs${j}">Model ${n}</label><input type="range" id="xs${j}" min="0.30" max="0.90" step="0.01" value="${X.acc[j]}"><output id="xo${j}">${pct(X.acc[j])}</output></div>`).join('') +
  '<p class="note" style="margin:2px 0 0">Accuracy: the chance of answering a question correctly.</p>';
X.names.forEach((_, j) => $('#xs' + j).addEventListener('input', e => {
  X.acc[j] = Number(e.target.value); $('#xo' + j).textContent = pct(X.acc[j]); xPlay(false); xReset();
}));
$('#xPlay').addEventListener('click', () => xPlay(!X.timer));
$('#xStep').addEventListener('click', () => { xPlay(false); for (let i = 0; i < 9; i++) xStep(false); xStep(); });
$('#xReset').addEventListener('click', () => { xPlay(false); xReset(); });
xReset(260);
// for tools/make_film.py: step the three-model explainer
window.rcsExplain = { reset: (pre, seed) => { xPlay(false); xReset(pre, seed); }, step: n => { for (let i = 0; i < n - 1; i++) xStep(false); xStep(); } };

// ---------------------------------------------------------------- tool
const T = { run: null, cancel: false, data: null, timer: null, li: 0 };
function setProg(f) { $('#tProg i').style.width = pct(Math.max(0, Math.min(1, f)), 1); }
async function loadExample(id, quiet = false) {
  const d = MAN.find(m => m.id === id);
  const buf = await fetchBytes('data/' + d.file, quiet ? null : (got, total) => setProg(total ? 0.3 * got / total : 0.1));
  return { x: unpack(buf, d.items, d.models.length, d), N: d.items, M: d.models.length, names: d.models, label: d.label };
}
function settings() {
  const v = id => $(id).value;
  return { alpha: Number(v('#tAlpha')), finite: v('#tMode') === 'finite', method: v('#tMethod'), bet: v('#tBet'),
    shuffle: $('#tShuffle').checked, seed: Math.max(0, Math.floor(Number(v('#tSeed')) || 0)), every: Number(v('#tLooks')),
    k: Math.max(1, Math.floor(Number(v('#tK')) || 1)), retire: $('#tRetire').checked };
}
// Runs the replay in a background worker; the main thread does it if workers are unavailable.
function runJob(x, N, M, o) {
  const here = async () => {
    const run = new Runner(x, N, M, o);
    while (!run.done && !T.cancel) { run.step(30); setProg(0.3 + 0.7 * run.t / N); await sleep(); }
    return { looks: run.looks, stopped: T.cancel && !T.again };
  };
  let w = null;
  try { w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); } catch { return here(); }
  return new Promise(resolve => {
    let done = false;
    T.worker = w;
    w.onmessage = e => {
      if (e.data.type === 'progress') { setProg(0.3 + 0.7 * e.data.t / N); return; }
      done = true; w.terminate(); T.worker = null;
      resolve({ looks: e.data.looks, stopped: e.data.stopped && !T.again });
    };
    w.onerror = ev => { ev.preventDefault(); if (done) return; done = true; w.terminate(); T.worker = null; resolve(here()); };
    w.postMessage({ type: 'run', x, N, M, o });
  });
}
function toolStop() { T.cancel = true; if (T.worker) T.worker.postMessage({ type: 'stop' }); }
async function toolRun() {
  if (T.busy) { T.again = true; toolStop(); return; }  // a newer request replaces the running one
  $('#tErr').textContent = '';
  const s = settings();
  let data;
  try {
    const src = $('#tData').value;
    if (src === 'own') {
      if (!T.source) {
        const text = $('#tPaste').value;
        if (!text.trim()) throw new Error('Choose a file or paste a table first.');
        const t = cellsFromText(text);
        T.source = { label: 'the pasted table', sheets: [{ name: '', cells: t.cells }], format: t.format };
        $('#tSheet').hidden = $('#tSheetL').hidden = true;
      }
      data = parseSource();
    } else data = await loadExample(src);
  } catch (e) { $('#tErr').textContent = e.message; setProg(0); return; }
  const { x, N, M } = data;
  if (s.method === 'exact' && M > R.MAX_EXACT) { $('#tErr').textContent = `The exact test handles up to ${R.MAX_EXACT} models; using transitivity pooling.`; s.method = 'pooling'; }
  if (s.k >= M) { const k = Math.max(1, Math.min(3, M - 1)); $('#tErr').textContent = `With ${M} models, top ${s.k} would include every model, so k is set to ${k}.`; s.k = k; $('#tK').value = k; }
  if (!s.retire && N * M * M > 3e9) $('#tErr').textContent = 'This run is large and may take a few minutes. Stopping models early makes it much faster.';
  T.busy = true; T.cancel = false;
  $('#tRun').disabled = true; $('#tStop').hidden = false;
  const theta = columnMeans(x, N, M);
  const job = await runJob(x, N, M, { ...s, retireK: s.retire ? s.k : 0 });
  T.busy = false;
  $('#tRun').disabled = false; $('#tStop').hidden = true;
  if (T.again) { T.again = false; T.cancel = false; return toolRun(); }
  if (job.stopped) { $('#tErr').textContent = 'Stopped. The looks computed so far are shown.'; }
  setProg(1);
  const kind = s.method === 'auto' ? (M <= R.MAX_EXACT ? 'exact' : 'pooling') : s.method;
  const run = { looks: job.looks, N, M, kind, certName: { exact: 'exact closed test', pooling: 'transitivity pooling', bonferroni: 'e-Bonferroni' }[kind] };
  T.run = run; T.data = data; T.s = s;
  T.theta = theta;
  $('#tScrub').max = run.looks.length - 1;
  useInit(); pairInit();
  toolShow(run.looks.length - 1);
}
function topkCounts(f, k) { const s = R.topK(f.L, f.U, k); return { in: s.filter(v => v === 1).length, out: s.filter(v => v === -1).length, open: s.filter(v => v === 0).length }; }
function toolShow(i) {
  const run = T.run; if (!run) return;
  T.li = i;
  const f = run.looks[i], { M, N } = run, s = T.s, k = s.k, pairs = M * (M - 1) / 2, tc = topkCounts(f, k);
  $('#tScrub').value = i;
  $('#tPos').textContent = `Look ${i} of ${run.looks.length - 1} · ${fmt(f.t)} of ${fmt(N)} items (${pct(f.t / N)})`;
  const nt = f.tier ? Math.max(...f.tier) : null;
  $('#tFind').textContent = f.failed ? 'The certified comparisons contradict each other: an error has occurred, which happens with probability at most α.'
    : f.t === 0 ? 'Before any item, every model could have any rank.'
    : s.retire ? `After ${pct(f.t / N)} of the items: ${tc.in} model${tc.in === 1 ? '' : 's'} certified in the top ${k}, ${tc.out} outside, ${tc.open} open, using ${pct(f.evals / (M * N))} of a full evaluation.`
    : `After ${pct(f.t / N)} of the items, ${fmt(f.nCert)} of ${fmt(pairs)} comparisons are certified and the models form ${nt} tier${nt === 1 ? '' : 's'}. Top ${k}: ${tc.in} in, ${tc.out} out, ${tc.open} open.`;
  const chips = [
    [fmt(f.t), `items seen of ${fmt(N)}`],
    [pct(f.nCert / pairs, f.nCert / pairs < 0.1 && f.nCert ? 1 : 0), `of ${fmt(pairs)} comparisons certified`],
    [nt ?? '–', 'certified tiers'],
    [pct(f.evals / (M * N), 1), s.retire ? 'of a full evaluation used, with early stopping' : 'of a full evaluation used'],
  ];
  if (T.theta && f.D) chips.push([wrongCount(f.D, T.theta, M), s.finite ? 'wrong statements, checked against the whole-file means' : 'statements the whole file contradicts']);
  $('#tChips').innerHTML = chips.map(c => `<div><b>${esc(c[0])}</b><span>${esc(c[1])}</span></div>`).join('');
  toolPanes(); toolTable(); useUpdate(); pairDraw();
}
function toolCurve() {
  const run = T.run, { M, N } = run, pairs = M * (M - 1) / 2, k = T.s.k, f = run.looks[T.li];
  const series = [
    { pts: run.looks.map(g => [g.t / N, g.nCert / pairs]), color: css('--res'), label: 'comparisons', width: 3 },
    { pts: run.looks.map(g => { const c = topkCounts(g, k); return [g.t / N, (c.in + c.out) / M]; }), color: css('--ink'), label: `top-${k} settled` },
  ];
  if (T.s.retire) series.push({ pts: run.looks.map(g => [g.t / N, g.evals / (M * N)]), color: css('--base2'), dash: '5 4', label: 'evaluation used', width: 2 });
  lineChart($('#tCurve'), { series, xDomain: [0, 1], yMax: 1.02, xTicks: [0, 0.25, 0.5, 0.75, 1], xFmt: v => pct(v), yTicks: [0, 0.25, 0.5, 0.75, 1], yFmt: v => pct(v), vline: f.t / N, rightPad: 118 });
}
function rowOrder(f, M) {
  return Array.from({ length: M }, (_, j) => j).sort((a, b) => ((f.tier ? f.tier[a] - f.tier[b] : 0) || (f.mean[b] - f.mean[a]) || a - b));
}
function toolHeat() {
  const run = T.run, { M } = run, f = run.looks[T.li], svg = $('#tHeat');
  svg.replaceChildren();
  if (!f.lw) { svg.setAttribute('height', 40); $('#tHeatNote').textContent = 'The evidence matrix is shown for up to 40 models.'; return 0; }
  const W = svg.clientWidth || 400, size = Math.min(W, 420), c = (size - 30) / M, H = size;
  svg.setAttribute('height', H); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const ord = rowOrder(f, M), thr = Math.log(M * (M - 1) / T.s.alpha), mag = css('--res'), blue = css('--base2'), soft = css('--soft');
  const x0 = 30 + (W - size) / 2;
  ord.forEach((j, r) => {
    if (M <= 25) svgEl('text', { x: x0 - 6, y: 30 + r * c + c / 2 + 4, 'text-anchor': 'end', 'font-size': 11, fill: css('--mute') }, svg).textContent = r + 1;
    ord.forEach((l, q) => {
      const cert = f.D && f.D[j * M + l], v = j === l ? 0 : Math.max(0, Math.min(1, f.lw[j * M + l] / thr));
      const e = svgEl('rect', { 'data-j': j, 'data-l': l, x: x0 + q * c, y: 30 + r * c, width: Math.max(c - 1, 0.5), height: Math.max(c - 1, 0.5),
        fill: j === l ? 'transparent' : cert ? mag : v > 0 ? blue : soft, 'fill-opacity': cert || j === l ? 1 : v > 0 ? 0.1 + 0.6 * v : 1 }, svg);
      const t = document.createElementNS(NS, 'title');
      t.textContent = j === l ? '' : `${T.data.names[j]} vs ${T.data.names[l]}: wealth ×${Math.exp(f.lw[j * M + l]).toPrecision(3)}${cert ? ', certified' : ''}`;
      e.appendChild(t);
    });
    if (M <= 25) svgEl('text', { x: x0 + r * c + c / 2, y: 22, 'text-anchor': 'middle', 'font-size': 11, fill: css('--mute') }, svg).textContent = r + 1;
  });
  $('#tHeatNote').textContent = 'Row against column, models in table order. Blue: the row model is certified better. Grey: evidence so far, a heavier shade for stronger evidence.';
  return H;
}
function toolTable() {
  const run = T.run, { M, N } = run, f = run.looks[T.li], k = T.s.k, st = R.topK(f.L, f.U, k), ord = rowOrder(f, M);
  const lab = { 1: ['in', 'in top ' + k], '-1': ['out', 'outside'], 0: ['open', 'open'] };
  const rows = ord.map((j, pos) => {
    const tier = f.tier ? f.tier[j] : '–', L = f.L[j], U = f.U[j], m = f.mean[j];
    const stop = f.stopped[j] >= 0 ? `stopped at ${pct(f.stopped[j] / N)}` : 'evaluating';
    return `<tr><td class="num pos">${pos + 1}</td><td><span class="tier t${(Number(tier) || 0) % 2}">${tier}</span></td><td class="nm" title="${esc(T.data.names[j])}">${esc(short(T.data.names[j]))}</td>` +
      `<td class="num">${isNaN(m) ? '–' : (100 * m).toFixed(1)}</td>` +
      `<td><div class="rb"><i style="left:${(L - 1) / M * 100}%;width:${(U - L + 1) / M * 100}%"></i></div></td><td class="num">${L === U ? L : L + '–' + U}</td>` +
      `<td><span class="st ${lab[st[j]][0]}">${lab[st[j]][1]}</span></td><td class="note">${stop}</td></tr>`;
  }).join('');
  $('#tTable').innerHTML = `<thead><tr><th>#</th><th>Tier</th><th>Model</th><th>Score so far</th><th>Certified ranks</th><th></th><th>Top ${k}</th><th>Evaluation</th></tr></thead><tbody>${rows}</tbody>`;
}
function reportCSV() {
  const run = T.run, f = run.looks[T.li], { M, N } = run, st = R.topK(f.L, f.U, T.s.k);
  const q = s => /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  const lines = ['model,mean_score_so_far,rank_lower,rank_upper,tier,top_k_status,stopped_at_item'];
  rowOrder(f, M).forEach(j => lines.push([q(T.data.names[j]), isNaN(f.mean[j]) ? '' : f.mean[j].toFixed(4), f.L[j], f.U[j], f.tier ? f.tier[j] : '',
    { 1: 'in', '-1': 'out', 0: 'open' }[st[j]], f.stopped[j] >= 0 ? f.stopped[j] : ''].join(',')));
  lines.push(`# look at ${f.t} of ${N} items; alpha=${T.s.alpha}; k=${T.s.k}; ${T.s.finite ? 'fixed benchmark' : 'stream'}; certification=${T.run.certName}`);
  return lines.join('\n');
}
function pythonCode() {
  const s = T.s, meth = { exact: 'exact', pooling: 'shortcut', bonferroni: 'bonferroni' }[T.run.kind];
  const every = s.every >= 1 ? '1' : `max(1, round(${s.every} * len(scores)))`;
  return `import numpy as np
from rcs import RankConfidenceSequence

scores = np.loadtxt("scores.csv", delimiter=",", skiprows=1)  # items x models, in [0, 1]
order = np.random.default_rng(${s.seed}).permutation(len(scores))  # not the page's order
seq = RankConfidenceSequence(scores.shape[1], alpha=${s.alpha}, population_size=${s.finite ? 'len(scores)' : 'None'},
                             method="${meth}", bet="${s.bet}")
every = ${every}
for t, item in enumerate(order, start=1):
${s.retire ? '    if seq.active.sum() <= 1:\n        break\n' : ''}    seq.observe(np.where(seq.active, scores[item], np.nan))
    if t % every == 0 or t == len(scores):
        rep = seq.report()
${s.retire ? `        for j in np.flatnonzero((rep.top_k(${s.k}) != 0) & seq.active):\n            seq.retire(int(j))\n` : ''}
rep = seq.report()
print(rep.lower, rep.upper, rep.tier, rep.top_k(${s.k}))
`;
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* nothing more to try */ }
    ta.remove();
  }
  if (msg) { msg.textContent = 'Copied.'; setTimeout(() => { msg.textContent = ''; }, 1800); }
}
$('#tCopyCsv').addEventListener('click', () => T.run && copy(reportCSV(), $('#tCopyMsg')));
$('#tCopyPy').addEventListener('click', () => T.run && copy(pythonCode(), $('#tCopyMsg')));
$('#tDlCsv').addEventListener('click', () => {
  if (!T.run) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([reportCSV()], { type: 'text/csv' }));
  a.download = 'rank_confidence_report.csv'; document.body.appendChild(a); a.click(); a.remove();
});
$('#tForm').addEventListener('submit', e => { e.preventDefault(); toolPlay(false); toolRun(); });
$('#tStop').addEventListener('click', () => { T.again = false; toolStop(); });
$('#tScrub').addEventListener('input', e => { toolPlay(false); toolShow(Number(e.target.value)); });
function toolPlay(on) {
  clearInterval(T.timer); T.timer = null;
  $('#tPlay').textContent = on ? 'Pause' : 'Play';
  if (!on || !T.run) return;
  if (T.li >= T.run.looks.length - 1) toolShow(0);
  T.timer = setInterval(() => { if (T.li >= T.run.looks.length - 1) toolPlay(false); else toolShow(T.li + 1); }, 140 / speedOf('tSpeed'));
}
$('#tPlay').addEventListener('click', () => toolPlay(!T.timer));
$('#tSpeed').addEventListener('change', () => { if (T.timer) toolPlay(true); });
$('#tData').addEventListener('change', e => { $('#tOwn').hidden = e.target.value !== 'own'; history.replaceState(null, '', '#' + (e.target.value === 'own' ? 'tool' : exHash(e.target.value))); });
const inflateRaw = async u8 => {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open compressed files (Excel, Inspect .eval). Use a recent browser, or save the sheet as CSV.');
  return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
};
// The current upload: T.source = {label, sheets: [{name, cells}], format}; parsed on demand.
function parseSource() {
  if (T.source.logs) {
    const d = logsToScores(T.source.logs, { metric: $('#tMetric').value, task: $('#tTask').value });
    $('#tLoaded').textContent = `Read ${fmt(d.N)} items and ${fmt(d.M)} models from ${T.source.label} (${d.notes.join('; ')}).`;
    return { ...d, label: T.source.label };
  }
  const src = T.source, sheet = src.sheets[Math.min(Number($('#tSheet').value) || 0, src.sheets.length - 1)];
  const d = toScores(sheet.cells, { transpose: $('#tT').checked });
  const where = src.sheets.length > 1 ? `, sheet "${sheet.name}"` : '';
  $('#tLoaded').textContent = `Read ${fmt(d.N)} items and ${fmt(d.M)} models from ${src.label}${where} (${src.format}${d.notes.length ? '; ' + d.notes.join('; ') : ''}).`;
  return { ...d, label: src.label };
}
// entries: [{path, file}]. Several files or a folder are read as evaluation logs.
async function useFiles(entries) {
  $('#tErr').textContent = ''; $('#tLoaded').textContent = '';
  $('#tDrop').classList.remove('on');
  $('#tData').value = 'own'; $('#tOwn').hidden = false;
  const show = (el, on) => { el.hidden = !on; };
  try {
    if (!entries.length) throw new Error('No file found.');
    const logs = entries.filter(e => isLogFile(e.path));
    const kb = entries.reduce((a, e) => a + e.file.size, 0) / 1024;
    if (logs.length) {
      $('#tLoaded').textContent = `Reading ${logs.length} log file${logs.length === 1 ? '' : 's'}…`;
      const L = await readLogs(logs, inflateRaw);
      const label = entries.length === 1 ? entries[0].file.name : `${logs.length} log files`;
      T.source = { logs: L, label };
      $('#tMetric').innerHTML = L.metrics.map(m => `<option>${esc(m)}</option>`).join('');
      $('#tTask').innerHTML = '<option value="">All tasks together</option>' + L.tasks.map(t => `<option>${esc(t)}</option>`).join('');
      show($('#tMetricBox'), true); show($('#tTaskBox'), L.tasks.length > 1);
      show($('#tSheet'), false); show($('#tSheetL'), false);
    } else {
      const file = entries[0].file, ext = (file.name.split('.').pop() || '').toLowerCase();
      if (ext === 'xls') throw new Error('Old .xls workbooks cannot be read here. Save the file as .xlsx or CSV.');
      if (ext === 'xlsx' || ext === 'xlsm') {
        const sheets = await xlsxSheets(new Uint8Array(await file.arrayBuffer()), inflateRaw);
        T.source = { label: file.name, sheets, format: 'Excel workbook' };
      } else {
        const t = cellsFromText(await file.text());
        T.source = { label: file.name, sheets: [{ name: file.name, cells: t.cells }], format: t.format };
      }
      const n = T.source.sheets.length;
      let pick = 0;
      for (let i = 0; i < n; i++) { try { toScores(T.source.sheets[i].cells); pick = i; break; } catch { /* try the next sheet */ } }
      $('#tSheet').innerHTML = T.source.sheets.map((sh, i) => `<option value="${i}">${esc(sh.name)}</option>`).join('');
      $('#tSheet').value = String(pick);
      show($('#tSheet'), n > 1); show($('#tSheetL'), n > 1); show($('#tMetricBox'), false); show($('#tTaskBox'), false);
    }
    $('#tPaste').value = '';
    $('#tDropMsg').textContent = `${entries.length === 1 ? entries[0].file.name : entries.length + ' files'} (${fmt(kb)} KB). Drop more to replace.`;
    toolPlay(false); toolRun();
  } catch (e) { T.source = null; $('#tErr').textContent = e.message; $('#tLoaded').textContent = ''; }
}
const fromInput = list => [...list].map(f => ({ path: f.webkitRelativePath || f.name, file: f }));
async function fromDrop(dt) {
  const roots = [...dt.items].map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
  if (!roots.length) return fromInput(dt.files);
  const out = [];
  const walk = async e => {
    if (e.isFile) out.push({ path: e.fullPath.replace(/^\//, ''), file: await new Promise((ok, no) => e.file(ok, no)) });
    else if (e.isDirectory) {
      const r = e.createReader();
      for (;;) { const batch = await new Promise((ok, no) => r.readEntries(ok, no)); if (!batch.length) break; for (const c of batch) await walk(c); }
    }
  };
  for (const e of roots) await walk(e);
  return out;
}
$('#tFile').addEventListener('change', e => { if (e.target.files.length) useFiles(fromInput(e.target.files)); e.target.value = ''; });
$('#tFolder').addEventListener('change', e => { if (e.target.files.length) useFiles(fromInput(e.target.files)); e.target.value = ''; });
$('#tFolderBtn').addEventListener('click', () => $('#tFolder').click());
$('#tPaste').addEventListener('input', () => { T.source = null; $('#tLoaded').textContent = ''; });
for (const id of ['#tSheet', '#tT', '#tMetric', '#tTask']) $(id).addEventListener('change', () => { if (T.source || $('#tPaste').value.trim()) { toolPlay(false); toolRun(); } });
const toolBand = $('#tool');
toolBand.addEventListener('dragover', e => { e.preventDefault(); $('#tDrop').classList.add('on'); $('#tOwn').hidden = false; $('#tData').value = 'own'; });
toolBand.addEventListener('dragleave', e => { if (!toolBand.contains(e.relatedTarget)) $('#tDrop').classList.remove('on'); });
toolBand.addEventListener('drop', e => { e.preventDefault(); fromDrop(e.dataTransfer).then(useFiles); });
$('#tSample').addEventListener('click', async () => {
  const d = MAN.find(m => m.id === 'gsm8k_top20'), ex = await loadExample('gsm8k_top20'), pick = [0, 4, 9, 14, 19];
  const lines = ['question,' + pick.map(j => short(d.models[j])).join(',')];
  for (let i = 0; i < ex.N; i++) lines.push(`q${i + 1},` + pick.map(j => ex.x[i * ex.M + j]).join(','));
  T.source = null; $('#tPaste').value = lines.join('\n'); $('#tLoaded').textContent = 'Sample: five LLMs on GSM8K from the Open LLM Leaderboard.';
  setProg(0); toolPlay(false); toolRun();
});
for (const a of document.querySelectorAll('a[href="#tool"]')) a.addEventListener('click', () => { $('#tData').value = 'own'; $('#tOwn').hidden = false; });
for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', () => copy(document.getElementById(b.dataset.copy).textContent, null).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }));
function toolPanes() { const h = toolHeat(); $('#tCurve').setAttribute('height', Math.max(230, Math.min(h, 360))); toolCurve(); }
const toolRO = new ResizeObserver(() => { if (T.run) toolPanes(); });
toolRO.observe($('#tCurve'));

// ---------------------------------------------------------------- gallery: HELM Capabilities
// Each benchmark's questions are treated as a sample from a larger pool (a stream of i.i.d.
// items), replayed in one random order (seed 1), checked at every 1%, alpha = 0.05.
const G = { runs: {}, cur: null, all: false, q: '', org: '' };
const ORG = { OpenAI: '#10a37f', Anthropic: '#d97757', Google: '#4285f4', Meta: '#8b5cf6', 'Mistral AI': '#f59e0b', Qwen: '#e11d48',
  Amazon: '#a16207', 'Allen Institute for AI': '#64748b', Writer: '#6d28d9', xAI: '#374151', IBM: '#14b8a6', DeepSeek: '#0ea5e9',
  'Z.ai': '#84cc16', 'Moonshot AI': '#ec4899', 'Marin Community': '#0891b2' };
const dot = org => `<i class="odot" style="background:${ORG[org] || '#9ca3af'}" title="${esc(org || '')}"></i>`;
async function galleryRun(d) {
  if (G.runs[d.id]) return G.runs[d.id];
  const ex = await loadExample(d.id, true), { x, N, M } = ex;
  const run = new Runner(x, N, M, { alpha: 0.05, finite: false, method: 'pooling', bet: 'mixture', shuffle: true, seed: 1, every: 0.01 });
  while (!run.step(25)) await sleep();
  const f = run.looks[run.looks.length - 1], mean = columnMeans(x, N, M);
  const best = Array.from(f.L).map((l, j) => (l === 1 ? j : -1)).filter(j => j >= 0).sort((a, b) => mean[b] - mean[a]);
  return (G.runs[d.id] = { d, f, mean, N, M, best, pairs: M * (M - 1) / 2, tiers: f.tier ? Math.max(...f.tier) : 1 });
}
async function galleryInit() {
  const list = MAN.filter(m => m.gallery);
  if (!list.length) return;
  $('#gCards').innerHTML = list.map(d => `<button class="gcard" data-id="${esc(d.id)}" aria-pressed="false"><b>${esc(d.benchmark)}</b><span class="gn">…</span><span class="gl">could be #1</span><span class="gs">${fmt(d.items)} questions</span></button>`).join('');
  for (const b of $('#gCards').children) b.addEventListener('click', () => { galleryShow(b.dataset.id); history.replaceState(null, '', '#' + galHash(b.dataset.id)); });
  for (const d of list) {
    const g = await galleryRun(d), b = $(`#gCards [data-id="${d.id}"]`);
    b.querySelector('.gn').textContent = g.best.length;
    b.querySelector('.gs').textContent = `${fmt(g.N)} questions · ${pct(g.f.nCert / g.pairs)} of pairs certified`;
    if (!G.cur) galleryShow(d.id);
  }
}
async function galleryShow(id) {
  G.cur = id; G.all = false;
  for (const b of $('#gCards').children) b.setAttribute('aria-pressed', String(b.dataset.id === id));
  const g = await galleryRun(MAN.find(m => m.id === id));
  if (G.cur !== id) return;
  const { d, f, mean, M, best } = g;
  $('#gTitle').textContent = `${d.benchmark}: ${fmt(g.N)} questions, ${M} models`;
  $('#gFind').textContent = `${best.length} model${best.length === 1 ? '' : 's'} could still be #1. ${fmt(f.nCert)} of ${fmt(g.pairs)} pairs (${pct(f.nCert / g.pairs)}) are certified, and the models form ${g.tiers} certified tiers.`;
  $('#gBest').innerHTML = '<span class="note">Could be #1:</span> ' + best.map(j => `<span class="chip">${d.orgs ? dot(d.orgs[j]) + ' ' : ''}${esc(d.models[j])} <small>${(100 * mean[j]).toFixed(1)}</small></span>`).join('');
  const counts = {};
  (d.orgs || []).forEach(o => { counts[o] = (counts[o] || 0) + 1; });
  const orgs = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  if (G.org && !counts[G.org]) G.org = '';
  $('#gOrgs').innerHTML = `<button type="button" data-org="" aria-pressed="${!G.org}">All developers</button>` +
    orgs.map(o => `<button type="button" data-org="${esc(o)}" aria-pressed="${G.org === o}">${dot(o)}${esc(o)} <span class="note">${counts[o]}</span></button>`).join('');
  galleryList();
}
function galleryList() {
  const g = G.runs[G.cur]; if (!g) return;
  const { d, f, mean, M } = g, ord = Array.from({ length: M }, (_, j) => j).sort((a, b) => mean[b] - mean[a]);
  const q = G.q.trim().toLowerCase(), filtered = !!(q || G.org);
  const match = ord.filter(j => (!q || d.models[j].toLowerCase().includes(q) || (d.orgs?.[j] || '').toLowerCase().includes(q)) && (!G.org || d.orgs?.[j] === G.org));
  const show = filtered ? match : G.all ? ord : ord.slice(0, 20);
  $('#gCount').textContent = filtered ? `Showing ${match.length} of ${M} models, at their ranks among all ${M}.` : '';
  $('#gMore').hidden = filtered;
  $('#gList').innerHTML = `<div class="grow gh"><span>Ranks</span><span>Model</span><span>Score</span><div class="ticks">${[1, 10, 20, 30, 40, 50, 60, M].map(r => `<span style="left:${(r - 0.5) / M * 100}%">${r}</span>`).join('')}</div></div>` +
    show.map(j => `<div class="grow${f.L[j] === 1 ? ' top' : ''}"><span class="num">${f.L[j] === f.U[j] ? f.L[j] : f.L[j] + '–' + f.U[j]}</span><span class="nm" title="${esc(d.models[j])}${d.orgs ? ' (' + esc(d.orgs[j]) + ')' : ''}">${d.orgs ? dot(d.orgs[j]) : ''}${esc(d.models[j])}</span><span class="num">${(100 * mean[j]).toFixed(1)}</span>` +
      `<div class="track" style="--m:${M}"><i class="bd" style="left:${(f.L[j] - 1) / M * 100}%;width:${(f.U[j] - f.L[j] + 1) / M * 100}%"></i></div></div>`).join('');
  $('#gMore').textContent = G.all ? 'Show the top 20' : `Show all ${M} models`;
}
$('#gMore').addEventListener('click', () => { G.all = !G.all; galleryList(); });
$('#gSearch').addEventListener('input', e => { G.q = e.target.value; galleryList(); });
$('#gOrgs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  G.org = b.dataset.org;
  for (const o of $('#gOrgs').children) o.setAttribute('aria-pressed', String(o === b));
  galleryList();
});
$('#gOpen').addEventListener('click', () => {
  if (!G.cur) return;
  $('#tData').value = G.cur; $('#tOwn').hidden = true; $('#tMode').value = 'stream'; $('#tK').value = 1;
  $('#tool').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
  toolPlay(false); toolRun();
});

// ---------------------------------------------------------------- results
function results() {
  const S = RES.scale;
  const pb = (cls, v) => `<div class="pb ${cls}"><div class="bar"><i style="width:${v * 100}%"></i></div><span>${(100 * v).toFixed(v > 0.995 ? 1 : 0)}%</span></div>`;
  $('#rScale').innerHTML = '<div class="r h"><span></span><span>Twenty top LLMs</span><span>All 395 LLMs</span></div>' +
    S.map(r => `<div class="r"><b>${esc(r.benchmark)}</b><div class="pair">${pb('half', r.top20.half)}${pb('', r.top20.end)}</div><div class="pair">${pb('half', r.all.half)}${pb('', r.all.end)}</div></div>`).join('');
  const C = RES.cost;
  $('#rCost').innerHTML = [['All 395 LLMs', C.all395, 'us'], ['Twenty highest-scoring LLMs', C.top20, 'us'], ['Every model on every question', 1, '']]
    .map(([n, v, c]) => `<div class="r ${c}"><span>${n}</span><div class="bar"><i style="width:${v * 100}%"></i></div><b>${(100 * v).toFixed(v < 0.1 ? 1 : 0)}%</b></div>`).join('');
  const P = [['Fixed-sample z-test, every 1%', 23.0, 25.8, ''], ['Fixed-sample McNemar, every 1%', 11.3, 21.3, ''], ['Fixed-sample z-test, one look at half', 0.5, 0.7, ''], ['Ours, every 1%', 1.3, 2.1, 'us']];
  const top = 40;
  $('#rPairs').innerHTML = P.map(([n, lo, hi, c]) => `<div class="r ${c}"><span>${n}</span><div class="ax"><s style="left:${5 / top * 100}%"></s><i style="left:${lo / top * 100}%;width:${(hi - lo) / top * 100}%"></i><em style="left:${hi / top * 100}%">${lo.toFixed(1)}–${hi.toFixed(1)}%</em></div></div>`).join('');
}

// ---------------------------------------------------------------- compare two models
function pairInit() {
  const run = T.run, f = run.looks[run.looks.length - 1], ord = rowOrder(f, run.M);
  const opts = ord.map(j => `<option value="${j}">${esc(short(T.data.names[j]))}</option>`).join('');
  $('#pA').innerHTML = opts; $('#pB').innerHTML = opts;
  $('#pA').value = String(ord[0]); $('#pB').value = String(ord[1] ?? ord[0]);
  T.perm = T.s.shuffle ? R.permutation(run.N, T.s.seed) : Int32Array.from({ length: run.N }, (_, i) => i);
  $('#tPair').hidden = !run.looks[0].lw;
}
function pairDraw() {
  const run = T.run; if (!run || !run.looks[0].lw) return;
  const a = Number($('#pA').value), b = Number($('#pB').value), M = run.M, N = run.N, svg = $('#pChart'), f = run.looks[T.li];
  const name = j => short(T.data.names[j]), tag = j => { const n = name(j); return n.length > 16 ? n.slice(0, 15) + '…' : n; };
  if (a === b) { svg.replaceChildren(); $('#pStats').textContent = 'Pick two different models.'; return; }
  const L10 = Math.LN10, ln = (g, j, l) => g.lw[j * M + l];
  const thr = Math.log(M * (M - 1) / T.s.alpha);
  const series = [[a, b, css('--res'), `${tag(a)} ahead`], [b, a, css('--base2'), `${tag(b)} ahead`]].map(([j, l, color, label]) => ({
    pts: run.looks.map(g => [g.t / N, Math.max(0, ln(g, j, l) / L10)]), color, label, width: j === a ? 2.8 : 2,
  }));
  const yMax = Math.max(thr / L10 + 0.6, ...series.flatMap(s => s.pts.map(p => p[1]))) * 1.04;
  const yt = []; for (let v = 0; v <= yMax; v += yMax > 9 ? 3 : yMax > 5 ? 2 : 1) yt.push(v);
  lineChart(svg, { series, xDomain: [0, 1], yMax, xTicks: [0, 0.25, 0.5, 0.75, 1], xFmt: v => pct(v), yTicks: yt,
    yFmt: v => (v === 0 ? '1' : v < 4 ? String(10 ** v) : '1e' + v), hline: { y: thr / L10, label: 'Bonferroni level' }, vline: f.t / N, rightPad: 168 });
  // when was "a above b" (or the reverse) certified, and the head-to-head record so far
  const when = (j, l) => { const g = run.looks.find(h => h.D && h.D[j * M + l]); return g ? g.t : null; };
  const ab = when(a, b), ba = when(b, a);
  const stopA = f.stopped[a] >= 0 ? f.stopped[a] : f.t, stopB = f.stopped[b] >= 0 ? f.stopped[b] : f.t, until = Math.min(f.t, stopA, stopB);
  let hiA = 0, hiB = 0, eq = 0;
  for (let i = 0; i < until; i++) { const row = T.perm[i] * M, d = T.data.x[row + a] - T.data.x[row + b]; if (d > 0) hiA++; else if (d < 0) hiB++; else eq++; }
  const cert = ab !== null && ab <= f.t ? `${name(a)} is certified above ${name(b)} after ${fmt(ab)} items (${pct(ab / N)}).`
    : ba !== null && ba <= f.t ? `${name(b)} is certified above ${name(a)} after ${fmt(ba)} items (${pct(ba / N)}).`
    : `Neither is certified above the other after ${fmt(f.t)} items.`;
  $('#pStats').textContent = `${cert} On the ${fmt(until)} items both answered, ${name(a)} scored higher on ${fmt(hiA)}, ${name(b)} on ${fmt(hiB)}, and they tied on ${fmt(eq)}. A pair can be certified before its own evidence reaches the Bonferroni level, because the method also uses the evidence through other models.`;
}
for (const id of ['#pA', '#pB']) $(id).addEventListener('change', pairDraw);
$('#tHeat').addEventListener('click', e => {
  const c = e.target.closest('rect[data-j]'); if (!c || c.dataset.j === c.dataset.l) return;
  $('#pA').value = c.dataset.j; $('#pB').value = c.dataset.l; pairDraw();
  $('#tPair').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
});

// ---------------------------------------------------------------- the same run, read by two methods
const DU = { run: null, i: 0, timer: null, playing: !reduce, seen: false, started: false, exact: null, seed: 4 };
function duelBuild(seed) {
  if (!DU.exact) DU.exact = new R.Exact(6, 0.05);
  DU.seed = seed;
  DU.run = duelRun(seed, { exact: DU.exact });
  const M = 6, names = ['A', 'B', 'C', 'D', 'E', 'F'];
  const axis = `<span></span><div class="ticks">${[1, 2, 3, 4, 5, 6].map(r => `<span style="left:${(r - 0.5) / M * 100}%">${r}</span>`).join('')}</div>`;
  $('#dAxis1').innerHTML = axis; $('#dAxis2').innerHTML = axis;
  const rows = pre => names.map((n, j) => `<div class="drow"><span>Model ${n}</span><div class="track" style="--m:${M}"><i class="bd" id="${pre}${j}"></i>` +
    `<i class="rg" style="left:${(DU.run.trueRank[j] - 0.5) / M * 100}%"></i></div></div>`).join('');
  $('#dFixedRows').innerHTML = rows('dF'); $('#dOursRows').innerHTML = rows('dO');
  $('#duelScrub').max = DU.run.frames.length - 1;
  const lr = RES?.peeking?.scenarios?.tied_leaders, k = RES?.peeking?.looks?.indexOf(200);
  const rates = lr && k >= 0 ? ` Over 5,000 runs in the paper, the fixed-sample intervals make a false claim at some look in ${(100 * lr.methods.holm_ztest[k].p).toFixed(0)}% of runs and ours in ${(100 * lr.methods.ours_exact[k].p).toFixed(1)}%.` : '';
  $('#duelFoot').textContent = (seed === 4 ? 'This run was chosen because the fixed-sample method errs in it.' : `A random run (seed ${seed}).`) + rates +
    ' The fixed-sample intervals use Holm’s correction over paired z-tests. Ours use the exact test.';
  duelShow(reduce ? 100 : 0);
}
function duelShow(i) {
  DU.i = i;
  const f = DU.run.frames[i], M = 6, tr = DU.run.trueRank;
  for (const [pre, side] of [['dF', f.fixed], ['dO', f.ours]]) for (let j = 0; j < M; j++) {
    const e = document.getElementById(pre + j);
    e.style.left = (side.L[j] - 1) / M * 100 + '%'; e.style.width = (side.U[j] - side.L[j] + 1) / M * 100 + '%';
    e.classList.toggle('bad', side.L[j] > tr[j] || side.U[j] < tr[j]);
  }
  const upto = DU.run.frames.slice(0, i + 1), badF = upto.filter(g => g.wrongFixed > 0).length, badO = upto.filter(g => g.wrongOurs > 0).length;
  $('#dFixed').classList.toggle('alarm', f.wrongFixed > 0); $('#dOurs').classList.toggle('alarm', f.wrongOurs > 0);
  $('#dFixedStat').textContent = f.wrongFixed > 0 ? `False claim now. False claims at ${badF} of ${i + 1} looks so far.` : `False claims at ${badF} of ${i + 1} looks so far.`;
  $('#dOursStat').textContent = f.wrongOurs > 0 ? `False claim now. False claims at ${badO} of ${i + 1} looks so far.` : `False claims at ${badO} of ${i + 1} looks so far.`;
  $('#duelPos').textContent = `${fmt(f.t)} of ${fmt(DU.run.n)} questions`;
  $('#duelScrub').value = i;
}
function duelTick() {
  clearTimeout(DU.timer);
  $('#duelPlay').textContent = DU.playing ? 'Pause' : 'Play';
  if (!DU.playing || !DU.seen || !DU.run) return;
  const last = DU.run.frames.length - 1;
  DU.timer = setTimeout(() => { duelShow(DU.i >= last ? 0 : DU.i + 1); duelTick(); }, DU.i >= last ? 2600 : 80 / speedOf('duelSpeed'));
}
$('#duelPlay').addEventListener('click', () => { DU.playing = !DU.playing; duelTick(); });
$('#duelScrub').addEventListener('input', e => { DU.playing = false; duelTick(); duelShow(Number(e.target.value)); });
$('#duelSpeed').addEventListener('change', duelTick);
$('#duelNew').addEventListener('click', () => { duelBuild(1 + Math.floor(Math.random() * 1e6)); DU.playing = !reduce; duelTick(); });
new IntersectionObserver(es => { DU.seen = es[0].isIntersecting; if (DU.seen && !DU.started) { DU.started = true; duelBuild(4); } duelTick(); }, { threshold: 0.25 }).observe($('#duel'));
window.rcsDuel = { count: () => DU.run?.frames.length || 0, build: k => { DU.started = true; duelBuild(k); }, show: i => { DU.playing = false; duelTick(); duelShow(i); } };

// ---------------------------------------------------------------- formulas (KaTeX)
function renderTex(tries = 0) {
  if (!window.katex) { if (tries < 100) setTimeout(() => renderTex(tries + 1), 100); return; }
  document.querySelectorAll('[data-tex]').forEach(el => {
    try { katex.render(el.dataset.tex, el, { displayMode: el.classList.contains('tex'), throwOnError: false }); } catch { el.textContent = el.dataset.tex; }
  });
}
renderTex();

// ---------------------------------------------------------------- use this result: figure, methods paragraph, badge
const U = { tab: 'fig' };
const benchName = () => { const d = MAN.find(m => m.id === $('#tData').value); return d ? d.benchmark : String(T.data?.label || 'benchmark').replace(/\.[a-z0-9]+$/i, ''); };
const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
$('#uSeg').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  U.tab = b.dataset.u;
  for (const o of $('#uSeg').children) o.setAttribute('aria-pressed', String(o === b));
  $('#uFig').hidden = U.tab !== 'fig'; $('#uMethods').hidden = U.tab !== 'methods'; $('#uBadge').hidden = U.tab !== 'badge';
  useUpdate();
});
function useInit() {
  const run = T.run, f = run.looks[run.looks.length - 1], ord = rowOrder(f, run.M);
  $('#uModel').innerHTML = ord.map(j => `<option value="${j}">${esc(short(T.data.names[j]))}</option>`).join('');
  $('#uBench').value = benchName();
  $('#uTop').checked = run.M > 40;
}
function useUpdate() {
  if (!T.run) return;
  if (U.tab === 'fig') $('#uFigView').innerHTML = figSVG();
  else if (U.tab === 'methods') $('#uText').value = methodsText();
  else { $('#uBadgeView').innerHTML = badgeSVG(badgeParts()); $('#uMdNote').textContent = 'The Markdown draws the badge with shields.io. The SVG file works on its own.'; }
}
for (const id of ['#uTop', '#uModel']) $(id).addEventListener('change', useUpdate);
$('#uBench').addEventListener('input', useUpdate);
// a publication figure of the certified leaderboard at the look shown
function figSVG() {
  const run = T.run, f = run.looks[T.li], { M, N } = run, all = rowOrder(f, M), ord = $('#uTop').checked ? all.slice(0, 30) : all;
  const W = 820, nameW = 250, x0 = 40 + nameW + 58, x1 = W - 64, rowH = 20, top = 70, H = top + ord.length * rowH + 40;
  const X = r => x0 + (x1 - x0) * (r - 0.5) / M, cut = t => (t.length > 36 ? t.slice(0, 35) + '…' : t);
  const ticks = [1, ...[5, 10, 20, 50, 100, 200, 300].filter(r => r < M && M / r < 12), M];
  const setting = T.s.finite ? 'ranks on these items' : 'items treated as a sample';
  let g = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Helvetica, Arial, sans-serif">`;
  g += `<rect width="${W}" height="${H}" fill="#ffffff"/>`;
  g += `<text x="16" y="26" font-size="16" font-weight="700" fill="#111827">${esc(benchName())}: certified ranks after ${fmt(f.t)} of ${fmt(N)} items</text>`;
  g += `<text x="16" y="46" font-size="12" fill="#4b5563">Rank confidence sequence, α = ${T.s.alpha}, ${setting}. Each bar spans the ranks the data certify for a model.</text>`;
  for (const r of ticks) g += `<line x1="${X(r)}" x2="${X(r)}" y1="${top - 6}" y2="${H - 34}" stroke="#e5e7eb"/><text x="${X(r)}" y="${top - 10}" font-size="11" text-anchor="middle" fill="#4b5563">${r}</text>`;
  g += `<text x="${x0 - 12}" y="${top - 10}" font-size="11" text-anchor="end" fill="#4b5563">Score</text>`;
  ord.forEach((j, i) => {
    const y = top + i * rowH, L = f.L[j], Uu = f.U[j], m = f.mean[j];
    g += `<text x="16" y="${y + 14}" font-size="11" fill="#6b7280">${all.indexOf(j) + 1}</text>`;
    g += `<text x="40" y="${y + 14}" font-size="12" fill="#111827">${esc(cut(short(T.data.names[j])))}</text>`;
    g += `<text x="${x0 - 12}" y="${y + 14}" font-size="12" text-anchor="end" fill="#111827">${isNaN(m) ? '' : (100 * m).toFixed(1)}</text>`;
    g += `<rect x="${x0}" y="${y + 5}" width="${x1 - x0}" height="10" rx="2" fill="#eef1f5"/>`;
    g += `<rect x="${x0 + (L - 1) * (x1 - x0) / M}" y="${y + 5}" width="${(Uu - L + 1) * (x1 - x0) / M}" height="10" rx="2" fill="#1f5fd6"/>`;
    g += `<text x="${x1 + 10}" y="${y + 14}" font-size="12" fill="#111827">${L === Uu ? L : L + '–' + Uu}</text>`;
  });
  g += `<text x="16" y="${H - 12}" font-size="11" fill="#6b7280">Khosravi and Huo (2026), Rank Confidence Sequences: Anytime-Valid Leaderboards, ICLR 2027.</text></svg>`;
  return g;
}
async function svgToPng(svg, scale = 2) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), img = new Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
  const c = document.createElement('canvas'); c.width = img.width * scale; c.height = img.height * scale;
  const ctx = c.getContext('2d'); ctx.scale(scale, scale); ctx.drawImage(img, 0, 0); URL.revokeObjectURL(url);
  return new Promise(r => c.toBlob(r, 'image/png'));
}
const fileBase = () => benchName().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'leaderboard';
$('#uSvg').addEventListener('click', () => T.run && download(new Blob([figSVG()], { type: 'image/svg+xml' }), `${fileBase()}_certified_ranks.svg`));
$('#uPng').addEventListener('click', async () => { if (T.run) download(await svgToPng(figSVG()), `${fileBase()}_certified_ranks.png`); });
$('#uCopySvg').addEventListener('click', () => T.run && copy(figSVG(), $('#tCopyMsg')));
// a methods paragraph that states the settings used
function methodsText() {
  const run = T.run, f = run.looks[T.li], s = T.s, { M, N } = run, pairs = M * (M - 1) / 2, nt = f.tier ? Math.max(...f.tier) : 1;
  const look = s.every >= 1 ? 'after every item' : `every ${+(100 * s.every).toFixed(2)}% of the items`;
  const order = s.shuffle ? `in a uniformly random order (seed ${s.seed})` : 'in the order recorded';
  const setting = s.finite ? `The ranks refer to mean scores on these ${fmt(N)} items.` : 'The items are treated as independent draws from a larger population of items. The ranks refer to mean scores on that population.';
  const stop = s.retire ? ` Each model's evaluation stopped once its top-${s.k} status was certified, which used ${pct(f.evals / (M * N), 1)} of a full evaluation.` : '';
  const meth = { exact: 'the exact closed test over orderings', pooling: 'transitivity pooling', bonferroni: 'e-Bonferroni' }[run.kind];
  const bet = s.bet === 'mixture' ? 'a mixture of five fixed bets' : 'a fixed bet of 0.25';
  return `We rank the ${M} models with rank confidence sequences [1] at error level α = ${s.alpha}. We replayed the per-item scores of ${fmt(N)} items ${order} and updated the report ${look}. ${setting}${stop} The evidence for each pair of models used ${bet}, and certified comparisons were computed by ${meth}. With probability at least ${+(1 - s.alpha).toFixed(3)}, every reported comparison, rank interval and tier holds for all models at once and at every look. After ${fmt(f.t)} items, ${fmt(f.nCert)} of ${fmt(pairs)} pairwise comparisons were certified and the models formed ${nt} certified tier${nt === 1 ? '' : 's'}.\n\n[1] H. Khosravi and X. Huo. Rank Confidence Sequences: Anytime-Valid Leaderboards. In International Conference on Learning Representations (ICLR 2027), 2026.`;
}
$('#uCopyText').addEventListener('click', () => T.run && copy(methodsText(), $('#tCopyMsg')));
// a shields-style badge with one model's certified rank
function badgeParts() {
  const run = T.run, f = run.looks[T.li], j = Number($('#uModel').value) || 0, L = f.L[j], Uu = f.U[j];
  return { label: `${$('#uBench').value.trim() || 'benchmark'} rank`, msg: `${L === Uu ? L : L + '–' + Uu} of ${run.M} · α ${T.s.alpha}` };
}
function badgeSVG({ label, msg }) {
  const w = t => Math.round(t.length * 6.6 + 12), a = w(label), b = w(msg), W = a + b;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="20" role="img" aria-label="${esc(label)}: ${esc(msg)}"><title>${esc(label)}: ${esc(msg)}</title>` +
    `<clipPath id="bdg"><rect width="${W}" height="20" rx="3"/></clipPath><g clip-path="url(#bdg)"><rect width="${a}" height="20" fill="#555"/><rect x="${a}" width="${b}" height="20" fill="#1f5fd6"/></g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana, Geneva, DejaVu Sans, sans-serif" font-size="11"><text x="${a / 2}" y="14">${esc(label)}</text><text x="${a + b / 2}" y="14">${esc(msg)}</text></g></svg>`;
}
const shieldsURL = ({ label, msg }) => { const e = t => encodeURIComponent(t.replace(/-/g, '--').replace(/_/g, '__')); return `https://img.shields.io/badge/${e(label)}-${e(msg)}-1f5fd6`; };
$('#uCopyMd').addEventListener('click', () => { if (!T.run) return; const q = badgeParts(); copy(`![${q.label}: ${q.msg}](${shieldsURL(q)})`, $('#tCopyMsg')); });
$('#uBadgeSvg').addEventListener('click', () => T.run && download(new Blob([badgeSVG(badgeParts())], { type: 'image/svg+xml' }), `${fileBase()}_rank_badge.svg`));

// ---------------------------------------------------------------- links to examples, keyboard
const exHash = id => 'try-' + id.replace(/_/g, '-');
const galHash = id => 'gallery-' + id.replace(/^helm_/, '').replace(/_/g, '-');
const linkFor = h => location.href.split('#')[0] + '#' + h;
function routeHash() {
  const h = location.hash.slice(1);
  if (!h || !MAN.length) return;
  const g = MAN.find(m => m.gallery && galHash(m.id) === h);
  if (g) { galleryShow(g.id); $('#gallery').scrollIntoView(); return; }
  const ex = MAN.find(m => exHash(m.id) === h);
  if (ex) { $('#tData').value = ex.id; $('#tOwn').hidden = true; toolPlay(false); toolRun(); $('#tool').scrollIntoView(); }
}
window.addEventListener('hashchange', routeHash);
$('#gLink').addEventListener('click', () => G.cur && copy(linkFor(galHash(G.cur)), null).then(() => { $('#gLink').textContent = 'Copied'; setTimeout(() => { $('#gLink').textContent = 'Copy link'; }, 1500); }));
$('#tCopyLink').addEventListener('click', () => {
  const id = $('#tData').value;
  if (id === 'own') { $('#tCopyMsg').textContent = 'Links work for the examples. Your own file stays in your browser.'; setTimeout(() => { $('#tCopyMsg').textContent = ''; }, 3000); return; }
  copy(linkFor(exHash(id)), $('#tCopyMsg'));
});
let toolSeen = false;
new IntersectionObserver(es => { toolSeen = es[0].isIntersecting; }, { threshold: 0.2 }).observe($('#tOut'));
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (['input', 'select', 'textarea', 'button', 'summary', 'a'].includes(tag) || e.target.isContentEditable) return;
  const play = e.key === ' ' || e.key === 'k', dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!play && !dir) return;
  if (race.seen && race.frames.length) {
    if (play) { race.playing = !race.playing; heroTick(); }
    else { race.playing = false; heroTick(); heroShow(Math.max(0, Math.min(race.frames.length - 1, race.i + dir))); }
  } else if (DU.seen && DU.run) {
    if (play) { DU.playing = !DU.playing; duelTick(); }
    else { DU.playing = false; duelTick(); duelShow(Math.max(0, Math.min(DU.run.frames.length - 1, DU.i + dir))); }
  } else if (toolSeen && T.run) {
    if (play) toolPlay(!T.timer);
    else { toolPlay(false); toolShow(Math.max(0, Math.min(T.run.looks.length - 1, T.li + dir))); }
  } else return;
  e.preventDefault();
});

// ---------------------------------------------------------------- navigation
const navLinks = [...document.querySelectorAll('nav .scroll a')];
const navIO = new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting) navLinks.forEach(l => l.setAttribute('aria-current', String(l.getAttribute('href') === '#' + e.target.id)));
}, { rootMargin: '-45% 0px -50% 0px' });
for (const l of navLinks) { const sec = document.querySelector(l.getAttribute('href')); if (sec) navIO.observe(sec); }

// ---------------------------------------------------------------- start
heroInit().catch(e => { $('#raceRows').textContent = 'The live leaderboard could not load: ' + e.message; });
ready.then(() => {
  drawPeek(); results();
  if (DU.started) duelBuild(DU.seed);  // the footnote needs the paper's rates
  $('#tData').innerHTML = '<option value="own">Your own file or evaluation logs</option>' + MAN.map(m => `<option value="${esc(m.id)}">Example: ${esc(m.label)}</option>`).join('');
  $('#tData').value = 'mmlu_hero';
  const h = location.hash.slice(1), ex = MAN.find(m => exHash(m.id) === h);
  if (ex) $('#tData').value = ex.id;
  toolRun().then(galleryInit).then(() => { if (!ex) routeHash(); });
}).catch(e => { $('#tErr').textContent = 'Could not load the page data: ' + e.message; });
}
