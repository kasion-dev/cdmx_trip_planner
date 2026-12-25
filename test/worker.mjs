// Runs src/index.js in workerd with a local, empty D1 database. Nothing leaves
// this machine: outbound requests are answered here.
import { build } from "esbuild";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";

const PROJECT = "kasion-dev";
export const OWNER = "owner@example.com";

// The tables belong to kasidit-money (its migrations/).
const SCHEMA = [
  "CREATE TABLE kv (user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')), email TEXT, PRIMARY KEY (user_id, key))",
];

export async function startWorker() {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/index.js", import.meta.url))],
    bundle: true,
    format: "esm",
    write: false,
    conditions: ["workerd", "worker", "browser"],
  });
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2026-11-01",
    d1Databases: { DB: "test-db" },
    bindings: { FIREBASE_PROJECT_ID: PROJECT, OWNER_EMAILS: OWNER },
    outboundService: (req) => (req.url.includes("securetoken@system") ? Response.json({ keys: [jwk] }) : new Response("offline", { status: 503 })),
  }));
  const db = await mf.getD1Database("DB");
  for (const sql of SCHEMA) await db.prepare(sql).run();
  const token = (email = OWNER, uid = "user-1") =>
    new SignJWT({ email, email_verified: true })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject(uid)
      .setIssuer("https://securetoken.google.com/" + PROJECT)
      .setAudience(PROJECT)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
  return { mf, db, token, fetch: (path, init) => mf.dispatchFetch("http://localhost" + path, init), stop: () => mf.dispose() };
}
