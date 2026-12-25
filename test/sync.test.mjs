import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { openPage } from "./page.mjs";
import { startWorker } from "./worker.mjs";

const PATH = "/api/kv/mexico_state";
const MEXICO = new URL("../../../Github/kasidit_mexico/frontend/src/lib/", import.meta.url);
let w, token, headers, pages;
beforeEach(async () => {
  w = await startWorker();
  token = await w.token();
  headers = { Authorization: "Bearer " + token };
  pages = [];
});
afterEach(() => {
  pages.forEach((p) => p.close());
  return w.stop();
});

const load = async () => (await (await w.fetch(PATH, { headers })).json()).value;
/** Any copy that is still open in the old version: replaces the record, names no version. */
const save = async (value) => assert.equal((await w.fetch(PATH, { method: "PUT", headers, body: JSON.stringify(value) })).status, 200);
const TRIP = { countA: 3, costA: 600, countB: 0, costB: 250, months: 24, freeCash: 0, goalThb: 0, rate: 1.82 };
const record = () => ({ v: 1, homes: [], items: [], logs: [{ id: "l1", name: "coffee" }], places: [{ id: "p1", name: "Museum", status: "want", note: "old" }], settings: { rate: 0.5, trip: TRIP } });

async function until(ok, what) {
  for (let i = 0; i < 300; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("never happened: " + what);
}
const synced = (p) => until(() => p.status() === "ซิงก์แล้ว" && !p.store.has("cdmx_pending_user-1"), "synced");

/** A page whose requests pass through `net`: set net.down, or net.beforePut to do something between its read and its save. */
function page(opts = {}) {
  const net = { down: false, puts: 0, beforePut: null };
  const p = openPage({
    token,
    ...opts,
    fetch: async (path, init) => {
      if (net.down) throw new TypeError("Failed to fetch");
      if (net.status) return new Response("broken", { status: net.status });
      if (init.method === "PUT") {
        net.puts++;
        const f = net.beforePut;
        net.beforePut = null;
        if (f) await f();
      }
      return w.fetch(path, init);
    },
  });
  pages.push(p);
  return Object.assign(p, { net });
}

test("a change saved between this page's read and its save is kept", async () => {
  await save(record());
  const p = page();
  await synced(p);
  p.net.beforePut = async () => {
    const r = await load();
    r.logs.push({ id: "l2", name: "taxi" });
    r.places[0].note = "new";
    r.settings.rate = 0.6;
    await save(r);
  };
  p.tick("Museum");
  p.trip({ months: 12 });
  await until(() => p.net.puts === 2, "second try");
  await synced(p);
  const now = await load();
  assert.deepEqual(now.logs.map((x) => x.id), ["l1", "l2"]);
  assert.deepEqual([now.places.length, now.places[0].status, now.places[0].note], [1, "been", "new"]);
  assert.deepEqual(now.settings, { rate: 0.6, trip: { ...TRIP, months: 12 } });
  await until(() => p.shown.places[0].note === "new", "the page shows the merged record");
});

test("the Mexico app and the trip planner save at the same moment", { skip: !existsSync(MEXICO) && "kasidit_mexico is not on this machine" }, async () => {
  const { createSync } = await import(new URL("sync.js", MEXICO));
  const { mergeMexico, makeBlank, normalize, upsert } = await import(new URL("model.js", MEXICO));
  await save(record());
  const p = page();
  const m = new Map();
  const app = createSync({
    url: PATH, storageKey: "x", initial: makeBlank(), merge: mergeMexico, getToken: async () => token, fetch: (...a) => w.fetch(...a),
    storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }, delay: 1e6, retry: 1e6,
  });
  await Promise.all([synced(p), app.sync(true)]);
  const both = async (id) => {
    app.update((s) => upsert(normalize(s), "logs", { id, name: id }));
    await app.sync();
  };
  p.net.beforePut = () => both("from-app"); // the app is first, the page has to try again
  p.tick("Museum");
  await until(() => p.net.puts === 2, "second try");
  await synced(p);
  p.trip({ countA: 5 }); // the page is first, the app has to try again
  await until(async () => (await load()).settings.trip.countA === 5, "trip saved");
  await both("from-app-2");
  const now = await load();
  assert.deepEqual(now.logs.map((x) => x.id).sort(), ["from-app", "from-app-2", "l1"]);
  assert.deepEqual([now.places[0].status, now.settings.trip.countA], ["been", 5]);
});

