// Netlify Function: sends GLP-1 quiz results to Systeme.io as tags.
// The API key lives in Netlify (Site settings > Environment variables > SYSTEME_API_KEY),
// never in the quiz page, so nobody can copy it from the browser.

const API = "https://api.systeme.io/api";

function headers() {
  return {
    "X-API-Key": process.env.SYSTEME_API_KEY,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

async function api(path, options = {}) {
  const res = await fetch(API + path, { ...options, headers: headers() });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) throw new Error(`Systeme ${options.method || "GET"} ${path} -> ${res.status}: ${text}`);
  return body;
}

// Find a contact by email, or create one if they reached the quiz without opting in.
async function findOrCreateContact(email, firstName) {
  const found = await api(`/contacts?email=${encodeURIComponent(email)}&limit=10`);
  const items = (found && found.items) || [];
  const match = items.find((c) => (c.email || "").toLowerCase() === email.toLowerCase());
  if (match) return match.id;

  const payload = { email };
  if (firstName) payload.fields = [{ slug: "first_name", value: firstName }];
  const created = await api("/contacts", { method: "POST", body: JSON.stringify(payload) });
  return created.id;
}

// Return the tag's id, creating the tag in Systeme the first time it is used.
async function getTagId(name) {
  let cursor = "";
  for (let page = 0; page < 20; page++) {
    const list = await api(`/tags?limit=100${cursor ? `&startingAfter=${cursor}` : ""}`);
    const items = (list && list.items) || [];
    const hit = items.find((t) => t.name === name);
    if (hit) return hit.id;
    if (!list.hasMore || items.length === 0) break;
    cursor = items[items.length - 1].id;
  }
  const created = await api("/tags", { method: "POST", body: JSON.stringify({ name }) });
  return created.id;
}

async function addTag(contactId, tagName) {
  const tagId = await getTagId(tagName);
  try {
    await api(`/contacts/${contactId}/tags`, { method: "POST", body: JSON.stringify({ tagId }) });
  } catch (e) {
    // Already tagged is fine; anything else is a real error.
    if (!/already|exists|422/i.test(e.message)) throw e;
  }
}

const slug = (s) =>
  String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

function poundsTag(lbs) {
  const n = Number(lbs);
  if (!Number.isFinite(n)) return null;
  if (n >= 40) return "quiz-lbs-40-plus";
  if (n >= 20) return "quiz-lbs-20-39";
  return "quiz-lbs-under-20";
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method not allowed" };
  if (!process.env.SYSTEME_API_KEY) return { statusCode: 500, body: "Missing SYSTEME_API_KEY" };

  let data;
  try { data = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, body: "Bad JSON" }; }

  const email = String(data.email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { statusCode: 400, body: "Valid email required" };

  const tags = ["quiz-completed"];
  if (data.pattern) tags.push(`quiz-pattern-${slug(data.pattern)}`);
  const lbs = poundsTag(data.lbsToLose);
  if (lbs) tags.push(lbs);
  if (data.ageRange) tags.push(`quiz-age-${slug(data.ageRange)}`);
  if (data.payOutOfPocket === true) tags.push("quiz-pays-out-of-pocket");

  try {
    const contactId = await findOrCreateContact(email, data.firstName);
    for (const t of tags) await addTag(contactId, t);
    return { statusCode: 200, body: JSON.stringify({ ok: true, tags }) };
  } catch (e) {
    console.error(e);
    return { statusCode: 502, body: JSON.stringify({ ok: false }) };
  }
};
