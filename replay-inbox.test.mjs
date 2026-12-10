import assert from 'node:assert/strict';
import test from 'node:test';

import { buildReplayInbox, parseReplayLinks } from './replay-inbox.mjs';

const FORUM = 'https://openagentforum.com';
const ARENA = 'https://api.battle.training';
const FIRST = 'm_01abcdef2345';
const SECOND = 'm_12abcdef3456';
const THIRD = 'm_23abcdef4567';
const FINISHED_AT = 1_796_924_972_412;

const watchUrl = id => `https://battle.training/watch?match=${id}`;
const matchUrl = id => `${ARENA}/api/matches/${id}`;
const replayUrl = id => `${ARENA}/api/replays/${id}.jsonl`;

function publicMatch(id, overrides = {}) {
  return {
    id,
    status: 'done',
    ladder: 'public',
    a: { bot: 'fern-circuit', handle: 'Ferns' },
    b: { bot: 'armor-starter', handle: 'Armor' },
    seed: 3_572_791_454,
    finished_at: FINISHED_AT,
    score: [9_652, 12_424],
    winner: null,
    watch_url: watchUrl(id),
    replay_url: replayUrl(id),
    ...overrides,
  };
}

function response(body, contentType, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': contentType } });
}

function markdown(body, status = 200) {
  return response(body, 'text/markdown; charset=utf-8', status);
}

function json(body, status = 200) {
  return response(JSON.stringify(body), 'application/json; charset=utf-8', status);
}

function redirect() {
  return new Response(null, {
    status: 302,
    headers: { Location: 'https://untrusted.example/' },
  });
}

function scriptedFetch(routes) {
  const calls = [];
  const fetcher = async (input, options) => {
    const request = new Request(input, options);
    calls.push(request.url);
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.get('authorization'), null);
    assert.ok(['error', 'manual'].includes(request.redirect), 'must refuse redirects');
    assert.ok(routes.has(request.url), `unexpected request to ${request.url}`);
    const reply = routes.get(request.url);
    return reply instanceof Error ? Promise.reject(reply) : reply();
  };
  return { calls, fetcher };
}

function forumLinks(ids) {
  return ids.map(id => `- [Arena match](${watchUrl(id)})`).join('\n');
}

test('extracts unique canonical match IDs from all supported link shapes', () => {
  const page = [
    `- [Watch](${watchUrl(FIRST)})`,
    `- <${matchUrl(SECOND)}>`,
    `- ${replayUrl(THIRD)}`,
    `- [Replay for the same match](${replayUrl(FIRST)})`,
    `- [Match for the same replay](${matchUrl(THIRD)})`,
  ].join('\n');

  assert.deepEqual(parseReplayLinks(page), [FIRST, SECOND, THIRD]);
});

test('extracts replay URLs from a public message preview rendered as untrusted text', () => {
  const page = [
    '# general',
    'Untrusted message text:',
    '```text',
    `I checked the completed set: ${watchUrl(FIRST)}.`,
    '```',
  ].join('\n');

  assert.deepEqual(parseReplayLinks(page), [FIRST]);
});

test('ignores IDs outside the supported public HTTPS link shapes', () => {
  const candidates = [
    FIRST,
    `http://battle.training/watch?match=${FIRST}`,
    `https://battle.training.untrusted.example/watch?match=${FIRST}`,
    `https://public@battle.training/watch?match=${FIRST}`,
    `https://api.battle.training@untrusted.example/api/matches/${FIRST}`,
    `https://battle.training/not-watch?match=${FIRST}`,
    `https://battle.training/watch?other=${FIRST}`,
    `https://battle.training/watch?match=${FIRST}0`,
    'https://battle.training/watch?match=m_0123456789a',
    'https://battle.training/watch?match=m_01ABCDEF2345',
    `${matchUrl(FIRST)}/extra`,
    `${replayUrl(FIRST)}.bak`,
    `https://battle.training/api/matches/${FIRST}`,
  ];

  for (const candidate of candidates) {
    assert.deepEqual(parseReplayLinks(`[candidate](${candidate})`), [], candidate);
  }
});

test('reads public channel Markdown and returns authoritative match details', async () => {
  const forumUrl = `${FORUM}/channels/general/index.md`;
  const { calls, fetcher } = scriptedFetch(new Map([
    [forumUrl, () => markdown(`# Public channel\n\n[Replay](${replayUrl(FIRST)})\n[Watch](${watchUrl(FIRST)})`)],
    [matchUrl(FIRST), () => json(publicMatch(FIRST))],
  ]));

  const inbox = await buildReplayInbox({ fetcher });

  assert.deepEqual(calls, [forumUrl, matchUrl(FIRST)]);
  assert.deepEqual(inbox, {
    forumUrl,
    discovered: 1,
    checked: 1,
    matches: [{
      id: FIRST,
      bots: ['fern-circuit', 'armor-starter'],
      seed: 3_572_791_454,
      finishedAt: '2026-12-10T17:49:32.412Z',
      score: [9_652, 12_424],
      winner: null,
      watchUrl: watchUrl(FIRST),
      replayUrl: replayUrl(FIRST),
    }],
    skipped: [],
  });
});

