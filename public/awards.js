// Turns recorded looks into awards, highlights and heatmap data.
// A sample is [ms since party creation, photo index, x 0..1000, y 0..1000, flag].
// flag 1 = eye roll at that moment, flag 2 = looking off the photo,
// flag 3 = found the hidden spot, flag 10 and up = an emoji reaction.

const CELL_NAMES = [
  "top left", "top middle", "top right",
  "middle left", "dead center", "middle right",
  "bottom left", "bottom middle", "bottom right",
];

const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const pct = (v) => `${Math.round(v * 100)}%`;

export function viewerStats(viewer) {
  const all = viewer.samples;
  const on = all.filter((s) => s[4] !== 2);
  const byPhoto = new Map();
  for (const s of on) {
    if (!byPhoto.has(s[1])) byPhoto.set(s[1], []);
    byPhoto.get(s[1]).push(s);
  }
  let spreadSum = 0, travel = 0, travelMs = 0;
  for (const list of byPhoto.values()) {
    const mx = mean(list.map((s) => s[2])), my = mean(list.map((s) => s[3]));
    spreadSum += list.reduce((a, s) => a + Math.hypot(s[2] - mx, s[3] - my), 0);
    for (let i = 1; i < list.length; i++) {
      const dt = list[i][0] - list[i - 1][0];
      if (dt > 0 && dt < 1000) {
        travel += Math.hypot(list[i][2] - list[i - 1][2], list[i][3] - list[i - 1][3]);
        travelMs += dt;
      }
    }
  }
  const share = (test) => (on.length ? on.filter(test).length / on.length : 0);
  return {
    looks: on.length,
    rolls: all.filter((s) => s[4] === 1).length,
    off: all.length ? all.filter((s) => s[4] === 2).length / all.length : 0,
    spread: on.length ? spreadSum / on.length / 1000 : 0,
    speed: travelMs ? travel / 1000 / (travelMs / 1000) : 0,
    edges: share((s) => s[2] < 130 || s[2] > 870 || s[3] < 130 || s[3] > 870),
    center: share((s) => s[2] > 333 && s[2] < 667 && s[3] > 333 && s[3] < 667),
    reactions: all.filter((s) => s[4] >= 10).length,
    finds: all.filter((s) => s[4] === 3).length,
    top: share((s) => s[3] < 333),
    bottom: share((s) => s[3] > 667),
  };
}

/** How far each viewer's eyes were from where the rest of the party was looking, 0..1. */
export function distanceFromGroup(viewers) {
  const bins = new Map();
  viewers.forEach((viewer, vi) => {
    for (const s of viewer.samples) {
      if (s[4] === 2) continue;
      const key = `${s[1]}:${Math.floor(s[0] / 500)}`;
      if (!bins.has(key)) bins.set(key, new Map());
      const bin = bins.get(key);
      if (!bin.has(vi)) bin.set(vi, { x: 0, y: 0, n: 0 });
      const cell = bin.get(vi);
      cell.x += s[2]; cell.y += s[3]; cell.n++;
    }
  });
  const total = viewers.map(() => ({ d: 0, n: 0 }));
  for (const bin of bins.values()) {
    if (bin.size < 2) continue;
    const points = [...bin].map(([vi, c]) => [vi, c.x / c.n, c.y / c.n]);
    for (const [vi, x, y] of points) {
      const others = points.filter((p) => p[0] !== vi);
      const ox = mean(others.map((p) => p[1])), oy = mean(others.map((p) => p[2]));
      total[vi].d += Math.hypot(x - ox, y - oy) / 1000;
      total[vi].n++;
    }
  }
  return total.map((t) => (t.n >= 4 ? t.d / t.n : null));
}

/** Whose marker each viewer trailed the most, and how much of the time they were right on it. */
export function shadows(viewers) {
  const bins = new Map();
  viewers.forEach((viewer, vi) => {
    for (const s of viewer.samples) {
      if (s[4] === 2) continue;
      const key = `${s[1]}:${Math.floor(s[0] / 500)}`;
      if (!bins.has(key)) bins.set(key, new Map());
      bins.get(key).set(vi, [s[2], s[3]]);
    }
  });
  const near = viewers.map(() => viewers.map(() => 0));
  const seen = viewers.map(() => 0);
  for (const bin of bins.values()) {
    if (bin.size < 2) continue;
    for (const [a, pa] of bin) {
      seen[a]++;
      for (const [b, pb] of bin) if (a !== b && Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < 110) near[a][b]++;
    }
  }
  return viewers.map((_, a) => {
    if (seen[a] < 8) return null;
    const best = near[a].indexOf(Math.max(...near[a]));
    return { name: viewers[best].name, share: near[a][best] / seen[a] };
  });
}

