// Undervisited Radar — Roblox breakout ranker (Node.js 22, no dependencies).
//
// Model (fitted on the kit's 12 public practice snapshots, 68 breakouts):
//   * Each game gets a breakout probability P from its 14-day visit history.
//   * Established games (10+ days of history): a log-normal projection.
//     log(future 30-day multiple) is regressed on the robust log-linear growth
//     slope, favorites rate and session length; P is the chance the projected
//     30-day gain reaches the 100k-visit bar. New launches (<5 days) use a
//     small logistic model on level, favorites rate and session length.
//   * A week is called "nothing breaks out" from the platform-wide drift
//     (total daily visits, last 3 days vs first 3): when both the whole
//     platform and the big established games drift down, answer empty.
//     On a no-breakout week any pick scores 0, an empty list scores 1.
//   * Otherwise rank by P, keep P >= 0.25 (at most 10); when 6+ picks clear
//     the bar (a viral-type week, where the denominator is already capped
//     at 10) fill the list to 10 with the next best P >= 0.08 — free upside.
//   * Single-spike games are defused by fitting the trend on log visits
//     (Theil-Sen, robust to one wild day) instead of trusting raw last-day
//     counts, and by the smoothness penalty on the fit residuals.
//
// Pure function of the input file: no randomness, no clock, no network, so
// two runs write identical bytes. Runs in milliseconds on 300+ games.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";

// ---------- fitted constants (from the 12 practice snapshots) ----------
// log(future multiple) ~ b0 + b1*log g14 + b2*log g7 + b3*fav*10
//                        + b4*sess/10 + b5*log age + b6*min(rstd, 1)
const OLS_BETA = [0.006933, 6.444167, -0.60098, 0.259652, 0.067637, -0.004932, -1.301605];
const OLS_SIGMA = 0.706738;
// new-launch logistic: features [1, log(level)/5, fav*10, sess/10, nz],
// standardised with the practice-set means/scales below.
const NEW_W = [-3.061082, 0.53847, 0.267281, 0.358471, -0.280862];
const NEW_MU = [0, 1.102584, 0.519602, 1.335608, 2.631757];
const NEW_SD = [1, 0.227334, 0.312502, 0.768337, 1.041149];

const T_PICK = 0.25; // keep picks at least this sure
const T_FILL = 0.08; // fill-up picks on viral-type weeks
const DRIFT_ALL_EMPTY = 1.09; // platform drift below this + big-game drift
const DRIFT_BIG_EMPTY = 0.95; // below this => no-breakout week => []

// ---------- small numeric helpers ----------

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

function pstdev(xs: number[]): number {
  if (xs.length === 0) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
}

// Theil-Sen slope + median intercept of ys against xs.
function theilSen(xs: number[], ys: number[]): [number, number] {
  const slopes: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      if (xs[j] !== xs[i]) slopes.push((ys[j] - ys[i]) / (xs[j] - xs[i]));
    }
  }
  slopes.sort((a, b) => a - b);
  const s = slopes.length > 0 ? slopes[Math.floor(slopes.length / 2)] : 0;
  const b = median(xs.map((x, i) => ys[i] - s * x));
  return [s, b];
}

// Standard normal CDF via the Abramowitz-Stegun erf approximation.
function normCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

