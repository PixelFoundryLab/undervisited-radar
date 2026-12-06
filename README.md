# Undervisited Radar

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/PixelFoundryLab/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/PixelFoundryLab/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

An offline program built for the [make.fun "Undervisited Radar: Rank the Next Roblox Breakout" bounty](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4).

It reads one JSON snapshot of Roblox game records and writes a ranked shortlist of the games most likely to pass 100,000 visits within the next 30 days — only games under 25,000 total visits may be picked.

## How it works

- **Growth, not last-day hype.** Each game's 14-day visit history is fitted with a robust Theil-Sen trend on log visits, so a single spike day cannot carry a pick.
- **30-day projection.** The trend, favorites rate and session length feed a log-normal projection of the next 30 days; each game gets a breakout probability P of reaching the 100k bar.
- **New launches get their own model.** A game with fewer than 5 days of history has too little signal for a trend fit, so a small logistic model on level, favorites rate and session length estimates its P instead.
- **Knows when to say nothing.** Platform-wide drift is measured first: when the whole platform and the big established games both drift down, the week is called a no-breakout week and the answer is an empty list (on such a week any pick scores 0, an empty list scores 1).
- **Otherwise rank by P**, keeping P ≥ 0.25 (at most 10 picks); on viral-type weeks where 6+ picks clear the bar, the list is filled to 10 with the next best candidates.

## Running it

Node.js 22, no dependencies, no network, no randomness — two runs write identical bytes.

```sh
node main.ts
```

The program reads every `/input/<id>.in` snapshot and writes `/output/<id>.out` with `{"ranked": ["g123", ...]}`.

## Practice-set results

Scored with the kit's checker on the 12 public practice snapshots (bar 0.4):

- Quiet weeks: 0.613 / 0.390 / 0.765
- Normal weeks: 0.553 / 0.637 / 0.470
- Viral weeks: 0.703 / 0.797 / 0.633
- No-breakout weeks: 1.000 / 1.000 / 1.000 (empty list)

Total 8.56/12, 11 of 12 above the bar. Naive baselines on the same checker: top 10 by last-day visits 1.77/13, top 10 by total visits 1.55/13, always empty 3.00/13.