// typical/range turn a raw number into a rough "how unusual is this" score.
const AWARDS = [
  { key: "rolls", action: true, title: "CEO of Eye Rolls", icon: "🙄", value: (s) => s.rolls, typical: 0.5, range: 2,
    ok: (s) => s.rolls >= 1,
    why: (s) => `${s.rolls} eye roll${s.rolls === 1 ? "" : "s"}. Their optic nerves have filed for overtime` },
  { key: "reactions", action: true, title: "Emoji Cannon", icon: "🎆", value: (s) => s.reactions, typical: 2, range: 4,
    ok: (s) => s.reactions >= 3,
    why: (s) => `Fired off ${s.reactions} reactions. Has never once had an unexpressed thought` },
  { key: "finds", action: true, title: "Bloodhound", icon: "🐕", value: (s) => s.finds, typical: 0.5, range: 1.5,
    ok: (s) => s.finds >= 1,
    why: (s) => `Sniffed out ${s.finds} hidden spot${s.finds === 1 ? "" : "s"} before anyone else. Would find your snacks too` },
  { key: "shadow", action: true, title: (s) => `${s.shadow.name}'s Shadow`, icon: "🕶️", value: (s) => s.shadow?.share ?? 0, typical: 0.3, range: 0.15,
    ok: (s) => s.shadow && s.shadow.share > 0.3,
    why: (s) => `Looked exactly where ${s.shadow.name} was looking ${pct(s.shadow.share)} of the time. Get your own eyes` },
  { key: "focus", title: "Thousand-Yard Starer", icon: "🗿", value: (s) => -s.spread, typical: -0.2, range: 0.08,
    why: (s) => `Eyes parked in a ${pct(Math.max(0.03, Math.min(1, s.spread * 2)))}-wide patch and refused to leave. Blink twice if you need help` },
  { key: "wander", title: "Caffeinated Hummingbird", icon: "🐦", value: (s) => s.speed, typical: 0.35, range: 0.25,
    why: (s) => `Eyes covered ${s.speed.toFixed(1)} photo-widths per second. Saw everything, absorbed nothing` },
  { key: "edges", title: "Background Character Enthusiast", icon: "🕵️", value: (s) => s.edges, typical: 0.25, range: 0.15,
    why: (s) => `${pct(s.edges)} of the time on the edges. Ignored the subject, studied the furniture` },
  { key: "center", title: "Aggressively Normal", icon: "😐", value: (s) => s.center, typical: 0.3, range: 0.2,
    why: (s) => `${pct(s.center)} of looks went dead center, exactly where the photographer wanted. A model citizen` },
  { key: "off", title: "Checked Their Phone", icon: "📱", value: (s) => s.off, typical: 0.1, range: 0.12,
    ok: (s) => s.off > 0.08,
    why: (s) => `Looked away ${pct(s.off)} of the time. We saw that. The camera saw that` },
  { key: "top", title: "Forehead Inspector", icon: "🧐", value: (s) => s.top, typical: 0.33, range: 0.15,
    why: (s) => `${pct(s.top)} of looks went to the top third. Hairlines everywhere are nervous` },
  { key: "bottom", title: "Shoe Critic", icon: "👟", value: (s) => s.bottom, typical: 0.33, range: 0.15,
    why: (s) => `${pct(s.bottom)} of looks went to the bottom third. Judging the footwear, silently` },
  { key: "lone", title: "Watching a Different Movie", icon: "🛸", value: (s) => s.apart, typical: 0.25, range: 0.1,
    ok: (s) => s.apart !== null,
    why: (s) => `Usually ${pct(s.apart)} of a photo away from where everyone else was looking` },
  { key: "hive", title: "Certified Sheep", icon: "🐑", value: (s) => -s.apart, typical: -0.25, range: 0.1,
    ok: (s) => s.apart !== null,
    why: (s) => `Stayed within ${pct(s.apart)} of the herd at all times. Baa` },
];

/** One award per viewer, each matched to what stood out most in how they looked. */
export function computeAwards(viewers) {
  const apart = distanceFromGroup(viewers);
  const shadow = shadows(viewers);
  const stats = viewers.map((v, i) => ({ ...viewerStats(v), apart: apart[i], shadow: shadow[i] }));
  const pairs = [];
  for (const award of AWARDS) {
    const eligible = stats.map((s) => s.looks >= 10 && (award.ok ? award.ok(s) : true));
    const values = stats.map((s) => award.value(s));
    const pool = values.filter((_, i) => eligible[i]);
    const avg = mean(pool);
    const sd = Math.sqrt(mean(pool.map((v) => (v - avg) ** 2))) || 0;
    stats.forEach((s, i) => {
      if (!eligible[i]) return;
      const unusual = Math.max(-3, Math.min(3, (values[i] - award.typical) / award.range));
      const versusParty = pool.length >= 2 && sd > 0 ? Math.max(-2, Math.min(2, (values[i] - avg) / sd)) : 0;
      // Things people did on purpose make better awards than where their eyes happened to rest.
      pairs.push({ i, award, score: unusual + versusParty + (award.action ? 3 : 0) });
    });
  }
  pairs.sort((a, b) => b.score - a.score);
  const result = new Array(viewers.length).fill(null);
  const taken = new Set();
  for (const { i, award } of pairs) {
    if (result[i] || taken.has(award.key)) continue;
    taken.add(award.key);
    const title = typeof award.title === "function" ? award.title(stats[i]) : award.title;
    result[i] = { title, icon: award.icon, why: award.why(stats[i]) };
  }
  return viewers.map((v, i) => ({
    id: v.id, name: v.name, color: v.color, rolls: stats[i].rolls, looks: stats[i].looks,
    award: result[i] ?? { title: "Witness Protection", icon: "👻", why: "Barely looked at anything. Were they even here?" },
  }));
}

