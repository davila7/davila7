// Generates an animated SVG of the contribution graph with a small pixel-art
// character hopping across it, one week at a time, landing on the busiest day.
// No dependencies. Usage: node generate-jumper.mjs <outDir>
// Env: GITHUB_TOKEN (required), GITHUB_USER (defaults to the repository owner).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const user = process.env.GITHUB_USER || process.env.GITHUB_REPOSITORY_OWNER;
const token = process.env.GITHUB_TOKEN;
const outDir = process.argv[2] || 'dist';

if (!user || !token) {
  console.error('GITHUB_USER (or GITHUB_REPOSITORY_OWNER) and GITHUB_TOKEN are required');
  process.exit(1);
}

const PALETTES = {
  light: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
  dark: ['#161b22', '#0e4429', '#006d32', '#26a641', '#39d353'],
};
const LEVELS = {
  NONE: 0,
  FIRST_QUARTILE: 1,
  SECOND_QUARTILE: 2,
  THIRD_QUARTILE: 3,
  FOURTH_QUARTILE: 4,
};

const CELL = 10;
const PITCH = 14;
const MARGIN_X = 16;
const MARGIN_TOP = 30;
const MARGIN_BOTTOM = 10;
const HOP = 0.34; // seconds in the air
const DWELL = 0.1; // seconds on each cell
const ARC = 15; // jump height in px
const FLASH = '#ffd33d';

// 9x11 sprite. Feet sit on the bottom row.
const SPRITE = [
  '....a....',
  '...ddd...',
  '..ddddd..',
  '.dvvvvvd.',
  '.dvwvwvd.',
  '.ddddddd.',
  '..bbbbb..',
  '.dbbbbbd.',
  '..bbbbb..',
  '..d...d..',
  '.dd...dd.',
];
const SPRITE_COLORS = { a: '#ffd33d', d: '#f78166', v: '#1f2328', w: '#ffffff', b: '#58a6ff' };
const PX = 1.5;

async function fetchWeeks() {
  const query = `query($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          weeks { contributionDays { contributionCount contributionLevel weekday } }
        }
      }
    }
  }`;
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'contribution-jumper',
    },
    body: JSON.stringify({ query, variables: { login: user } }),
  });
  if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data.user.contributionsCollection.contributionCalendar.weeks;
}

const round = (n) => Math.round(n * 100) / 100;
const cellX = (col) => MARGIN_X + col * PITCH;
const cellY = (row) => MARGIN_TOP + row * PITCH;

// Pick the landing row for each week: the busiest day, ties broken by
// staying close to the previous row so the path does not zigzag needlessly.
function landingRows(weeks) {
  let prev = 3;
  return weeks.map((week) => {
    let best = null;
    for (const day of week.contributionDays) {
      if (
        best === null ||
        day.contributionCount > best.contributionCount ||
        (day.contributionCount === best.contributionCount &&
          Math.abs(day.weekday - prev) < Math.abs(best.weekday - prev))
      ) {
        best = day;
      }
    }
    prev = best.weekday;
    return best.weekday;
  });
}

function sprite() {
  const w = SPRITE[0].length * PX;
  const h = SPRITE.length * PX;
  let out = '';
  SPRITE.forEach((line, y) => {
    [...line].forEach((ch, x) => {
      if (ch === '.') return;
      out += `<rect x="${round(x * PX - w / 2)}" y="${round(y * PX - h)}" width="${PX}" height="${PX}" fill="${SPRITE_COLORS[ch]}"/>`;
    });
  });
  return out;
}

