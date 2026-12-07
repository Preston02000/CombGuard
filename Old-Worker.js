// CombGuard API (Cloudflare Worker) — with team accounts
// Needs: D1 binding "DB", secrets "DEVICE_KEY" and "SIGNUP_CODE".
//
// Device:
//   POST /readings                 ESP32 sends a reading (Authorization: Bearer <DEVICE_KEY>)
// Accounts (team only, sign-up needs the invite code):
//   POST /auth/signup  {name, email, password, code}
//   POST /auth/login   {email, password}
//   POST /auth/logout
//   GET  /auth/me
// Data (must be logged in):
//   GET /hives   GET /latest[?hive=]   GET /history?hive=&hours=

const ALLOWED_ORIGINS = ["https://combguard.com", "https://www.combguard.com"];
const COOKIE = "cg_session";
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100000;

const FIELDS = [
  "brood_temp_c", "inside_temp_c", "inside_rh", "co2_ppm",
  "outside_temp_c", "outside_rh", "pressure_hpa", "weight_kg",
  "sound_level", "battery_v", "wifi_rssi",
];

// ---------- helpers ----------
function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const h = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Credentials"] = "true";
  }
  return h;
}
function json(request, data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(request), ...extra },
  });
}
function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const enc = new TextEncoder();
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function hashPassword(password, saltB64) {
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  return { hash: toB64(bits), salt: toB64(salt) };
}
async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
function getCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
function sessionCookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/; Domain=combguard.com; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
async function currentUser(request, env) {
  const token = getCookie(request, COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256Hex(token), new Date().toISOString()).first();
  return row || null;
}
async function startSession(env, userId) {
  const token = toB64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" }[c]));
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256Hex(token), userId, expires).run();
  return token;
}
async function readJSON(request) {
  try { return await request.json(); } catch { return null; }
}

// ---------- router ----------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders(request) });

    try {
      if (path === "/" && request.method === "GET") return json(request, { status: "online", service: "CombGuard API" });
      if (path === "/readings" && request.method === "POST") return await addReading(request, env);

      if (path === "/auth/signup" && request.method === "POST") return await signup(request, env);
      if (path === "/auth/login" && request.method === "POST") return await login(request, env);
      if (path === "/auth/logout" && request.method === "POST") return await logout(request, env);
      if (path === "/auth/me" && request.method === "GET") {
        const user = await currentUser(request, env);
        return user ? json(request, { user: { name: user.name, email: user.email } }) : json(request, { error: "Not logged in" }, 401);
      }

      // Everything below needs a logged-in team member
      if (["/hives", "/latest", "/history"].includes(path) && request.method === "GET") {
        const user = await currentUser(request, env);
        if (!user) return json(request, { error: "Not logged in" }, 401);
        if (path === "/hives") {
          const { results } = await env.DB.prepare("SELECT id, name, location FROM hives ORDER BY id").all();
          return json(request, results);
        }
        if (path === "/latest") return await latest(request, url, env);
        return await history(request, url, env);
      }

      return json(request, { error: "Not found" }, 404);
    } catch (err) {
      console.log("API error:", err.message);
      return json(request, { error: "Server error" }, 500);
    }
  },
};

