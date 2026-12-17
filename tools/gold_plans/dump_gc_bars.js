// node tools/gold_plans/dump_gc_bars.js <targetId> <out.json> : GC1! bars of the active TradingView chart (SEAN 7) at 1D/240/60/15/5
// (300 bars each, the chart goes back to 5-min after). targetId = the SEAN 7 page id from http://127.0.0.1:9222/json
// (TradingView must run with --remote-debugging-port=9222). Feed the file to tools/gold_plans/structure.py.
const [,, id, out] = process.argv;
const ws = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${id}`);
let n = 0; const pend = {};
const ev = (expr) => new Promise((res) => { const k = ++n; pend[k] = res; ws.send(JSON.stringify({ id: k, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } })); });
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (pend[d.id]) { pend[d.id](d.result && d.result.result ? d.result.result.value : d); delete pend[d.id]; } };
const read = `(async (res) => { const c = window.TradingViewApi.activeChart(); if (c.resolution() !== res) { await new Promise(r => c.setResolution(res, r)); }
  await new Promise(r => setTimeout(r, 3500));
  const b = window.TradingViewApi._activeChartWidgetWV.value()._chartWidget.model().mainSeries().bars(); const o = [];
  for (let i = b.firstIndex(); i <= b.lastIndex(); i++) { const v = b.valueAt(i); if (v) o.push([v[0], v[1], v[2], v[3], v[4], v[5] || 0]); }
  return { res: c.resolution(), sym: c.symbol(), n: o.length, bars: o }; })`;
ws.onopen = async () => { const all = {};
  for (const r of ["5", "15", "60", "240", "1D"]) { const v = await ev(`${read}(${JSON.stringify(r)})`); all[r] = v; console.log(r, v && v.n, v && v.sym); }
  await ev(`(async () => { const c = window.TradingViewApi.activeChart(); await new Promise(r => c.setResolution("5", r)); return c.resolution(); })()`);
  require("fs").writeFileSync(out, JSON.stringify(all)); ws.close(); };