function render(weeks, palette) {
  const cols = weeks.length;
  const width = MARGIN_X * 2 + cols * PITCH - (PITCH - CELL);
  const height = MARGIN_TOP + 7 * PITCH - (PITCH - CELL) + MARGIN_BOTTOM;
  const rows = landingRows(weeks);

  // Waypoints: off-screen left, every week, off-screen right.
  const points = [
    { col: -3, row: rows[0] },
    ...rows.map((row, col) => ({ col, row })),
    { col: cols + 2, row: rows[cols - 1] },
  ];
  const stops = points.map((p) => ({
    x: cellX(p.col) + CELL / 2,
    y: cellY(p.row) + CELL / 2 + 1,
  }));

  const hops = stops.length - 1;
  const total = hops * (HOP + DWELL) + 1.2; // short pause before looping
  const frac = (seconds) => round4(seconds / total);

  // X moves linearly during each hop and holds during each dwell.
  // Y follows an arc: ease-out on the way up, ease-in on the way down.
  const xTimes = [0];
  const xValues = [stops[0].x];
  const yTimes = [0];
  const yValues = [stops[0].y];
  const ySplines = [];
  const landings = []; // seconds at which each stop is reached
  let t = 0;
  landings.push(t);
  for (let i = 0; i < hops; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    const peak = Math.min(a.y, b.y) - ARC;
    yTimes.push(frac(t + HOP / 2), frac(t + HOP));
    yValues.push(peak, b.y);
    ySplines.push('0.2 0.6 0.5 1', '0.5 0 0.8 0.4');
    t += HOP;
    xTimes.push(frac(t));
    xValues.push(b.x);
    landings.push(t);
    t += DWELL;
    xTimes.push(frac(t));
    xValues.push(b.x);
    yTimes.push(frac(t));
    yValues.push(b.y);
    ySplines.push('0 0 1 1');
  }
  xTimes.push(1);
  xValues.push(xValues[xValues.length - 1]);
  yTimes.push(1);
  yValues.push(yValues[yValues.length - 1]);
  ySplines.push('0 0 1 1');

  const dur = `${round(total)}s`;
  let cells = '';
  weeks.forEach((week, col) => {
    for (const day of week.contributionDays) {
      const fill = palette[LEVELS[day.contributionLevel] ?? 0];
      const x = cellX(col);
      const y = cellY(day.weekday);
      if (day.weekday !== rows[col]) {
        cells += `<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" fill="${fill}"/>`;
        continue;
      }
      // The landing cell dips and flashes when the character touches down.
      const hit = landings[col + 1];
      const k = [0, frac(hit), frac(hit + 0.06), frac(hit + 0.35), 1].join(';');
      cells +=
        `<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" fill="${fill}">` +
        `<animate attributeName="fill" dur="${dur}" repeatCount="indefinite" keyTimes="${k}" values="${fill};${fill};${FLASH};${fill};${fill}"/>` +
        `<animateTransform attributeName="transform" type="translate" dur="${dur}" repeatCount="indefinite" keyTimes="${k}" values="0 0;0 0;0 2;0 0;0 0"/>` +
        `</rect>`;
    }
  });

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Contribution graph with a character hopping across it">` +
    `<g>${cells}</g>` +
    `<g><animateTransform attributeName="transform" type="translate" dur="${dur}" repeatCount="indefinite" calcMode="linear" keyTimes="${xTimes.join(';')}" values="${xValues.map((x) => `${round(x)} 0`).join(';')}"/>` +
    `<g><animateTransform attributeName="transform" type="translate" dur="${dur}" repeatCount="indefinite" calcMode="spline" keyTimes="${yTimes.join(';')}" keySplines="${ySplines.join(';')}" values="${yValues.map((y) => `0 ${round(y)}`).join(';')}"/>` +
    sprite() +
    `</g></g></svg>\n`
  );
}

function round4(n) {
  return Math.min(1, Math.round(n * 10000) / 10000);
}

const weeks = await fetchWeeks();
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'github-jumper.svg'), render(weeks, PALETTES.light));
writeFileSync(join(outDir, 'github-jumper-dark.svg'), render(weeks, PALETTES.dark));
console.log(`Wrote jumper SVGs for ${user} (${weeks.length} weeks) to ${outDir}`);
