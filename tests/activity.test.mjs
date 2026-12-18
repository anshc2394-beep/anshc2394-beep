import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadActivity, loadForRefresh, publicDays, renderActivity } from '../scripts/activity.mjs';

const now = new Date('2025-02-28T23:59:59.999Z');
const fixture = () => Array.from({ length: 365 }, (_, i) => ({
  date: new Date(Date.UTC(2024, 1, 29 + i)).toISOString().slice(0, 10),
  contributionCount: i === 120 ? 9 : 0
}));

function graphResponse(days) {
  const weeks = [{ contributionDays: days }];
  return Response.json({ data: { user: { contributionsCollection: { contributionCalendar: { weeks } } } } });
}

test('public calendar reads real counts by tooltip ID, including thousands and singulars', () => {
  const cells = publicDays(`<td data-date="2025-01-01" id="d1" data-level="0"></td>
    <td id="d2" data-date="2025-01-02" data-level="4"></td>
    <td id="d3" data-date="2025-01-03" data-level="1"></td>
    <tool-tip for="d2">1,000 contributions on January 2nd.</tool-tip>
    <tool-tip for="d1">No contributions on January 1st.</tool-tip>
    <tool-tip for="d3">1 contribution on January 3rd.</tool-tip>`);
  assert.deepEqual(cells.map(c => c.contributionCount), [0, 1000, 1]);
});

test('GraphQL requests 365 complete UTC dates, including leap day, and puts days in order', async () => {
  const result = await loadActivity({ now, token: 'test-token', request: async (url, options) => {
    assert.equal(url, 'https://api.github.com/graphql');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    assert.deepEqual(JSON.parse(options.body).variables, {
      login: 'anshc2394-beep', from: '2024-02-29T00:00:00Z', to: '2025-02-27T23:59:59Z'
    });
    return graphResponse(fixture().reverse());
  } });
  assert.equal(result.length, 365);
  assert.equal(result[0].date, '2024-02-29');
  assert.equal(result[120].count, 9);
  assert.equal(result.at(-1).date, '2025-02-27');
});

test('malformed, duplicate, stale and unsuccessful responses fail before writing', async () => {
  for (const days of [fixture().slice(1), [...fixture(), fixture()[0]], [...fixture().slice(1), { ...fixture()[0], contributionCount: -2 }]]) {
    await assert.rejects(loadActivity({ now, token: 'test', request: async () => graphResponse(days) }), /Duplicate|Missing/);
  }
  await assert.rejects(loadActivity({ now, token: 'test', request: async () => Response.json({ errors: [{}] }) }), /rejected/);
  await assert.rejects(loadActivity({ now, request: async () => new Response('no dates') }), /Missing/);
  await assert.rejects(loadActivity({ now, request: async () => new Response(null, { status: 429 }) }), /429/);
});

test('a restricted GraphQL token falls back to the public calendar without sharing the token', async () => {
  const result = await loadForRefresh({ now, token: 'restricted', request: async (url, options) => {
    if (url === 'https://api.github.com/graphql') return new Response(null, { status: 403 });
    assert.equal(url, 'https://github.com/users/anshc2394-beep/contributions');
    assert.equal(options.headers.Authorization, undefined);
    return new Response(fixture().map(({ date, contributionCount }) =>
      `<td data-date="${date}" id="d${date}"></td><tool-tip for="d${date}">${contributionCount || 'No'} contributions on ${date}</tool-tip>`
    ).join(''));
  } });
  assert.equal(result.length, 365);
  assert.equal(result[120].count, 9);
});

test('every variant preserves daily counts, uses a transparent canvas and keeps silent spans flat', () => {
  const days = fixture().map(({ date, contributionCount }) => ({ date, count: contributionCount }));
  for (const light of [true, false]) {
    for (const mobile of [true, false]) {
      const svg = renderActivity(days, { mobile, light });
      assert.ok(svg.includes(mobile ? 'viewBox="0 0 420 88"' : 'viewBox="0 0 840 118"'));
      assert.equal(svg.match(/<title>/g).length, 1);
      assert.ok(svg.includes(`${days[120].date} · 9`));
      assert.ok(svg.includes(light ? 'stroke="#000000"' : 'stroke="#ffffff"'));
      assert.doesNotMatch(svg, /<script|<rect|NaN|undefined/);
    }
  }
  days[120].count = 0;
  const silent = renderActivity(days);
  assert.match(silent, /0 contributions/);
  assert.equal(silent.match(/<path /g).length, 1);
  assert.doesNotMatch(silent, /NaN|Infinity|<title>/);
});