test("a first tick while the Mexico app imports the list adds the place once", { skip: !existsSync(MEXICO) && "kasidit_mexico is not on this machine" }, async () => {
  const { createSync } = await import(new URL("sync.js", MEXICO));
  const { mergeMexico, makeBlank, normalize } = await import(new URL("model.js", MEXICO));
  await save(record());
  const app = createSync({ url: PATH, initial: makeBlank(), merge: mergeMexico, getToken: async () => token, fetch: (...a) => w.fetch(...a), delay: 1e6, retry: 1e6 });
  const importList = async (...names) => {
    app.update((s) => ({ ...normalize(s), places: [...normalize(s).places, ...names.map((name) => ({ id: "app-" + name, name, status: "want" }))] }));
    await app.sync();
  };
  const p = page();
  await Promise.all([synced(p), app.sync(true)]);
  p.net.beforePut = () => importList("Park"); // the app is first
  p.tick("Park");
  await until(() => p.net.puts === 2, "second try");
  await synced(p);
  p.tick("Zoo"); // the page is first
  await synced(p);
  await importList("Zoo", "Tower");
  const now = await load();
  assert.deepEqual(now.places.map((x) => [x.name, x.status]).sort(), [["Museum", "want"], ["Park", "been"], ["Tower", "want"], ["Zoo", "been"]]);
});

test("two open pages change different places and different budget fields", async () => {
  await save(record());
  const [a, b] = [page(), page()];
  await Promise.all([synced(a), synced(b)]);
  a.tick("Park");
  a.trip({ countA: 7 });
  b.tick("Zoo");
  b.trip({ costB: 99 });
  await Promise.all([synced(a), synced(b)]);
  const now = await load();
  assert.deepEqual(now.places.map((x) => x.name).sort(), ["Museum", "Park", "Zoo"]);
  assert.deepEqual(now.settings.trip, { ...TRIP, countA: 7, costB: 99 });
});

test("nothing is written while the record cannot be read, then everything waiting is sent", async () => {
  await save(record());
  const store = new Map([["cdmx_migrated_user-1", "1"], ["cdmx_pending_user-1", JSON.stringify([{ type: "place", name: "Left over", area: "A", been: true, date: "2026-12-01" }])]]);
  const p = page({ store });
  p.net.status = 500;
  await until(() => p.status().startsWith("ออฟไลน์"), "a failed try");
  p.tick("Museum");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(p.net.puts, 0);
  assert.deepEqual(await load(), record());
  assert.equal(JSON.parse(store.get("cdmx_pending_user-1")).length, 2, "the edit of last time is still waiting too");
  p.net.status = 0;
  await synced(p);
  assert.deepEqual((await load()).places.map((x) => [x.name, x.status]), [["Museum", "been"], ["Left over", "been"]]);
});

test("a first read that failed is made up for when the connection is back", async () => {
  await save({ ...record(), settings: {} });
  const p = page({ local: { done: { Park: true }, state: { countA: 9 } } });
  p.net.down = true;
  await until(() => p.status().startsWith("โหลดไม่ได้"), "a failed read");
  p.net.down = false;
  p.fire("online");
  await until(async () => (await load()).settings.trip, "ticks made before sign-in are moved");
  const now = await load();
  assert.deepEqual([now.settings.trip, now.places.map((x) => x.name)], [{ ...TRIP, countA: 9 }, ["Museum", "Park"]]);
});

test("offline edits survive closing the page and go on top of what others saved", async () => {
  await save(record());
  const p = page();
  await synced(p);
  p.net.down = true;
  p.tick("Museum");
  p.trip({ months: 6 });
  p.trip({ countB: 2 });
  await until(() => p.status().startsWith("ออฟไลน์"), "a failed try");
  p.close();
  const r = await load();
  r.logs = [];
  r.settings.trip = { ...TRIP, countA: 1 };
  await save(r);
  await synced(page({ store: p.store }));
  const now = await load();
  assert.deepEqual([now.logs, now.places[0].status, now.settings.trip], [[], "been", { ...TRIP, countA: 1, months: 6, countB: 2 }]);
});

test("edits waiting for one account are never saved to another", async () => {
  const p = page();
  await synced(p);
  p.net.down = true;
  p.tick("Museum");
  await until(() => p.status().startsWith("ออฟไลน์"), "a failed try");
  p.net.down = false;
  p.signIn("user-2", await w.token(undefined, "user-2"));
  await until(() => p.store.has("cdmx_migrated_user-2") && !p.store.has("cdmx_pending_user-2"), "second account loaded");
  const rows = (await w.db.prepare("SELECT user_id, value FROM kv").all()).results;
  assert.ok(!rows.some((x) => x.user_id === "user-2" && x.value.includes("Museum")));
  assert.match(p.store.get("cdmx_pending_user-1"), /Museum/);
});

test("the Worker refuses a save based on an old version and still takes one without a version", async () => {
  const put = (body, rev) => w.fetch(PATH, { method: "PUT", headers: { ...headers, ...(rev ? { "x-base-rev": rev } : {}) }, body: JSON.stringify(body) });
  const { rev } = await (await put({ n: 1 }, "none")).json();
  assert.equal((await put({ n: 2 }, "none")).status, 409);
  assert.equal((await put({ n: 2 })).status, 200);
  const res = await put({ n: 3 }, rev);
  assert.equal(res.status, 409);
  const now = await res.json();
  assert.deepEqual(now.value, { n: 2 });
  assert.equal((await put({ n: 3 }, now.rev)).status, 200);
});
