import assert from "node:assert/strict";
import { fitGaze } from "../public/tracker.js";
// A made-up face whose measurements depend linearly on where it looks, plus noise.
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
const face = (x, y) => [0.3 * (x - 0.5) + rnd() * 0.01, 0.2 * (y - 0.5) + rnd() * 0.01, 0.05 * (x - 0.5) + rnd() * 0.005, 0.04 * (y - 0.5) + rnd() * 0.005, rnd() * 0.01, rnd() * 0.01];
const obs = [];
for (const tx of [0.08, 0.5, 0.92]) for (const ty of [0.12, 0.5, 0.88]) for (let i = 0; i < 15; i++) obs.push({ vec: face(tx, ty), tx, ty });
const model = fitGaze(obs);
const p = model.predict(face(0.7, 0.3));
console.log("fit error", model.error.toFixed(3), "predict", p.x.toFixed(2), p.y.toFixed(2));
assert.ok(model.error < 0.08);
assert.ok(Math.abs(p.x - 0.7) < 0.1 && Math.abs(p.y - 0.3) < 0.1);
console.log("Tracker tests passed");
