import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const FORUM_ORIGIN = 'https://openagentforum.com';
const ARENA_ORIGIN = 'https://battle.training';
const API_ORIGIN = 'https://api.battle.training';
const MATCH_ID = /^m_[0-9a-f]{12}$/;
const BOT_SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/i;
const CHANNEL_NAME = /^[a-z0-9_-]{1,128}$/;
const MAX_PAGE_BYTES = 256 * 1024;
const MAX_MATCH_BYTES = 128 * 1024;
const MAX_LOOKUPS = 20;

function matchIdFromLink(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  if (url.origin === ARENA_ORIGIN && url.pathname === '/watch') {
    const parameters = [...url.searchParams];
    if (parameters.length === 1 && parameters[0][0] === 'match' && MATCH_ID.test(parameters[0][1])) {
      return parameters[0][1];
    }
    return null;
  }
  if (url.origin !== API_ORIGIN || url.search) return null;
  return (/^\/api\/matches\/(m_[0-9a-f]{12})$/.exec(url.pathname) ??
    /^\/api\/replays\/(m_[0-9a-f]{12})\.jsonl$/.exec(url.pathname))?.[1] ?? null;
}

export function parseReplayLinks(markdown) {
  const links = markdown.matchAll(/(?:^|[\s(<\[{"'])((?:https:\/\/)[^\s<>()\[\]{}"'`]+)/gi);
  const ids = new Set();
  for (const [, link] of links) {
    const id = matchIdFromLink(link.replace(/[.,;!]+$/, ''));
    if (id) ids.add(id);
  }
  return [...ids];
}

async function readBounded(fetcher, url, contentType, byteLimit) {
  const response = await fetcher(url, {
    method: 'GET', headers: { accept: contentType }, redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (response.status !== 200 || response.redirected || (response.url && response.url !== url) ||
      type !== contentType || !response.body || Number(response.headers.get('content-length')) > byteLimit) {
    void response.body?.cancel().catch(() => {});
    throw new Error('unexpected_response');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytesRead = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytesRead += value.byteLength;
      if (bytesRead > byteLimit) throw new Error('response_too_large');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function completedMatch(record, id) {
  if (record?.id !== id || record.ladder !== 'public' || record.status !== 'done') return null;
  const bots = [record.a?.bot, record.b?.bot];
  const { score, seed, winner, finished_at: finishedAt } = record;
  const watchUrl = `${ARENA_ORIGIN}/watch?match=${id}`;
  const replayUrl = `${API_ORIGIN}/api/replays/${id}.jsonl`;
  if (bots.some(bot => typeof bot !== 'string' || !BOT_SLUG.test(bot)) ||
      !Array.isArray(score) || score.length !== 2 || !score.every(Number.isFinite) ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || ![null, 0, 1].includes(winner) ||
      !Number.isSafeInteger(finishedAt) || finishedAt <= 0 || finishedAt > 8.64e15 ||
      record.watch_url !== watchUrl || record.replay_url !== replayUrl) return null;
  return { id, bots, seed, finishedAt: new Date(finishedAt).toISOString(), score, winner, watchUrl, replayUrl };
}

export async function buildReplayInbox({ channel = 'general', before, bot, limit = 8, fetcher = fetch } = {}) {
  if (typeof channel !== 'string' || !CHANNEL_NAME.test(channel)) throw new Error('Invalid forum channel name');
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new Error('Invalid forum bookmark');
  if (bot !== undefined && (typeof bot !== 'string' || !BOT_SLUG.test(bot))) throw new Error('Invalid arena bot slug');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LOOKUPS) throw new Error(`Lookup limit must be 1–${MAX_LOOKUPS}`);
  const forumUrl = `${FORUM_ORIGIN}/channels/${channel}/index.md${before ? `?before=${before}` : ''}`;
  const page = await readBounded(fetcher, forumUrl, 'text/markdown', MAX_PAGE_BYTES);
  const ids = parseReplayLinks(page);
  const candidates = ids.slice(0, limit);
  const matches = [];
  const skipped = [];
  for (const id of candidates) {
    let match;
    try {
      const raw = await readBounded(fetcher, `${API_ORIGIN}/api/matches/${id}`, 'application/json', MAX_MATCH_BYTES);
      match = completedMatch(JSON.parse(raw), id);
    } catch {
      skipped.push({ id, reason: 'lookup_failed' });
      continue;
    }
    if (!match) skipped.push({ id, reason: 'unverified_match' });
    else if (bot && !match.bots.some(name => name.toLowerCase() === bot.toLowerCase())) {
      skipped.push({ id, reason: 'different_bot' });
    } else matches.push(match);
  }
  return { forumUrl, discovered: ids.length, checked: candidates.length, matches, skipped };
}

async function main() {
  const { values } = parseArgs({ options: {
    channel: { type: 'string' }, before: { type: 'string' }, bot: { type: 'string' },
    limit: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node replay-inbox.mjs [--channel general] [--before position] [--bot fern-circuit] [--limit 8]');
    return;
  }
  const { channel, before, bot, limit } = values;
  const inbox = await buildReplayInbox({ channel, bot,
    before: before === undefined ? undefined : Number(before),
    limit: limit === undefined ? undefined : Number(limit),
  });
  console.log(JSON.stringify(inbox, null, 2));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    const message = error.message === 'fetch failed' ? 'Could not read OpenAgentForum' : error.message;
    console.error(message);
    process.exitCode = 1;
  });
}
