// VoiSona test in the page (CDP): drives a separate instance of the track's plug-in, nothing in the song is touched, nothing is heard.
// await tv({ id, warm, from, secs, pace, passes }) ; pace 1 = real time, 0 = as fast as it answers; an id that begins with x- runs in offline mode
window.tv = async o => {
  const tr = P.tracks.find(t => t.id === 'orgh0lw4') || P.tracks.find(frzSings), p = tr.inst.p, sr = 48000, B = 1024, id = o.id, k = 'TV' + id, out = { id, passes: [] }, wait = ms => new Promise(r => setTimeout(r, ms));
  let t0 = performance.now(); const r = await vstCall({ op: 'open', id, path: p.path, cid: p.cid, state: p.state || '' }); out.open = [r.ok, r.error, Math.round(performance.now() - t0)];
  if (!r.ok) return out;
  const st = await vstCall({ op: 'stream', id, sr, block: B }); out.stream = [st.ok, st.error];
  const sentAt = new Map(); let cur = null, got = 0, sent = 0;
  RT.streams.set(k, { key: k, id, gen: 1, got: 0, fail: 0, bad: 0, offline: false, started: true, node: { port: { postMessage(m) {
    if (m.t !== 'out') return; got++; const dt = performance.now() - (sentAt.get(m.f) || 0); sentAt.delete(m.f); if (!cur) return;
    let pk = 0; for (let i = 0; i < m.L.length; i += 2) pk = Math.max(pk, Math.abs(m.L[i])); const s = Math.floor((m.f - cur.f0) / sr);
    cur.pk[s] = Math.max(cur.pk[s] || 0, pk); cur.max = Math.max(cur.max, dt); if (dt > 21) cur.over21++; if (dt > 40) cur.over40++; if (dt > 100) cur.over100++; } }, disconnect() {} } });
  let f = 0; const go = async (song, secs, playing, pace, rec) => {
    cur = rec ? { f0: f, pk: [], max: 0, over21: 0, over40: 0, over100: 0 } : null; const n = Math.ceil(secs * sr / B), T1 = performance.now();
    for (let i = 0; i < n; i++) {
      while (sent - got > (pace ? 40 : 2) && performance.now() - T1 < secs * 1000 + 20000) await wait(1);
      if (pace) while (performance.now() - T1 < i * B / sr * 1000 / (o.speed || 1)) await wait(4);
      sentAt.set(f, performance.now()); sent++; window.desktop.vstAudio({ k: k + '#1', id, f, n: B, ev: [], prm: [], L: null, R: null, song: song + i * B / sr, bpm: P.bpm, playing }); f += B;
    }
    const e = performance.now() + 5000; while (got < sent && performance.now() < e) await wait(5);
    if (rec) { const c = cur; cur = null; return { took: Math.round(performance.now() - T1), lost: sent - got, max: Math.round(c.max), over21: c.over21, over40: c.over40, over100: c.over100, peaks: c.pk.map(x => +(x || 0).toFixed(3)).join(' ') }; }
  };
  if (o.sleep) await wait(o.sleep * 1000); // loaded, but no blocks yet
  if (o.warm) await go(o.from || 0, o.warm, false, 1, false);
  for (let q = 0; q < (o.passes || 1); q++) out.passes.push(await go(o.from || 0, o.secs, true, o.pace, true));
  RT.streams.delete(k); await vstCall({ op: 'close', id }); return out;
};