// ---------- accounts ----------
async function signup(request, env) {
  const b = await readJSON(request);
  if (!b) return json(request, { error: "Body must be JSON" }, 400);
  const name = String(b.name || "").trim().slice(0, 60);
  const email = String(b.email || "").trim().toLowerCase();
  const password = String(b.password || "");
  if (!env.SIGNUP_CODE || !safeEqual(String(b.code || ""), env.SIGNUP_CODE)) return json(request, { error: "That invite code isn't right." }, 403);
  if (!name) return json(request, { error: "Please enter your name." }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(request, { error: "Please enter a valid email." }, 400);
  if (password.length < 10) return json(request, { error: "Use at least 10 characters for your password." }, 400);

  const exists = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (exists) return json(request, { error: "An account with that email already exists." }, 409);

  const { hash, salt } = await hashPassword(password);
  const res = await env.DB.prepare("INSERT INTO users (name, email, pass_hash, salt) VALUES (?, ?, ?, ?)")
    .bind(name, email, hash, salt).run();
  const token = await startSession(env, res.meta.last_row_id);
  return json(request, { user: { name, email } }, 201, { "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400) });
}

async function login(request, env) {
  const b = await readJSON(request);
  if (!b) return json(request, { error: "Body must be JSON" }, 400);
  const email = String(b.email || "").trim().toLowerCase();
  const password = String(b.password || "");

  // Slow down guessing: 5 failed tries locks that email for 15 minutes
  const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const tries = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE email = ? AND at > ?").bind(email, since).first();
  if (tries && tries.n >= 5) return json(request, { error: "Too many tries. Wait 15 minutes and try again." }, 429);

  const user = await env.DB.prepare("SELECT id, name, email, pass_hash, salt FROM users WHERE email = ?").bind(email).first();
  const check = await hashPassword(password, user ? user.salt : undefined);
  if (!user || !safeEqual(check.hash, user.pass_hash)) {
    await env.DB.prepare("INSERT INTO login_failures (email, at) VALUES (?, ?)").bind(email, new Date().toISOString()).run();
    return json(request, { error: "Email or password is incorrect." }, 401);
  }
  await env.DB.prepare("DELETE FROM login_failures WHERE email = ?").bind(email).run();
  const token = await startSession(env, user.id);
  return json(request, { user: { name: user.name, email: user.email } }, 200, { "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400) });
}

async function logout(request, env) {
  const token = getCookie(request, COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return json(request, { ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
}

// ---------- device ----------
async function addReading(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!env.DEVICE_KEY || !safeEqual(auth, `Bearer ${env.DEVICE_KEY}`)) return json(request, { error: "Unauthorized" }, 401);
  const body = await readJSON(request);
  if (!body) return json(request, { error: "Body must be JSON" }, 400);

  const hiveId = String(body.hive_id || "");
  const hive = await env.DB.prepare("SELECT id FROM hives WHERE id = ?").bind(hiveId).first();
  if (!hive) return json(request, { error: "Unknown hive_id" }, 400);

  let recordedAt = new Date().toISOString();
  if (body.recorded_at) {
    const d = new Date(body.recorded_at);
    if (isNaN(d)) return json(request, { error: "Bad recorded_at" }, 400);
    recordedAt = d.toISOString();
  }
  const values = {};
  for (const f of FIELDS) values[f] = num(body[f]);
  let broodTemps = null;
  if (Array.isArray(body.brood_temps)) {
    const temps = body.brood_temps.map(num).filter((t) => t !== null);
    broodTemps = JSON.stringify(temps);
    if (values.brood_temp_c === null && temps.length > 0) {
      values.brood_temp_c = Math.round((temps.reduce((a, b) => a + b, 0) / temps.length) * 100) / 100;
    }
  }
  if (values.co2_ppm !== null) values.co2_ppm = Math.round(values.co2_ppm);
  if (values.wifi_rssi !== null) values.wifi_rssi = Math.round(values.wifi_rssi);

  const cols = ["hive_id", "recorded_at", "brood_temps", ...FIELDS];
  const sql = `INSERT INTO readings (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  const result = await env.DB.prepare(sql).bind(hiveId, recordedAt, broodTemps, ...FIELDS.map((f) => values[f])).run();
  return json(request, { ok: true, id: result.meta.last_row_id, recorded_at: recordedAt }, 201);
}

// ---------- data ----------
async function latest(request, url, env) {
  const hiveId = url.searchParams.get("hive");
  if (hiveId) {
    const row = await env.DB.prepare("SELECT * FROM readings WHERE hive_id = ? ORDER BY recorded_at DESC LIMIT 1").bind(hiveId).first();
    return row ? json(request, row) : json(request, { error: "No readings yet" }, 404);
  }
  const { results } = await env.DB.prepare(
    `SELECT r.* FROM readings r
     JOIN (SELECT hive_id, MAX(recorded_at) AS t FROM readings GROUP BY hive_id) m
       ON r.hive_id = m.hive_id AND r.recorded_at = m.t ORDER BY r.hive_id`
  ).all();
  return json(request, results);
}
async function history(request, url, env) {
  const hiveId = url.searchParams.get("hive");
  if (!hiveId) return json(request, { error: "Add ?hive=hive-1" }, 400);
  const hours = Math.min(Math.max(Number(url.searchParams.get("hours")) || 24, 1), 720);
  const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT * FROM readings WHERE hive_id = ? AND recorded_at >= ? ORDER BY recorded_at ASC LIMIT 5000"
  ).bind(hiveId, since).all();
  return json(request, { hive_id: hiveId, hours, count: results.length, readings: results });
}
