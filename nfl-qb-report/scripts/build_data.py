"""
Rebuild data/<season>.json from nflverse's public weekly player stats.

Usage (from the repo root):
    pip install pandas pyarrow
    python scripts/build_data.py              # current season
    python scripts/build_data.py --season 2026

Rules (same as the original report):
  * A "QB" is anyone who threw at least one pass (QBs, trick-play WRs/RBs,
    punters on fakes), plus any QB who only rushed (e.g. kneel-only backups).
  * Rushing counts only for players listed at QB, and includes kneel-downs,
    matching official stats.
  * Team QB  = every such stat, credited to the team the player was on that week.
  * Anti-QB  = the same stats, credited to the defense they were made against.
  * Passer rating uses the NFL formula on summed totals.
  * Only finished weeks count: a week is left out until every game in it has a
    final score, so every team is compared after the same weeks.
"""
import argparse
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
URL = "https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_{season}.parquet"
SCHEDULE_URL = "https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv"
STATS = ["cmp", "att", "pass_yds", "pass_td", "int", "rush_att", "rush_yds", "rush_td"]


def default_season() -> int:
    today = date.today()
    # The NFL season starts in September and finishes in February.
    return today.year if today.month >= 6 else today.year - 1


def passer_rating(cmp, att, yds, td, ints):
    if att == 0:
        return None
    clamp = lambda x: max(0.0, min(2.375, x))
    a = clamp((cmp / att - 0.3) * 5)
    b = clamp((yds / att - 3) * 0.25)
    c = clamp(td / att * 20)
    d = clamp(2.375 - ints / att * 25)
    return round((a + b + c + d) / 6 * 100, 1)


def totals(df: pd.DataFrame) -> dict:
    t = {k: int(df[k].sum()) for k in STATS}
    t["rating"] = passer_rating(t["cmp"], t["att"], t["pass_yds"], t["pass_td"], t["int"])
    return t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", type=int, default=default_season())
    ap.add_argument("--include-playoffs", action="store_true",
                    help="also count postseason games (off by default)")
    args = ap.parse_args()

    print(f"Downloading {args.season} weekly stats from nflverse...")
    try:
        s = pd.read_parquet(URL.format(season=args.season))
    except Exception as e:  # nflverse posts a season's file around Week 1
        print(f"No {args.season} stats published yet ({e}). Nothing to update.")
        return
    types = ["REG", "POST"] if args.include_playoffs else ["REG"]
    s = s[s.season_type.isin(types)]

    # Keep only weeks where every game is final, so a half-played week never shows up.
    sched = pd.read_csv(SCHEDULE_URL, low_memory=False)
    sched = sched[(sched.season == args.season) & sched.game_type.isin(["REG"] + (["WC", "DIV", "CON", "SB"] if args.include_playoffs else []))]
    done_by_week = sched.groupby("week").result.apply(lambda r: r.notna().all())
    last_done = 0
    for wk, done in done_by_week.sort_index().items():
        if not done:
            break
        last_done = int(wk)
    s = s[s.week <= last_done]
    if s.empty:
        # e.g. September before Week 1 is over: leave every file as it is.
        print(f"No finished weeks in {args.season} yet. Nothing to update.")
        return

    passers = set(s.loc[s.attempts > 0, "player_id"])
    is_qb = s.position.eq("QB")
    rows = s[s.player_id.isin(passers) | (is_qb & (s.carries > 0))].copy()
    qb = rows.position.eq("QB")

    rows["cmp"] = rows.completions
    rows["att"] = rows.attempts
    rows["pass_yds"] = rows.passing_yards
    rows["pass_td"] = rows.passing_tds
    rows["int"] = rows.passing_interceptions
    rows["rush_att"] = rows.carries.where(qb, 0)
    rows["rush_yds"] = rows.rushing_yards.where(qb, 0)
    rows["rush_td"] = rows.rushing_tds.where(qb, 0)
    rows[STATS] = rows[STATS].fillna(0).astype(int)

    # Drop rows where a non-QB did nothing we count (e.g. Derrick Henry's RB-only weeks).
    rows = rows[(rows.att > 0) | (rows.rush_att > 0)]

    teams_cfg = json.loads((ROOT / "data" / "teams.json").read_text())
    out_teams = []
    for abbr, cfg in sorted(teams_cfg.items(), key=lambda kv: kv[1]["name"]):
        mine = rows[rows.team == abbr]
        vs = rows[rows.opponent_team == abbr]

        players = []
        for (pid, name, pos), g in mine.groupby(["player_id", "player_display_name", "position"]):
            p = {"name": name, "pos": pos, "games": int(g.game_id.nunique())}
            p.update(totals(g))
            players.append(p)
        players.sort(key=lambda p: (-p["att"], -p["rush_att"], p["name"]))

        games = []
        for _, r in vs.sort_values(["week", "att", "rush_att"], ascending=[True, False, False]).iterrows():
            g = {"week": int(r.week), "offense": r.team, "name": r.player_display_name, "pos": r.position}
            g.update({k: int(r[k]) for k in STATS})
            g["rating"] = passer_rating(g["cmp"], g["att"], g["pass_yds"], g["pass_td"], g["int"])
            games.append(g)

        out_teams.append({
            "abbr": abbr,
            "name": cfg["name"],
            "short": cfg.get("short", cfg["name"]),
            "color": cfg["color"],
            "team_qb": {"totals": totals(mine), "players": players},
            "anti_qb": {"totals": totals(vs), "games": games},
        })

    report = {
        "season": args.season,
        "through_week": last_done,
        "includes_playoffs": args.include_playoffs,
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "league": totals(rows),
        "teams": out_teams,
    }
    path = ROOT / "data" / f"{args.season}.json"
    # Keep the old "updated" time when no stats changed, so the file only changes with new games.
    if path.exists():
        old = json.loads(path.read_text())
        if {k: v for k, v in old.items() if k != "generated_utc"} == \
           {k: v for k, v in report.items() if k != "generated_utc"}:
            report["generated_utc"] = old.get("generated_utc", report["generated_utc"])
    path.write_text(json.dumps(report, indent=1))

    # data/seasons.json lists every season file; the page shows a tab for each.
    index_path = ROOT / "data" / "seasons.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else {"seasons": []}
    if args.season not in index["seasons"]:
        index["seasons"] = sorted(index["seasons"] + [args.season], reverse=True)
        index_path.write_text(json.dumps(index, indent=1) + "\n")

    # Sanity check: team QB and anti-QB must each add up to the league total.
    lg = report["league"]
    for side in ("team_qb", "anti_qb"):
        for k in STATS:
            got = sum(t[side]["totals"][k] for t in out_teams)
            if got != lg[k]:
                sys.exit(f"Check failed: {side} {k} adds to {got}, league total is {lg[k]}")
    print(f"Wrote {path.relative_to(ROOT)}: {args.season} through Week {report['through_week']}, "
          f"{lg['att']:,} attempts, {lg['pass_yds']:,} pass yds, {lg['pass_td']} TD, {lg['int']} INT.")


if __name__ == "__main__":
    main()
