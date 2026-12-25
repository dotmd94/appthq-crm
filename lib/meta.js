const crypto = require("crypto");

const GRAPH_VERSION = (process.env.META_GRAPH_VERSION || "v25.0").trim();
const GRAPH_BASE = (process.env.META_GRAPH_BASE || "https://graph.facebook.com").replace(/\/$/, "");

const EXACT_FIELDS = {
  full_name: "buyer_name",
  name: "buyer_name",
  buyer_name: "buyer_name",
  your_name: "buyer_name",
  email: "email",
  email_address: "email",
  work_email: "email",
  phone_number: "phone",
  phone: "phone",
  mobile: "phone",
  mobile_number: "phone",
  work_phone_number: "phone",
  preferred_location: "preferred_location",
  location: "preferred_location",
  suburb: "preferred_location",
  city: "preferred_location",
  preferred_suburb: "preferred_location",
  area: "preferred_location",
  buyer_budget: "buyer_budget",
  budget: "buyer_budget",
  price_range: "buyer_budget",
  purchase_budget: "buyer_budget",
  property_type: "property_type",
  property: "property_type",
  finance_position: "finance_position",
  finance: "finance_position",
  finance_status: "finance_position",
  pre_approval: "finance_position",
  preapproval: "finance_position",
  buying_timeframe: "buying_timeframe",
  timeframe: "buying_timeframe",
  timing: "buying_timeframe",
  purchase_timeframe: "buying_timeframe",
};

function metaConfig() {
  const verifyToken = (process.env.META_VERIFY_TOKEN || "").trim();
  const pageAccessToken = (process.env.META_PAGE_ACCESS_TOKEN || "").trim();
  const appSecret = (process.env.META_APP_SECRET || "").trim();
  const pageId = (process.env.META_PAGE_ID || "").trim();
  return {
    verifyToken,
    pageAccessToken,
    appSecret,
    pageId,
    ready: Boolean(verifyToken && pageAccessToken && appSecret),
  };
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyChallenge(query, verifyToken) {
  const mode = query["hub.mode"] || query.hub_mode;
  const token = query["hub.verify_token"] || query.hub_verify_token;
  const challenge = query["hub.challenge"] || query.hub_challenge;
  if (!verifyToken || mode !== "subscribe" || !challenge) return null;
  if (!safeEqual(token, verifyToken)) return null;
  return String(challenge);
}

function verifySignature(rawBody, header, appSecret) {
  if (!appSecret || !header || !rawBody) return false;
  const expected = `sha256=${crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
  return safeEqual(header, expected);
}

function normalizeKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function fieldValue(entry) {
  const values = Array.isArray(entry?.values) ? entry.values : [];
  return values.map((value) => String(value || "").trim()).filter(Boolean).join(", ");
}

function keywordField(key) {
  if (key.includes("email")) return "email";
  if (key.includes("phone") || key.includes("mobile")) return "phone";
  if (key.includes("budget") || key.includes("price")) return "buyer_budget";
  if (key.includes("timeframe") || key.includes("looking_to_buy") || key.includes("when_buy")) return "buying_timeframe";
  if (key.includes("finance") || key.includes("pre_approv") || key.includes("preapprov")) return "finance_position";
  if (key.includes("property")) return "property_type";
  if (key.includes("suburb") || key.includes("location") || key.includes("area") || key === "city") return "preferred_location";
  if (key.includes("full_name") || key === "name") return "buyer_name";
  return null;
}

function mapLeadFields(fieldData = []) {
  const mapped = {
    buyer_name: "",
    email: "",
    phone: "",
    preferred_location: "",
    buyer_budget: "",
    property_type: "",
    finance_position: "",
    buying_timeframe: "",
  };
  const extras = [];
  let firstName = "";
  let lastName = "";

  for (const entry of fieldData) {
    const key = normalizeKey(entry?.name);
    const value = fieldValue(entry);
    if (!key || !value) continue;
    if (key === "first_name") {
      firstName = value;
      continue;
    }
    if (key === "last_name") {
      lastName = value;
      continue;
    }
    const target = EXACT_FIELDS[key] || keywordField(key);
    if (target && !mapped[target]) {
      mapped[target] = value;
    } else {
      extras.push(`${entry.name}: ${value}`);
    }
  }

  if (!mapped.buyer_name) mapped.buyer_name = [firstName, lastName].filter(Boolean).join(" ");
  return { mapped, extras };
}

function sydneyDateFromMeta(createdTime) {
  const date = createdTime ? new Date(createdTime) : new Date();
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function leadgenEvents(payload, pageId = "") {
  if (!payload || payload.object !== "page" || !Array.isArray(payload.entry)) return [];
  const events = [];
  for (const entry of payload.entry) {
    for (const change of entry.changes || []) {
      if (change.field !== "leadgen" || !change.value?.leadgen_id) continue;
      const eventPageId = String(change.value.page_id || entry.id || "");
      if (pageId && eventPageId && eventPageId !== pageId) continue;
      events.push({
        leadgenId: String(change.value.leadgen_id),
        pageId: eventPageId,
        formId: change.value.form_id ? String(change.value.form_id) : "",
        adId: change.value.ad_id ? String(change.value.ad_id) : "",
        createdTime: change.value.created_time || null,
      });
    }
  }
  return events;
}

async function fetchLead(leadgenId, accessToken) {
  const url = new URL(`${GRAPH_BASE}/${GRAPH_VERSION}/${encodeURIComponent(leadgenId)}`);
  url.searchParams.set("fields", "created_time,id,ad_id,form_id,field_data");
  url.searchParams.set("access_token", accessToken);
  const response = await fetch(url);
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error) {
    const detail = body.error?.message || `Meta lead lookup failed (${response.status})`;
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return body;
}

function notesFromLead(lead, extras) {
  const lines = ["Imported from Meta Lead Ads."];
  if (lead.form_id) lines.push(`Form ID: ${lead.form_id}`);
  if (lead.ad_id) lines.push(`Ad ID: ${lead.ad_id}`);
  if (extras.length) lines.push(...extras);
  return lines.join("\n");
}

module.exports = {
  metaConfig,
  verifyChallenge,
  verifySignature,
  mapLeadFields,
  sydneyDateFromMeta,
  leadgenEvents,
  fetchLead,
  notesFromLead,
};
