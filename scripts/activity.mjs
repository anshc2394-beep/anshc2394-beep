import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const login = 'anshc2394-beep';
const DAY = 86_400_000;
const DAYS = 365;

const query = `query Calendar($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar { weeks { contributionDays { date contributionCount } } }
    }
  }
}`;

// Tooltips hold actual counts. The color levels on the cells are only quartiles.
export function publicDays(html) {
  const counts = new Map();
  for (const [, attributes, text] of html.matchAll(/<tool-tip\b([^>]*)>([^<]*)<\/tool-tip>/g)) {
    const id = attributes.match(/\bfor="([^"]+)"/)?.[1];
    const count = text.trim().match(/^(No|\d{1,3}(?:,\d{3})*|\d+) contributions? on /)?.[1];
    if (id && count) counts.set(id, count === 'No' ? 0 : Number(count.replaceAll(',', '')));
  }
  const days = [];
  for (const [tag] of html.matchAll(/<td\b[^>]*\bdata-date="[^"]+"[^>]*>/g)) {
    const date = tag.match(/\bdata-date="([^"]+)"/)[1];
    const id = tag.match(/\bid="([^"]+)"/)?.[1];
    days.push({ date, contributionCount: counts.get(id) });
  }
  return days;
}

function range(now) {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: DAYS }, (_, i) =>
    new Date(midnight - (DAYS - i) * DAY).toISOString().slice(0, 10)
  );
}

export async function loadActivity({ now = new Date(), token, request = fetch } = {}) {
  const dates = range(now);
  const options = { signal: AbortSignal.timeout(15_000), redirect: 'error' };
  let days;
  if (token) {
    const variables = { login, from: dates[0] + 'T00:00:00Z', to: dates.at(-1) + 'T23:59:59Z' };
    const response = await request('https://api.github.com/graphql', {
      ...options, method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) throw new Error(`GitHub GraphQL returned HTTP ${response.status}`);
    const result = await response.json();
    const weeks = result.data?.user?.contributionsCollection?.contributionCalendar?.weeks;
    if (result.errors?.length || !Array.isArray(weeks)) throw new Error('GitHub rejected the calendar query');
    days = weeks.flatMap(week => week.contributionDays);
  } else {
    const response = await request(`https://github.com/users/${login}/contributions`, {
      ...options, headers: { 'Accept-Language': 'en-US' }
    });
    if (!response.ok) throw new Error(`Public calendar returned HTTP ${response.status}`);
    days = publicDays(await response.text());
  }

  // Reject gaps and duplicate dates. An incomplete response must never erase a good chart.
  const byDate = new Map(days.map(d => [d.date, d.contributionCount]));
  if (byDate.size !== days.length) throw new Error('Duplicate dates in the GitHub calendar');
  return dates.map(date => {
    const count = byDate.get(date);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Missing or invalid count for ${date}`);
    return { date, count };
  });
}

// Repository tokens can have narrower profile access than a user's own token.
// Retry publicly without forwarding the credential to github.com.
export async function loadForRefresh({ now = new Date(), token, request = fetch } = {}) {
  if (token) {
    try {
      return await loadActivity({ now, token, request });
    } catch {
      console.warn('GitHub GraphQL did not return a complete calendar. Trying the public profile.');
    }
  }
  return loadActivity({ now, request });
}

function dateLabel(date, edge) {
  const month = new Date(date).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return edge ? `${month} ’${date.slice(2, 4)}` : month;
}

export function renderActivity(days, { light = false, mobile = false } = {}) {
  const [width, height, center, amplitude] = mobile ? [420, 88, 32, 28] : [840, 118, 47, 42];
  const step = width / days.length;
  const peak = Math.max(1, ...days.map(d => d.count));
  const total = days.reduce((sum, day) => sum + day.count, 0);
  const peaks = [];
  const trails = [];
  let echo = 0;

  days.forEach(({ date, count }, index) => {
    // Active dates reset the envelope. Quiet dates show only its muted decay.
    const signal = Math.sqrt(count / peak);
    if (signal) echo = signal;
    const half = Math.round(amplitude * echo * (signal ? 1 : 0.75));
    if (half > 1 || count) {
      const x = ((index + 0.5) * step).toFixed(2);
      const d = `M${x} ${center - Math.max(1, half)}V${center + Math.max(1, half)}`;
      if (count) {
        const gray = Math.round(light ? 75 * (1 - signal) : 181 + 74 * signal);
        const stroke = '#' + gray.toString(16).padStart(2, '0').repeat(3);
        peaks.push(`<path stroke="${stroke}" d="${d}"><title>${date} · ${count}</title></path>`);
      } else {
        trails.push(d);
      }
    }
    echo *= 0.8;
  });

  const labels = [0, 91, 182, 273, 364].map(i => {
    const start = i === 0;
    const end = i === days.length - 1;
    const anchor = start ? 'start' : end ? 'end' : 'middle';
    const x = start ? 0 : end ? width : Math.round((i + 0.5) * step);
    return `<text x="${x}" y="${height - 7}" text-anchor="${anchor}">${dateLabel(days[i].date, start || end)}</text>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
<title id="title">GitHub activity for ${login} · ${days[0].date} to ${days.at(-1).date}</title>
<desc id="description">${total} contributions in 365 days. High contrast peaks show daily counts on a square root scale. Muted tails show decay on inactive days.</desc>
<path d="M0 ${center}H${width}" stroke="${light ? '#b4b4b4' : '#515151'}"/>
<g fill="none" stroke-linecap="round" stroke-width="${mobile ? 0.88 : 1.6}">
${trails.length ? `<path stroke="${light ? '#999999' : '#747474'}" d="${trails.join('')}"/>` : ''}
${peaks.join('\n')}
</g>
<g font-family="ui-monospace, Consolas, monospace" font-size="13" fill="${light ? '#555555' : '#a1a1aa'}">
${labels.join('\n')}
</g>
</svg>
`;
}

export async function saveActivity(days) {
  const dir = new URL('../assets/', import.meta.url);
  await mkdir(dir, { recursive: true });
  for (const mobile of [false, true]) {
    for (const light of [false, true]) {
      const name = `activity${mobile ? '-mobile' : ''}${light ? '-light' : ''}.svg`;
      await writeFile(new URL(name, dir), renderActivity(days, { light, mobile }));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Never pick up a developer's personal token when generating a public profile.
  const days = await loadForRefresh();
  await saveActivity(days);
  console.log(`Updated activity for ${login} from ${days[0].date} through ${days.at(-1).date}.`);
}
