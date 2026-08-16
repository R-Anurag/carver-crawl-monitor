// node src/retry.test.mjs — the retry loop is the only branchy bit here.
import assert from "node:assert";
import { fetchRetrying } from "./index.js";

const calls = [];
const stub = (responses) => {
  let i = 0;
  globalThis.fetch = async () => {
    calls.push(1);
    const r = responses[i++];
    if (r instanceof Error) throw r;
    return { status: r };
  };
};
const run = async (responses) => {
  calls.length = 0;
  const res = await fetchRetrying("https://x/", {}).catch((e) => e);
  return { res, tries: calls.length };
};

stub([200]);
assert.deepEqual(await run(), { res: { status: 200 }, tries: 1 }, "200 -> no retry");

stub([504, 200]);
assert.deepEqual(await run(), { res: { status: 200 }, tries: 2 }, "504 -> retried, recovers");

stub([526, 526]);
const givenUp = await run();
assert.equal(givenUp.tries, 2, "5xx twice -> gives up after 2 attempts");
assert.equal(givenUp.res.status, 526, "...and hands back the 5xx so the alert names it");

stub([new Error("timed out"), 200]);
assert.deepEqual(await run(), { res: { status: 200 }, tries: 2 }, "timeout -> retried, recovers");

stub([new Error("timed out"), new Error("timed out")]);
const both = await run();
assert.ok(both.res instanceof Error && /timed out/.test(both.res.message), "timeout twice -> throws");

stub([404]);
assert.equal((await run()).tries, 1, "4xx -> no retry, it won't get better");

console.log("ok");
