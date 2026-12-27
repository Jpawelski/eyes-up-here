// Runs the API against an in-memory store. `node test/api.test.mjs`
import assert from "node:assert/strict";

const data = new Map();
globalThis.__EUH_TEST_STORE__ = {
  async get(key, { type } = {}) {
    if (!data.has(key)) return null;
    const v = data.get(key).value;
    return type === "json" ? JSON.parse(v) : v;
  },
  async getWithMetadata(key) {
    return data.has(key) ? { data: data.get(key).value, metadata: data.get(key).metadata } : null;
  },
  async set(key, value, opts = {}) { data.set(key, { value, metadata: opts.metadata ?? {} }); },
  async setJSON(key, value) { data.set(key, { value: JSON.stringify(value), metadata: {} }); },
  async delete(key) { data.delete(key); },
  async list({ prefix }) { return { blobs: [...data.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
};
const { default: api } = await import("../netlify/functions/api.mjs");
const call = async (method, path, { body, headers = {}, raw } = {}) => {
  const res = await api(new Request("https://x.test" + path, {
    method, headers: raw ? headers : { "content-type": "application/json", ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  }));
  const type = res.headers.get("content-type");
  return { status: res.status, body: type.includes("json") ? await res.json() : await res.arrayBuffer(), type };
};

const made = await call("POST", "/api/party", { body: { title: "Test <b>night</b>", host: "Joe" } });
assert.equal(made.status, 201);
const { id, hostKey } = made.body;
assert.match(id, /^[2-9a-z]{10}$/);
assert.equal(made.body.title, "Test bnight/b");

assert.equal((await call("GET", "/api/party/zzzzzzzzzz")).status, 404);
const guestView = await call("GET", `/api/party/${id}`);
assert.equal(guestView.body.isHost, false);
assert.equal(guestView.body.hostHash, undefined);
assert.equal((await call("GET", `/api/party/${id}`, { headers: { "x-host-key": hostKey } })).body.isHost, true);

const jpeg = new Uint8Array([255, 216, 255, 1, 2, 3]);
const denied = await call("POST", `/api/party/${id}/photo?caption=hi`, { raw: jpeg, headers: { "content-type": "image/jpeg" } });
assert.equal(denied.status, 403);
const up = await call("POST", `/api/party/${id}/photo?caption=Duck%20pond&w=800&h=600`, { raw: jpeg, headers: { "content-type": "image/jpeg", "x-host-key": hostKey } });
assert.equal(up.status, 201);
assert.equal(up.body.photo.caption, "Duck pond");
await call("POST", `/api/party/${id}/photo`, { raw: jpeg, headers: { "content-type": "image/jpeg", "x-host-key": hostKey } });
assert.equal((await call("POST", `/api/party/${id}/photo`, { raw: "x", headers: { "content-type": "text/html", "x-host-key": hostKey } })).status, 415);
const pic = await call("GET", `/api/photo/${id}/${up.body.photo.id}`);
assert.equal(pic.type, "image/jpeg");
assert.equal(pic.body.byteLength, 6);

const hostBeat = await call("POST", `/api/party/${id}/beat`, { body: { v: "hosthost", name: "Joe", mode: "eyes", x: 100, y: 200, on: 1, idx: 1, rolls: 0, hostKey } });
assert.equal(hostBeat.body.you.host, true);
assert.equal(hostBeat.body.idx, 1);
const guestBeat = await call("POST", `/api/party/${id}/beat`, { body: { v: "guest222", name: "Alex", mode: "pointer", x: 5000, y: -3, on: 1, idx: 0, rolls: 2 } });
assert.equal(guestBeat.body.you.host, false);
assert.equal(guestBeat.body.idx, 1, "guests cannot move the photo");
assert.equal(guestBeat.body.hostHere, true);
assert.equal(guestBeat.body.viewers.length, 2);
const alex = guestBeat.body.viewers.find((v) => v.id === "guest222");
assert.deepEqual([alex.x, alex.y, alex.rolls], [1000, 0, 2]);
assert.notEqual(alex.color, guestBeat.body.viewers.find((v) => v.id === "hosthost").color);
const fake = await call("POST", `/api/party/${id}/beat`, { body: { v: "guest333", name: "Mallory", idx: 0, hostKey: "wrong" } });
assert.equal(fake.body.you.host, false);

// Emoji reactions and the hidden-spot game
const spotBeat = (extra = {}) => call("POST", `/api/party/${id}/beat`, { body: { v: "hosthost", name: "Joe", idx: 1, hostKey, spot: { x: 250, y: 750, n: 42 }, ...extra } });
assert.deepEqual((await spotBeat()).body.spot.by, null);
const notHost = await call("POST", `/api/party/${id}/beat`, { body: { v: "guest333", name: "Mallory", spot: { x: 1, y: 1, n: 99 }, found: 7 } });
assert.equal(notHost.body.spot.n, 42, "guests cannot move the spot or win a round that isn't running");
assert.equal(notHost.body.spot.by, null);
const found = await call("POST", `/api/party/${id}/beat`, { body: { v: "guest222", name: "Alex", found: 42, fx: [3, 5], finds: 1 } });
assert.equal(found.body.spot.by.name, "Alex");
assert.deepEqual(found.body.viewers.find((v) => v.id === "guest222").fx, [3, 5]);
const late = await call("POST", `/api/party/${id}/beat`, { body: { v: "guest333", name: "Mallory", found: 42 } });
assert.equal(late.body.spot.by.name, "Alex", "first finder keeps the win");
assert.equal((await spotBeat()).body.spot.by.name, "Alex", "host repeating the spot keeps the winner");
assert.equal((await call("POST", `/api/party/${id}/beat`, { body: { v: "hosthost", name: "Joe", idx: 1, hostKey } })).body.spot, null);

await call("POST", `/api/party/${id}/rec`, { body: { v: "guest222", name: "Alex", color: 1, mode: "pointer", samples: [[100, 0, 500, 500, 0], [200, 0, 510, 505, 12], "junk"] } });
const more = await call("POST", `/api/party/${id}/rec`, { body: { v: "guest222", name: "Alex", color: 1, samples: [[300, 1, 1, 2, 0]] } });
assert.equal(more.body.total, 3);
const rp = await call("GET", `/api/party/${id}/replay`);
assert.equal(rp.body.viewers.length, 1);
assert.equal(rp.body.viewers[0].samples.length, 3);
assert.equal(rp.body.viewers[0].samples[1][4], 12);
assert.equal(rp.body.party.photos.length, 2);

const del = await call("DELETE", `/api/party/${id}/photo/${up.body.photo.id}`, { headers: { "x-host-key": hostKey } });
assert.equal(del.body.photos.length, 1);
assert.equal((await call("GET", `/api/photo/${id}/${up.body.photo.id}`)).status, 404);
console.log("API tests passed");