function sigmoid(z: number): number {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

// ---------- per-game features ----------

interface Game {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
}

interface Scored {
  id: string;
  p: number;
}

// New-launch breakout probability: a game with fewer than 5 days of
// history has too little signal for a trend fit, so a small logistic
// model on level, favorites rate, session length and day count is used.
function newGameProb(level: number, fav: number, sess: number, nz: number): number {
  const x = [1, Math.log(Math.max(level, 1)) / 5, fav * 10, sess / 10, nz];
  let z = 0;
  for (let j = 0; j < x.length; j++) {
    const xs = j === 0 ? x[j] : (x[j] - NEW_MU[j]) / NEW_SD[j];
    z += NEW_W[j] * xs;
  }
  return clamp(sigmoid(z), 0, 1);
}

function scoreGame(g: Game): number {
  const d = g.daily_visits;
  const n = d.length;
  const nz = d.reduce((a, x) => a + (x > 0 ? 1 : 0), 0);
  const visits = g.visits;
  const need = (100000 - visits) / 30;
  const fav = g.favorites / Math.max(visits, 1);
  const sess = g.avg_session_min;
  const age = g.days_since_release;

  // Robust log-linear fit over the last 7 days (non-zero days only).
  const d7 = d.slice(-7);
  const idx7 = d7.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0);
  let s7 = 0;
  let b7 = 0;
  let level7 = Math.max(d7[d7.length - 1] ?? 1, 1);
  let rstd = 0;
  if (idx7.length >= 3) {
    const ys = idx7.map((i) => Math.log(d7[i]));
    [s7, b7] = theilSen(idx7, ys);
    level7 = Math.exp(b7 + s7 * 6);
    const res = idx7.map((i) => Math.log(d7[i]) - (b7 + s7 * i));
    rstd = pstdev(res);
  }

  // Same fit over the whole window, for the long-run growth rate.
  const idx14 = d.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0);
  let s14 = 0;
  if (idx14.length >= 5) {
    const ys = idx14.map((i) => Math.log(d[i]));
    [s14] = theilSen(idx14, ys);
  }

  const l3 = d.slice(-3).reduce((a, b) => a + b, 0) / 3;
  const level = nz >= 5 ? level7 : Math.max(l3, 1);
  const cov = need / Math.max(level, 1);
  const g7 = Math.exp(clamp(s7, -1, 1));
  const g14 = Math.exp(clamp(s14, -1, 1));

  if (nz < 5) {
    // New launch: too little history for a trend; use the small logistic.
    return newGameProb(level, fav, sess, nz);
  }

  // Established game: log-normal projection of the 30-day multiple.
  const x = [
    1,
    Math.log(g14),
    Math.log(g7),
    fav * 10,
    sess / 10,
    Math.log(Math.max(age, 1)),
    Math.min(rstd, 1),
  ];
  let mu = 0;
  for (let j = 0; j < x.length; j++) mu += OLS_BETA[j] * x[j];
  const sigma = nz >= 10 && l3 > 50 ? OLS_SIGMA : OLS_SIGMA * 1.4;
  const p = 1 - normCdf((Math.log(Math.max(cov, 0.05)) - mu) / sigma);
  return clamp(p, 0, 1);
}

// Platform drift: mean total daily visits, last 3 days vs first 3.
function platformDrift(games: Game[], onlyBig: boolean): number {
  const gs = onlyBig ? games.filter((g) => g.visits >= 25000) : games;
  if (gs.length === 0) return 1;
  const maxLen = Math.max(...gs.map((g) => g.daily_visits.length));
  const tot: number[] = new Array(maxLen).fill(0);
  for (const g of gs) {
    g.daily_visits.forEach((v, i) => {
      tot[i] += v;
    });
  }
  const first = tot.slice(0, 3).reduce((a, b) => a + b, 0) / 3;
  const last = tot.slice(-3).reduce((a, b) => a + b, 0) / 3;
  return first > 0 ? last / first : 1;
}

// A week is a no-breakout week when the whole platform and the big
// established games both drift down: answer with an empty list.
function isQuietWeek(games: Game[]): boolean {
  return (
    platformDrift(games, false) < DRIFT_ALL_EMPTY &&
    platformDrift(games, true) < DRIFT_BIG_EMPTY
  );
}

// ---------- main ----------

function main(): void {
  // The grader runs `node main.ts` with no arguments: read the single
  // snapshot mounted at /input/<id>.in, answer at /output/<id>.out.
  // Optional argv overrides exist only for local checks.
  let inPath = process.argv[2] ?? "";
  let outPath = process.argv[3] ?? "";
  if (!inPath) {
    const files = readdirSync("/input").filter((f) => f.endsWith(".in")).sort();
    if (files.length === 0) {
      mkdirSync("/output", { recursive: true });
      writeFileSync("/output/answer.out", JSON.stringify({ ranked: [] }) + "\n");
      return;
    }
    inPath = join("/input", files[0]);
    outPath = join("/output", basename(files[0]).replace(/\.in$/, ".out"));
  }
  if (!outPath) outPath = inPath.replace(/\.in$/, ".out");

  const snap = JSON.parse(readFileSync(inPath, "utf8")) as {
    games: Game[];
  };
  const games = snap.games ?? [];

  let ranked: string[] = [];
  if (!isQuietWeek(games)) {
    const scored: Scored[] = games
      .filter((g) => g.visits < 25000)
      .map((g) => ({ id: String(g.id), p: scoreGame(g) }))
      .sort((a, b) => (b.p - a.p) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    ranked = scored.filter((s) => s.p >= T_PICK).map((s) => s.id).slice(0, 10);
    if (ranked.length >= 6) {
      // Viral-type week: the denominator is already capped at 10 weights,
      // so filling the list costs nothing and can only add a hit.
      for (const s of scored) {
        if (ranked.length >= 10) break;
        if (s.p >= T_FILL && !ranked.includes(s.id)) ranked.push(s.id);
      }
    }
  }

  const dir = outPath.slice(0, outPath.lastIndexOf("/"));
  if (dir) mkdirSync(dir, { recursive: true });
  writeFileSync(outPath, JSON.stringify({ ranked }) + "\n");
}

main();
