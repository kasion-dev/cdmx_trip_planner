import { createRemoteJWKSet, jwtVerify } from "jose";

// cdmx.kasion.dev — same API and D1 table (kasidit-money-db, kv) as
// mexico.kasion.dev. Signing in with the same Gmail gives the same Firebase
// uid, so visited places and the trip budget are one record ("mexico_state")
// shared by both sites.
const WRITABLE_KEYS = new Set(["mexico_state"]);
const READABLE_KEYS = new Set(["mexico_state"]);

const MAX_VALUE_BYTES = 768 * 1024;

const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

let jwks = null;
function getJwks() {
  if (!jwks) jwks = createRemoteJWKSet(new URL(FIREBASE_JWKS_URL));
  return jwks;
}

async function verifyFirebaseToken(request, env) {
  if (!env.FIREBASE_PROJECT_ID) return null;
  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getJwks(), {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
    });
    if (typeof payload.sub !== "string") return null;
    return {
      uid: payload.sub,
      email: typeof payload.email === "string" ? payload.email.toLowerCase() : "",
      emailVerified: payload.email_verified === true,
    };
  } catch {
    return null;
  }
}

// Same owner rule as money.kasion.dev (exact OWNER_EMAILS allowlist). This
// Worker never deletes rows.
function isOwner(auth, env) {
  // Exact, verified email from the OWNER_EMAILS secret (comma separated).
  // Unset secret = nobody is owner (fails closed, nothing is deleted).
  const allow = String(env.OWNER_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return auth.emailVerified === true && allow.includes(auth.email);
}

/** Version of a stored document: a hash of its text, so no extra column is needed. */
async function revOf(text) {
  if (text == null) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Saves only when the stored document is still the one the client started from
 * ("none" = the client saw no document). Returns false when another device or
 * app saved in between. The WHERE clause compares the full text, so nothing can
 * slip in between the read and the write.
 */
async function saveIfUnchanged(env, { uid, key, email, text, baseRev }) {
  if (baseRev === "none") {
    const res = await env.DB.prepare(
      "INSERT INTO kv (user_id, key, value, email, updated_at) VALUES (?, ?, ?, ?, datetime('now')) ON CONFLICT(user_id, key) DO NOTHING"
    )
      .bind(uid, key, text, email)
      .run();
    return res.meta.changes > 0;
  }
  const row = await env.DB.prepare("SELECT value FROM kv WHERE user_id = ? AND key = ?").bind(uid, key).first();
  if (!row || (await revOf(row.value)) !== baseRev) return false;
  const res = await env.DB.prepare(
    "UPDATE kv SET value = ?, email = ?, updated_at = datetime('now') WHERE user_id = ? AND key = ? AND value = ?"
  )
    .bind(text, email, uid, key, row.value)
    .run();
  return res.meta.changes > 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, authConfigured: Boolean(env.FIREBASE_PROJECT_ID) });
    }

    const match = url.pathname.match(/^\/api\/kv\/([\w-]+)$/);
    if (match) {
      const key = match[1];
      if (!READABLE_KEYS.has(key)) return new Response("not found", { status: 404 });

      const auth = await verifyFirebaseToken(request, env);
      if (!auth) return new Response("unauthorized", { status: 401 });
      const { uid, email } = auth;
      const owner = isOwner(auth, env);

      if (request.method === "GET") {
        if (!owner) return Response.json({ value: null, updatedAt: null, owner: false });
        const row = await env.DB.prepare("SELECT value, updated_at FROM kv WHERE user_id = ? AND key = ?")
          .bind(uid, key)
          .first();
        return Response.json({
          value: row ? JSON.parse(row.value) : null,
          updatedAt: row ? row.updated_at : null,
          rev: await revOf(row?.value),
          owner: true,
        });
      }

      if (request.method === "PUT") {
        if (!WRITABLE_KEYS.has(key)) return new Response("read only", { status: 405 });
        if (!owner) return Response.json({ ok: false, error: "not-owner" }, { status: 403 });
        const raw = await request.text();
        if (raw.length > MAX_VALUE_BYTES) return new Response("payload too large", { status: 413 });
        let value;
        try {
          value = JSON.parse(raw);
        } catch {
          return new Response("invalid json", { status: 400 });
        }
        const text = JSON.stringify(value);
        const baseRev = request.headers.get("x-base-rev");
        if (baseRev) {
          const saved = await saveIfUnchanged(env, { uid, key, email, text, baseRev });
          if (!saved) {
            const now = await env.DB.prepare("SELECT value FROM kv WHERE user_id = ? AND key = ?").bind(uid, key).first();
            return Response.json({ value: now ? JSON.parse(now.value) : null, rev: await revOf(now?.value) }, { status: 409 });
          }
        } else {
          // Clients that do not name a version (older copies still open, other sites): save as before.
          await env.DB.prepare(
            "INSERT INTO kv (user_id, key, value, email, updated_at) VALUES (?, ?, ?, ?, datetime('now')) " +
              "ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, email = excluded.email, updated_at = excluded.updated_at"
          )
            .bind(uid, key, text, email)
            .run();
        }
        return Response.json({ ok: true, rev: await revOf(text) });
      }

      return new Response("method not allowed", { status: 405 });
    }

    if (url.pathname.startsWith("/api/")) return new Response("not found", { status: 404 });

    return env.ASSETS.fetch(request);
  },
};
