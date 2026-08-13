// Cron-only Cloudflare Worker: alerts Slack when the "Processing" count under
// Feed Entries on https://crawl.carveragents.ai/database-stats/ drops below THRESHOLD.
//
// The page renders "- Ready : - Processing : - Crawled" client-side from
// /api/database-stats-api/ (see /static/js/database_stats.js), so there is
// nothing to wait for and no browser to drive — we call that JSON API directly.
// Processing == overview.entries.sent_for_crawl.

const BASE = "https://crawl.carveragents.ai";

// Alert when Processing drops below this.
const THRESHOLD = 100;

async function getProcessingCount(env) {
  const key = env.CARVER_ACCESS_KEY;
  if (!key) throw new Error("CARVER_ACCESS_KEY is not set");

  // Log in for a fresh session cookie (the API 302s to /login/ without one).
  const login = await fetch(`${BASE}/login/`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ access_key: key }),
    redirect: "manual",
  });
  const cookie = (login.headers.get("set-cookie") || "").match(/sessionid=[^;]+/)?.[0];
  if (!cookie) throw new Error(`login failed: HTTP ${login.status}, no sessionid cookie`);

  const res = await fetch(`${BASE}/api/database-stats-api/`, {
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

function stalledCard({ processing, ready, crawled }, ts) {
  return [
    { type: "header", text: { type: "plain_text", text: "🛑 Crawl Processing is low", emoji: true } },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Feed Entries* — only *${processing}* processing (alerts below ${THRESHOLD}).\n\`${ready.toLocaleString()} Ready : ${processing} Processing : ${crawled.toLocaleString()} Crawled\``,
      },
    },
    {
      type: "context",
      elements: [
        { type: "mrkdwn", text: `<${BASE}/database-stats/|Open database stats>` },
        { type: "mrkdwn", text: `*When:* <!date^${ts}^{date_short_pretty} {time}|${new Date(ts * 1000).toISOString()}>` },
      ],
    },
  ];
}

function errorCard(err, ts) {
  return [
    { type: "header", text: { type: "plain_text", text: "🚨 carver-crawl-monitor failed", emoji: true } },
    { type: "section", text: { type: "mrkdwn", text: "*Error*\n```" + err.message + "```" } },
    {
      type: "context",
      elements: [
        { type: "mrkdwn", text: `*When:* <!date^${ts}^{date_short_pretty} {time}|${new Date(ts * 1000).toISOString()}>` },
      ],
    },
  ];
}

async function check(env, whenMs) {
  const ts = Math.floor(whenMs / 1000);
  try {
    const stats = await getProcessingCount(env);
    console.log("processing:", stats.processing);
    if (stats.processing < THRESHOLD) {
      await slack(env, stalledCard(stats, ts), `Crawl Processing is ${stats.processing} (below ${THRESHOLD})`);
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
