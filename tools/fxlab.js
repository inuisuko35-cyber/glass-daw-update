// Tuning a VST effect in the page (CDP) on an instance of its own: nothing in the song is touched, nothing is heard.
// const x = await fxLab(path, cid[, state]);  x.list = [{ id, t: title, u: units, d: default, v: value }]  (values are normalized 0..1)
// await x.set([[id, v], ...]);  await x.resp() = dB at fixed frequencies (small impulse);  await x.run(L, R) = processed audio (in 1:1, own latency included)
// await x.state() = the state string for newFx('vst', { path, cid, name, vendor, state });  await x.close()
window.fxLab = async (path, cid, state = '') => {
  const id = 'lab' + Math.random().toString(36).slice(2, 7), k = 'LAB' + id, B = 1024, sr = 48000, r = await vstCall({ op: 'open', id, path, cid, state }); if (!r.ok) throw new Error('open: ' + r.error);
  const st = await vstCall({ op: 'stream', id, sr, block: B }); if (!st.ok) throw new Error('stream: ' + st.error);
  const got = new Map(); let f = 0, n = 0;
  RT.streams.set(k, { key: k, id, gen: 1, sent: 0, got: 0, fail: 0, bad: 0, offline: true, node: { port: { postMessage(m) { if (m.t === 'out') { got.set(m.f, m); n++; } } }, disconnect() {} } });
  const wait = ms => new Promise(q => setTimeout(q, ms));
  const pass = async (L, R, prm = []) => { const N = Math.ceil(L.length / B), oL = new Float32Array(N * B), oR = new Float32Array(N * B), f0 = f, n0 = n;
    for (let i = 0; i < N; i++) { const a = new Float32Array(B), b = new Float32Array(B); a.set(L.subarray(i * B, i * B + B)); b.set(R.subarray(i * B, i * B + B));
      window.desktop.vstAudio({ k: k + '#1', id, f, n: B, ev: [], prm: i ? [] : prm, L: a, R: b, song: i * B / sr, bpm: P.bpm, playing: true }); f += B; for (let g = 0; g < 4000 && n < n0 + i - 2; g++) await wait(1); }
    for (let g = 0; g < 4000 && n < n0 + N; g++) await wait(1);
    for (let i = 0; i < N; i++) { const m = got.get(f0 + i * B); if (m) { oL.set(m.L, i * B); oR.set(m.R, i * B); } } got.clear(); return [oL, oR]; };
  const z = s => new Float32Array(Math.round(s * sr)), hz = [40, 60, 80, 100, 120, 150, 200, 280, 350, 500, 700, 1000, 2000, 3500, 5000, 6500, 8000, 10000, 12000, 15000];
  const x = { id, list: (await vstCall({ op: 'params', id })).list || [],
    async set(prm) { await pass(z(.3), z(.3), prm); const l = (await vstCall({ op: 'params', id })).list || []; x.list = l; return prm.map(([q]) => { const e = l.find(y => y.id === q); return e && [e.t, e.v]; }); },
    async resp() { await pass(z(.5), z(.5)); const L = z(1), R = z(1); L[0] = R[0] = .05; const [o] = await pass(L, R), out = {}; for (const h of hz) { let c = 0, s = 0; const w = 2 * Math.PI * h / sr; for (let i = 0; i < o.length; i++) { c += o[i] * Math.cos(w * i); s += o[i] * Math.sin(w * i); } out[h] = +(20 * Math.log10(Math.hypot(c, s) / .05 + 1e-9)).toFixed(1); } return out; },
    async run(L, R) { await pass(z(.5), z(.5)); return pass(L, R); },
    async state() { const s = await vstCall({ op: 'state', id }); if (!s.ok) throw new Error(s.error); return s.state; },
    async close() { RT.streams.delete(k); return vstCall({ op: 'close', id }); } };
  return x;
};
// bands of a signal in dB (RMS): whole, and < 120, 120-500, 500-2k, 2-5k, 5-9k, > 9k; peak; and the loudest / median 50 ms block (evenness)
window.fxBands = async (L, sr = 48000) => { const o = {}, rms = d => { let s = 0; for (const v of d) s += v * v; return +(10 * Math.log10(s / d.length + 1e-12)).toFixed(2); };
  let pk = 0; for (const v of L) pk = Math.max(pk, Math.abs(v)); o.all = rms(L); o.peak = +(20 * Math.log10(pk + 1e-9)).toFixed(2);
  for (const [a, b] of [[0, 120], [120, 500], [500, 2000], [2000, 5000], [5000, 9000], [9000, 0]]) { const c = new OfflineAudioContext(1, L.length, sr), s = c.createBufferSource(), u = c.createBuffer(1, L.length, sr); u.copyToChannel(L, 0); s.buffer = u; let p = s;
    for (const [t, h] of [['highpass', a], ['lowpass', b]]) if (h) for (let q = 0; q < 2; q++) { const w = c.createBiquadFilter(); w.type = t; w.frequency.value = h; w.Q.value = q ? 1.31 : .54; p.connect(w); p = w; } p.connect(c.destination); s.start(); const d = (await c.startRendering()).getChannelData(0); o[a + '-' + (b || 'up')] = rms(d);
    if (a === 5000) { const e = []; for (let i = 0; i + 2400 <= d.length; i += 2400) e.push(rms(d.subarray(i, i + 2400))); e.sort((x, y) => y - x); o.ess = [e[Math.floor(e.length * .02)], e[Math.floor(e.length * .1)], e[Math.floor(e.length * .5)]]; } }
  const e = []; for (let i = 0; i + 2400 <= L.length; i += 2400) e.push(rms(L.subarray(i, i + 2400))); e.sort((x, y) => y - x); o.loud = [e[Math.floor(e.length * .02)], e[Math.floor(e.length * .3)], e[Math.floor(e.length * .6)]]; return o; };
