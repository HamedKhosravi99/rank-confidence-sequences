// Background replay for the tool, so large leaderboards never freeze the page.
import { Runner } from './runner.js';

let stop = false;
onmessage = async e => {
  if (e.data.type === 'stop') { stop = true; return; }
  const { x, N, M, o } = e.data;
  const run = new Runner(x, N, M, o);
  while (!run.done && !stop) {
    run.step(60);
    postMessage({ type: 'progress', t: run.t });
    await new Promise(r => setTimeout(r, 0));  // lets a stop message arrive
  }
  postMessage({ type: 'done', looks: run.looks, stopped: stop });
};
