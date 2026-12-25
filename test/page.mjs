// Runs the sync script of public/index.html as it is, without a browser: the
// Firebase imports, the page and localStorage are replaced by small stand-ins.
import { readFileSync } from "node:fs";

const PAGE = new URL("../public/index.html", import.meta.url);
const DEFAULTS = { countA: 3, costA: 600, countB: 0, costB: 250, months: 24, freeCash: 0, goalThb: 0, rate: 1.82 };

/** Opens the page for one signed-in account. `fetch(path, init)` reaches the Worker; `store` is this browser's localStorage. */
export function openPage({ token, fetch, store = new Map(), local = {}, html = readFileSync(PAGE, "utf8") }) {
  const code = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, "");
  const shown = { places: [], state: { ...DEFAULTS, ...local.state }, done: local.done || {} };
  const nodes = {};
  const node = (id) => (nodes[id] ||= { textContent: "", classList: { toggle() {} }, addEventListener() {} });
  const events = {};
  const on = (name, fn) => (events[name] = fn);
  const document = { getElementById: node, body: node("body"), addEventListener: on, visibilityState: "visible" };
  const window = {
    addEventListener: on,
    CDMX_APP: {
      getLocal: () => ({ done: shown.done, state: shown.state }),
      setRemote(places, trip) {
        shown.places = places;
        shown.state = { ...DEFAULTS, ...trip };
        shown.done = Object.fromEntries(places.filter((p) => p.status === "been").map((p) => [p.name, true]));
      },
    },
  };
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k) };
  const timers = new Set();
  const setTimer = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, Math.min(ms, 20)); timers.add(t); return t; }; // no need to wait 5 s
  class GoogleAuthProvider { setCustomParameters() {} }
  let signedIn;
  new Function("document", "window", "localStorage", "fetch", "setTimeout", "initializeApp", "getAuth", "GoogleAuthProvider", "onIdTokenChanged", "signInWithPopup", "signOut", code)(
    document, window, localStorage, fetch, setTimer, () => {}, () => {}, GoogleAuthProvider, (_, fn) => (signedIn = fn), () => {}, () => {},
  );
  const signIn = (uid, t) => signedIn({ uid, getIdToken: async () => t });
  signIn("user-1", token);
  return {
    shown,
    store,
    signIn,
    fire: (name) => events[name](),
    status: () => node("syncTxt").textContent,
    tick: (name, been = true) => window.CDMX_SYNC.place({ n: name, g: "A", m: name }, been),
    trip(v) { Object.assign(shown.state, v); window.CDMX_SYNC.trip(v); },
    close() { timers.forEach(clearTimeout); signedIn(null); },
  };
}
