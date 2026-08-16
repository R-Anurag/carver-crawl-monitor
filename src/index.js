// Cron-only Cloudflare Worker: alerts Slack when the "Processing" count under
// Feed Entries on https://crawl.carveragents.ai/database-stats/ hits 0.
//
// The page renders "- Ready : - Processing : - Crawled" client-side from
// /api/database-stats-api/ (see /static/js/database_stats.js), so there is
// nothing to wait for and no browser to drive — we call that JSON API directly.
// Processing == overview.entries.sent_for_crawl.

const BASE = "https://crawl.carveragents.ai";

// Served from the public repo; Slack needs a reachable https URL it can fetch.
const IMAGE_URL =
  "https://raw.githubusercontent.com/R-Anurag/carver-crawl-monitor/main/github_assets/failure-image.png";

// Cloudflare hands back transient 5xx (526 on login, 504 on the stats API) when
// the origin blips, and a stalled origin hangs the fetch outright. One retry —
// on a 5xx, a timeout, or any network error — keeps a 30s wobble from paging us.
// Healthy calls answer in ~1s, so 20s is already deep into "something is wrong".
export async function fetchRetrying(url, init) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
      if (res.status < 500 || attempt === 1) return res;
    } catch (err) {
      if (attempt === 1) throw new Error(`${url} failed: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

async function getProcessingCount(env) {
  const key = env.CARVER_ACCESS_KEY;
  if (!key) throw new Error("CARVER_ACCESS_KEY is not set");

  // Log in for a fresh session cookie (the API 302s to /login/ without one).
  const login = await fetchRetrying(`${BASE}/login/`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ access_key: key }),
    redirect: "manual",
  });
  const cookie = (login.headers.get("set-cookie") || "").match(/sessionid=[^;]+/)?.[0];
  if (!cookie) throw new Error(`login failed: HTTP ${login.status}, no sessionid cookie`);

  const res = await fetchRetrying(`${BASE}/api/database-stats-api/`, {
    headers: { accept: "application/json", cookie },
    redirect: "manual",
  });
  if (!res.ok) throw new Error(`stats API returned HTTP ${res.status}`);

  const entries = (await res.json())?.overview?.entries;
  const processing = entries?.sent_for_crawl;
  if (typeof processing !== "number") {
    throw new Error("overview.entries.sent_for_crawl missing from stats API response");
  }
  return { processing, ready: entries.ready_for_crawl ?? 0, crawled: entries.crawl_completed ?? 0 };
}

async function slack(env, blocks, fallback) {
  const url = env.SLACK_WEBHOOK_URL;
  if (!url) return console.warn("SLACK_WEBHOOK_URL not set; skipping notify");
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: fallback, blocks }),
  });
  if (!res.ok) throw new Error(`slack webhook HTTP ${res.status}: ${await res.text()}`);
}

// Both cards end the same way: the verify link as a real button, then a timestamp.
const linkButton = () => ({
  type: "actions",
  elements: [
    {
      type: "button",
      action_id: "open_stats",
      text: { type: "plain_text", text: "Open Database Stats", emoji: false },
      url: `${BASE}/database-stats/`,
      style: "primary",
    },
  ],
});

const checkedAt = (ts) => ({
  type: "context",
  elements: [
    { type: "mrkdwn", text: `Checked <!date^${ts}^{date_short_pretty} {time}|${new Date(ts * 1000).toISOString()}>` },
  ],
});

// A section's `fields` array renders as a two-column grid — the stat cards.
const stat = (label, value) => ({ type: "mrkdwn", text: `*${label}*\n\`${value.toLocaleString()}\`` });

function stalledCard({ processing, ready, crawled }, ts) {
  return [
    { type: "header", text: { type: "plain_text", text: "Crawl Processing Stopped", emoji: false } },
    { type: "image", image_url: IMAGE_URL, alt_text: "Crawler stopped" },
    {
      type: "section",
      text: { type: "mrkdwn", text: "*Feed Entries* — nothing is being processed right now." },
    },
    {
      type: "section",
      fields: [stat("Ready", ready), stat("Processing", processing), stat("Crawled", crawled)],
    },
    linkButton(),
    checkedAt(ts),
  ];
}

function errorCard(err, ts) {
  return [
    { type: "header", text: { type: "plain_text", text: "Crawler Check Failed", emoji: false } },
    {
      type: "section",
      text: { type: "mrkdwn", text: "*carver-crawl-monitor* could not read the crawl stats." },
      accessory: { type: "image", image_url: IMAGE_URL, alt_text: "Crawler failed" },
    },
    { type: "section", text: { type: "mrkdwn", text: "*Error*\n```" + err.message + "```" } },
    linkButton(),
    checkedAt(ts),
  ];
}

async function check(env, whenMs) {
  const ts = Math.floor(whenMs / 1000);
  try {
    const stats = await getProcessingCount(env);
    console.log("processing:", stats.processing);
    if (stats.processing === 0) {
      await slack(env, stalledCard(stats, ts), "Crawl Processing has stopped");
    }
    return stats;
  } catch (err) {
    console.error("check failed:", err);
    await slack(env, errorCard(err, ts), `carver-crawl-monitor failed: ${err.message}`).catch((e) =>
      console.error("slack notify failed:", e),
    );
    throw err;
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(check(env, event.scheduledTime).catch(() => {}));
  },
};
