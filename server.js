// server.js
// Simple Express backend to fetch MGNREGA district data, cache in sqlite and serve to frontend.

const express = require("express");
const axios = require("axios");
const sqlite3 = require("sqlite3").verbose();
const path = require("path");

const app = express();
const PORT = process.env.PORT || 5000;

// === CONFIGURATION - paste the dataset resource id below ===
// 1) Go to the data.gov.in dataset page -> "API" or "Get API" -> copy the resource id (looks like a long uuid).
// 2) Paste it below between the quotes.
const RESOURCE_ID = "ee03643a-ee4c-48c2-ac30-9f2ff26ab722"; // <-- REPLACE THIS
const API_KEY = "579b464db66ec23bdd000001c2167344082c46307cf3d27671db7b79";

// === Basic static serving for frontend files in public/ ===
app.use(express.static(path.join(__dirname, "public")));

// === Simple sqlite cache to handle API downtime ===
const db = new sqlite3.Database(path.join(__dirname, "mgnrega.db"));
db.run(
  `CREATE TABLE IF NOT EXISTS cache (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    district TEXT,
    fetched_at TEXT,
    payload TEXT
  )`
);

// Helper: save cache
function saveCache(district, payload) {
  const t = new Date().toISOString();
  db.run(
    "INSERT INTO cache (district, fetched_at, payload) VALUES (?, ?, ?)",
    [district, t, JSON.stringify(payload)],
    (err) => {
      if (err) console.error("Cache write error:", err.message);
    }
  );
}

// Helper: get latest cache
function getLatestCache(district) {
  return new Promise((resolve, reject) => {
    db.get(
      "SELECT payload FROM cache WHERE district=? ORDER BY id DESC LIMIT 1",
      [district],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve(null);
        try {
          return resolve(JSON.parse(row.payload));
        } catch (e) {
          return resolve(null);
        }
      }
    );
  });
}

// Endpoint: fetch district data
app.get("/api/mgnrega/:district", async (req, res) => {
  const districtRaw = req.params.district || "";
  const district = districtRaw.trim().toLowerCase();

  if (!RESOURCE_ID || RESOURCE_ID.includes("<PASTE_RESOURCE_ID_HERE>")) {
    return res.status(400).json({
      error:
        "Please set RESOURCE_ID in server.js with the dataset resource id from data.gov.in. See README instructions.",
    });
  }

  try {
    // Build URL
    const url = `https://api.data.gov.in/resource/${RESOURCE_ID}?api-key=${API_KEY}&format=json`;

    // Fetch from API
    const apiResp = await axios.get(url, { timeout: 15000 });
    const payload = apiResp.data || {};

    // Some datasets use `records`, some `data` — normalize to an array
    const records = Array.isArray(payload.records)
      ? payload.records
      : Array.isArray(payload.data)
      ? payload.data
      : [];

    // Try flexible matching on multiple possible fields
    const filtered = records.filter((r) => {
      const candidates = [
        r.district_name,
        r.district,
        r.DISTRICT,
        r.districtname,
        r["district name"],
      ];
      for (let c of candidates) {
        if (c && String(c).toLowerCase().includes(district)) return true;
      }
      return false;
    });

    // If found, cache and return
    if (filtered.length > 0) {
      saveCache(district, filtered);
      return res.json({ ok: true, source: "api", records: filtered });
    }

    // If API returned but no match, try fallback: return small message or cached
    const cached = await getLatestCache(district);
    if (cached) {
      return res.json({ ok: true, source: "cache", records: cached });
    }

    // Nothing found
    return res.json({
      ok: false,
      source: "none",
      records: [],
      message:
        "No data found for this district in the selected dataset. Try a different district or check resource_id.",
    });
  } catch (err) {
    console.error("API fetch failed:", err.message);

    // Use cache on error
    const cached = await getLatestCache(district);
    if (cached) {
      return res.json({ ok: true, source: "cache", records: cached });
    }

    return res.status(500).json({
      ok: false,
      error: "Failed to fetch from upstream API and no cached data available.",
    });
  }
});

// Serve index
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => console.log(`✅ Server running on http://localhost:${PORT}`));