/** Awards for the photos themselves. */
export function computePhotoAwards(viewers, photoCount) {
  const per = Array.from({ length: photoCount }, () => ({ looks: 0, rolls: 0, reactions: 0, means: [] }));
  for (const v of viewers) {
    const sums = per.map(() => ({ x: 0, y: 0, n: 0 }));
    for (const s of v.samples) {
      const p = per[s[1]];
      if (!p) continue;
      if (s[4] === 1) p.rolls++;
      if (s[4] >= 10) p.reactions++;
      if (s[4] === 2) continue;
      p.looks++;
      sums[s[1]].x += s[2]; sums[s[1]].y += s[3]; sums[s[1]].n++;
    }
    sums.forEach((m, i) => { if (m.n >= 5) per[i].means.push([m.x / m.n, m.y / m.n]); });
  }
  const total = per.reduce((a, p) => a + p.looks, 0);
  const seen = per.map((p, i) => ({ ...p, i })).filter((p) => p.looks > 0);
  if (!total || !seen.length) return [];
  const top = (fn) => seen.reduce((a, b) => (fn(b) > fn(a) ? b : a));
  const out = [];
  const name = (p) => `Photo ${p.i + 1}`;
  if (seen.length >= 2) {
    const magnet = top((p) => p.looks);
    out.push({ icon: "🧲", title: "Crowd Magnet", text: `${name(magnet)} soaked up ${pct(magnet.looks / total)} of all the staring.` });
    const skipped = top((p) => -p.looks);
    if (skipped.i !== magnet.i) out.push({ icon: "💨", title: "Blink and You Missed It", text: `${name(skipped)} got ${pct(skipped.looks / total)} of the attention. Harsh.` });
  }
  const eyeRoller = top((p) => p.rolls);
  if (eyeRoller.rolls) out.push({ icon: "🙄", title: "Most Ridiculous", text: `${name(eyeRoller)} earned ${eyeRoller.rolls} eye roll${eyeRoller.rolls === 1 ? "" : "s"}.` });
  const hype = top((p) => p.reactions);
  if (hype.reactions) out.push({ icon: "🎉", title: "Crowd Favorite", text: `${name(hype)} set off ${hype.reactions} reaction${hype.reactions === 1 ? "" : "s"}.` });
  const split = (p) => {
    if (p.means.length < 2) return 0;
    let d = 0, n = 0;
    for (let a = 0; a < p.means.length; a++) for (let b = a + 1; b < p.means.length; b++) { d += Math.hypot(p.means[a][0] - p.means[b][0], p.means[a][1] - p.means[b][1]); n++; }
    return d / n / 1000;
  };
  const divisive = top(split);
  if (split(divisive) > 0.12) out.push({ icon: "⚔️", title: "Most Divisive", text: `On ${name(divisive).toLowerCase()} nobody could agree where to look. People were ${pct(split(divisive))} of the photo apart.` });
  return out;
}

/** For each photo: where the party stared most, and how much of the looking went there. */
export function computeHighlights(viewers, photoCount) {
  const out = [];
  for (let p = 0; p < photoCount; p++) {
    const cells = new Array(9).fill(0);
    let total = 0, rolls = 0;
    for (const v of viewers) {
      for (const s of v.samples) {
        if (s[1] !== p) continue;
        if (s[4] === 1) rolls++;
        if (s[4] === 2) continue;
        cells[Math.min(2, Math.floor(s[3] / 334)) * 3 + Math.min(2, Math.floor(s[2] / 334))]++;
        total++;
      }
    }
    if (!total) { out.push(null); continue; }
    const best = cells.indexOf(Math.max(...cells));
    out.push({ photo: p, spot: CELL_NAMES[best], share: cells[best] / total, looks: total, rolls });
  }
  return out;
}

/**
 * Squeezes the quiet gaps out of one photo's samples so a replay has no dead air.
 * Returns { duration, tracks: [{ viewer index, points: [[replay ms, x, y, flag]] }] }.
 */
export function buildTimeline(viewers, photo) {
  const times = [];
  for (const v of viewers) for (const s of v.samples) if (s[1] === photo) times.push(s[0]);
  times.sort((a, b) => a - b);
  if (!times.length) return { duration: 0, tracks: [] };
  const breaks = [];
  let squeezed = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > 2000) { squeezed += gap - 600; breaks.push([times[i], squeezed]); }
  }
  const toReplay = (t) => {
    let cut = 0;
    for (const [at, total] of breaks) { if (t >= at) cut = total; else break; }
    return t - times[0] - cut;
  };
  const tracks = viewers.map((v, index) => ({
    index,
    points: v.samples.filter((s) => s[1] === photo).map((s) => [toReplay(s[0]), s[2], s[3], s[4]]),
  })).filter((t) => t.points.length);
  return { duration: toReplay(times[times.length - 1]), tracks };
}
