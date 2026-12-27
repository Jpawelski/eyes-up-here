import assert from "node:assert/strict";
import { computeAwards, computeHighlights, computePhotoAwards, buildTimeline } from "../public/awards.js";
const run = (fn, n = 200) => Array.from({ length: n }, (_, i) => fn(i));
const viewers = [
  { id: "a", name: "Roller", color: 0, samples: run((i) => [i * 120, 0, 400 + (i % 9) * 40, 400 + (i % 5) * 50, i % 25 === 0 ? 1 : 0]) },
  { id: "b", name: "Starer", color: 1, samples: run((i) => [i * 120, 0, 220 + (i % 3), 500 + (i % 2), 0]) },
  { id: "c", name: "Drifter", color: 2, samples: run((i) => [i * 120, 0, (i * 137) % 1000, (i * 71) % 1000, 0]) },
  { id: "d", name: "Ghost", color: 3, samples: [[0, 0, 500, 500, 0]] },
];
const awards = computeAwards(viewers);
console.log(awards.map((a) => `${a.name}: ${a.award.title} (${a.award.why})`).join("\n"));
assert.equal(awards[0].award.title, "CEO of Eye Rolls");
assert.equal(awards[1].award.title, "Thousand-Yard Starer");
assert.equal(awards[3].award.title, "Witness Protection");
assert.equal(new Set(awards.map((a) => a.award.title)).size, 4);
const hl = computeHighlights(viewers, 2);
assert.equal(hl[1], null);
assert.ok(hl[0].share > 0.2);
const solo = computeAwards([viewers[2]]);
assert.notEqual(solo[0].award.title, "Witness Protection");
const tl = buildTimeline([{ samples: [[1000, 0, 1, 1, 0], [1100, 0, 2, 2, 0], [20000, 0, 3, 3, 0], [500, 1, 9, 9, 0]] }], 0);
assert.equal(tl.duration, 700);
assert.equal(tl.tracks[0].points.length, 3);
// Someone who trails another viewer, fires reactions, and finds spots
const leader = { id: "l", name: "Leader", color: 0, samples: run((i) => [i * 500, i % 2, 100 + ((i * 53) % 800), 100 + ((i * 31) % 800), 0]) };
const copycat = { id: "f", name: "Copycat", color: 1, samples: leader.samples.map((s) => [s[0] + 40, s[1], s[2] + 15, s[3] - 10, 0]) };
const loud = { id: "e", name: "Loud", color: 2, samples: run((i) => [i * 500, 0, 500, 300 + (i % 4) * 100, i % 20 === 0 ? 12 : 0]) };
const hound = { id: "h", name: "Hound", color: 3, samples: run((i) => [i * 500, 1, (i * 211) % 1000, 250 + ((i * 97) % 500), i === 50 || i === 90 ? 3 : 0]) };
const party = computeAwards([leader, copycat, loud, hound]);
console.log(party.map((a) => `${a.name}: ${a.award.title} (${a.award.why})`).join("\n"));
assert.ok(party[0].award.title === "Copycat's Shadow" || party[1].award.title === "Leader's Shadow");
assert.equal(party[2].award.title, "Emoji Cannon");
assert.equal(party[3].award.title, "Bloodhound");
const photoAwards = computePhotoAwards([leader, copycat, loud, hound], 3);
console.log(photoAwards.map((a) => `${a.title}: ${a.text}`).join("\n"));
assert.ok(photoAwards.some((a) => a.title === "Crowd Magnet"));
assert.ok(photoAwards.some((a) => a.title === "Crowd Favorite"));
assert.deepEqual(computePhotoAwards([], 3), []);
console.log("Awards tests passed");