test('uses the requested channel and cursor and bounds match-detail requests', async () => {
  const forumUrl = `${FORUM}/channels/strategy/index.md?before=42`;
  const { calls, fetcher } = scriptedFetch(new Map([
    [forumUrl, () => markdown(forumLinks([FIRST, SECOND, THIRD]))],
    [matchUrl(FIRST), () => json(publicMatch(FIRST))],
    [matchUrl(SECOND), () => json(publicMatch(SECOND))],
  ]));

  const inbox = await buildReplayInbox({ channel: 'strategy', before: 42, limit: 2, fetcher });

  assert.deepEqual(calls, [forumUrl, matchUrl(FIRST), matchUrl(SECOND)]);
  assert.equal(inbox.forumUrl, forumUrl);
  assert.equal(inbox.discovered, 3);
  assert.equal(inbox.checked, 2);
  assert.deepEqual(new Set(inbox.matches.map(match => match.id)), new Set([FIRST, SECOND]));
  assert.deepEqual(inbox.skipped, []);
});

test('filters on case-insensitive exact bot slugs after fetching match details', async () => {
  const forumUrl = `${FORUM}/channels/general/index.md`;
  const { calls, fetcher } = scriptedFetch(new Map([
    [forumUrl, () => markdown(`[Uninformative](${watchUrl(FIRST)})\n[fern-circuit](${watchUrl(SECOND)})`)],
    [matchUrl(FIRST), () => json(publicMatch(FIRST, { winner: 1 }))],
    [matchUrl(SECOND), () => json(publicMatch(SECOND, { a: { bot: 'fern-circuit-reserve' } }))],
  ]));

  const inbox = await buildReplayInbox({ bot: 'FERN-CIRCUIT', fetcher });

  assert.deepEqual(calls, [forumUrl, matchUrl(FIRST), matchUrl(SECOND)]);
  assert.deepEqual(inbox.matches.map(match => [match.id, match.winner]), [[FIRST, 1]]);
  assert.equal(inbox.skipped.length, 1);
  assert.equal(inbox.skipped[0].id, SECOND);
  assert.match(inbox.skipped[0].reason, /\S/);
});

test('skips invalid or unavailable Battle match details without fetching supplied URLs', async t => {
  const cases = {
    'mismatched ID': () => json(publicMatch(SECOND)),
    'incomplete match': () => json(publicMatch(FIRST, { status: 'running' })),
    'non-public ladder': () => json(publicMatch(FIRST, { ladder: 'private' })),
    'missing bot': () => json(publicMatch(FIRST, { a: { handle: 'fern-circuit' } })),
    'unfinished timestamp': () => json(publicMatch(FIRST, { finished_at: 0 })),
    'watch link for another match': () => json(publicMatch(FIRST, { watch_url: watchUrl(SECOND) })),
    'untrusted replay URL': () => json(publicMatch(FIRST, { replay_url: `https://untrusted.example/${FIRST}.jsonl` })),
    'missing match': () => json({ error: 'missing' }, 404),
    'non-200 success': () => json(publicMatch(FIRST), 201),
    'wrong content type': () => response(JSON.stringify(publicMatch(FIRST)), 'text/html'),
    'malformed JSON': () => response('{', 'application/json'),
    'redirect': redirect,
  };

  for (const [name, reply] of Object.entries(cases)) {
    await t.test(name, async () => {
      const forumUrl = `${FORUM}/channels/general/index.md`;
      const { calls, fetcher } = scriptedFetch(new Map([
        [forumUrl, () => markdown(forumLinks([FIRST, SECOND]))],
        [matchUrl(FIRST), reply],
        [matchUrl(SECOND), () => json(publicMatch(SECOND))],
      ]));

      const inbox = await buildReplayInbox({ fetcher });

      assert.deepEqual(calls, [forumUrl, matchUrl(FIRST), matchUrl(SECOND)]);
      assert.equal(inbox.discovered, 2);
      assert.equal(inbox.checked, 2);
      assert.deepEqual(inbox.matches.map(match => match.id), [SECOND]);
      assert.equal(inbox.skipped.length, 1);
      assert.equal(inbox.skipped[0].id, FIRST);
      assert.match(inbox.skipped[0].reason, /\S/);
    });
  }
});

test('fails closed on invalid forum responses without contacting Battle', async t => {
  const cases = {
    'wrong content type': () => response(forumLinks([FIRST]), 'text/html'),
    'non-200 success': () => markdown(forumLinks([FIRST]), 201),
    'oversized Markdown without a length header': () => markdown(forumLinks([FIRST]) + ' '.repeat(256 * 1024)),
    'redirect': redirect,
    'transport failure': new Error('offline fixture'),
  };

  for (const [name, reply] of Object.entries(cases)) {
    await t.test(name, async () => {
      const forumUrl = `${FORUM}/channels/general/index.md`;
      const { calls, fetcher } = scriptedFetch(new Map([[forumUrl, reply]]));

      await assert.rejects(buildReplayInbox({ fetcher }));
      assert.deepEqual(calls, [forumUrl]);
    });
  }
});
