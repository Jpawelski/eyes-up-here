import assert from "node:assert/strict";
import { computeAwards, computeHighlights, buildTimeline } from "../public/awards.js";
const run = (fn, n = 200) => Array.from({ length: n }, (_, i) => fn(i));
const viewers = [
  { id: "a", name: "Roller", color: 0, samples: run((i) => [i * 120, 0, 400 + (i % 9) * 40, 400 + (i % 5) * 50, i % 25 === 0 ? 1 : 0]) },
  { id: "b", name: "Starer", color: 1, samples: run((i) => [i * 120, 0, 450 + (i % 3), 480 + (i % 2), 0]) },
  { id: "c", name: "Drifter", color: 2, samples: run((i) => [i * 120, 0, (i * 137) % 1000, (i * 71) % 1000, 0]) },
  { id: "d", name: "Ghost", color: 3, samples: [[0, 0, 500, 500, 0]] },
];
const awards = computeAwards(viewers);
console.log(awards.map((a) => `${a.name}: ${a.award.title} (${a.award.why})`).join("\n"));
assert.equal(awards[0].award.title, "CEO of Eye Rolls");
assert.equal(awards[1].award.title, "Laser Focus");
assert.equal(awards[3].award.title, "Mystery Guest");
assert.equal(new Set(awards.map((a) => a.award.title)).size, 4);
const hl = computeHighlights(viewers, 2);
assert.equal(hl[1], null);
assert.ok(hl[0].share > 0.2);
const solo = computeAwards([viewers[2]]);
assert.notEqual(solo[0].award.title, "Mystery Guest");
const tl = buildTimeline([{ samples: [[1000, 0, 1, 1, 0], [1100, 0, 2, 2, 0], [20000, 0, 3, 3, 0], [500, 1, 9, 9, 0]] }], 0);
assert.equal(tl.duration, 700);
assert.equal(tl.tracks[0].points.length, 3);
console.log("Awards tests passed");
