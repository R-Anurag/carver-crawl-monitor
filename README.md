# carver-crawl-monitor

Cron-only Cloudflare Worker. Four times a day (09:30, 16:15, 16:30 and 19:30 IST) it checks
the **Processing** count under *Feed Entries* on <https://crawl.carveragents.ai/database-stats/>
and posts a Slack alert when it's below `100`.

## How it reads the number

The stats page renders `… Ready : … Processing : … Crawled` client-side from
`/api/database-stats-api/` (see `/static/js/database_stats.js`), so the Worker
calls that JSON API directly — no headless browser, no waiting for the element.

```
Processing = overview.entries.sent_for_crawl
```

The site is behind an access key, so each run POSTs to `/login/`, grabs the
`sessionid` cookie, then hits the API with it.

## Setup

```sh
npm install
npx wrangler secret put CARVER_ACCESS_KEY    # the site's access key
npx wrangler secret put SLACK_WEBHOOK_URL    # Slack incoming webhook
npx wrangler deploy
```

## Local test

```sh
echo 'CARVER_ACCESS_KEY=...'  > .dev.vars
echo 'SLACK_WEBHOOK_URL=...' >> .dev.vars
npx wrangler dev --test-scheduled
curl 'http://localhost:8787/__scheduled'
```

Logs `processing: <n>` and fires the Slack card when it's below the threshold.

## Alerts

Both cards are emoji-free, put the counts in a two-column stat grid (a `section`
with a `fields` array), and end with an **Open Database Stats** button plus the
check time.

- **Crawl Processing Low** — fires below `THRESHOLD` (top of `src/index.js`).
  Grid shows Ready / Processing / Crawled / Threshold.
- **Crawler Check Failed** — login broke, API non-200, or the field vanished from
  the response. Carries the branded thumbnail from `IMAGE_URL`, served out of
  `github_assets/failure-image.png` in this repo via `raw.githubusercontent.com`.
  That URL only resolves while the repo is **public** — Slack cannot fetch
  token-signed private raw URLs.

## Schedule

`crons = ["0 4,14 * * *", "45 10 * * *", "0 11 * * *"]` in `wrangler.toml`. Cron
Triggers are UTC-only, so that's **09:30, 16:15, 16:30 and 19:30 IST**.
