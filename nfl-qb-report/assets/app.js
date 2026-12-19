// Team QB / Anti-QB report. Reads data/seasons.json and data/<year>.json (rebuilt weekly by scripts/build_data.py).
(function () {
  const css = getComputedStyle(document.documentElement);
  const PAGE = hexToRgb(css.getPropertyValue("--page").trim() || "#c9c9cc");
  const BAR_A = parseFloat(css.getPropertyValue("--bar-alpha")) || 0.78;
  const DROP_A = parseFloat(css.getPropertyValue("--drop-alpha")) || 0.45;

  function hexToRgb(h) {
    h = h.replace("#", "");
    if (h.length === 3) h = h.split("").map(c => c + c).join("");
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  // The color you actually see: team color at `a` opacity over the page background.
  function blend(rgb, a) { return rgb.map((c, i) => Math.round(c * a + PAGE[i] * (1 - a))); }
  function luminance([r, g, b]) {
    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function inkFor(rgb) { return luminance(rgb) > 0.22 ? "#111" : "#fff"; }
  function rgba(rgb, a) { return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`; }

  // Completion % is off by default; the "Show comp%" button in the header turns it on.
  // The choice is remembered in this browser.
  let SHOW_CMP_PCT = false;
  try { SHOW_CMP_PCT = localStorage.getItem("qb-show-pct") === "1"; } catch (e) {}

  const fmt = n => n.toLocaleString("en-US");
  const cmpAtt = r => `${fmt(r.cmp)}/${fmt(r.att)}` +
    (SHOW_CMP_PCT && r.att > 0 ? ` <span class="pct">(${(100 * r.cmp / r.att).toFixed(1)}%)</span>` : "");
  const cmpLabel = () => (SHOW_CMP_PCT ? "Cmp/Att (%)" : "Cmp/Att");
  const pr = r => (r == null ? "—" : r.toFixed(1));

  function statsHtml(t) {
    const items = [
      ["PR", pr(t.rating)],
      [cmpLabel(), cmpAtt(t)],
      ["Pass Yds", fmt(t.pass_yds)],
      ["TD/Int", `${t.pass_td}/${t.int}`],
      ["Rush Att/Yds/TD", `${t.rush_att}/${fmt(t.rush_yds)}/${t.rush_td}`],
    ];
    return items.map(([k, v]) => `<span class="stat"><span class="k">${k}</span><span class="v">${v}</span></span>`).join("");
  }

  const statCells = r => `
    <td>${pr(r.rating)}</td><td class="ca">${cmpAtt(r)}</td><td>${fmt(r.pass_yds)}</td>
    <td>${r.pass_td}/${r.int}</td><td>${r.rush_att}/${fmt(r.rush_yds)}/${r.rush_td}</td>`;
  const statHeads = () => `<th>PR</th><th>${cmpLabel()}</th><th>Pass Yds</th><th>TD/Int</th><th>Rush Att/Yds/TD</th>`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const posTag = p => (p && p !== "QB" ? `<span class="pos">${esc(p)}</span>` : "");

  function teamQbTable(players) {
    const rows = players.map(p => `
      <tr><td class="l name">${esc(p.name)}${posTag(p.pos)}</td><td>${p.games}</td>${statCells(p)}</tr>`).join("");
    return `<table><thead><tr><th class="l">Player</th><th>G</th>${statHeads()}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  function antiQbTable(games, teamsByAbbr) {
    let last = null;
    const rows = games.map(g => {
      const first = g.week !== last; last = g.week;
      const opp = teamsByAbbr[g.offense] ? teamsByAbbr[g.offense].abbr : g.offense;
      return `<tr class="${first ? "wk-start" : ""}">
        <td>${first ? g.week : '<span class="dim">' + g.week + "</span>"}</td>
        <td class="l">${esc(opp)}</td>
        <td class="l name">${esc(g.name)}${posTag(g.pos)}</td>${statCells(g)}</tr>`;
    }).join("");
    return `<table><thead><tr><th>Wk</th><th class="l">Opp</th><th class="l">Player</th>${statHeads()}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  function render(data) {
    document.getElementById("season").textContent = data.season;
    document.getElementById("meta").textContent = data.through_week >= 18
      ? "Final regular season stats"
      : `Regular season, updated through Week ${data.through_week}`;

    const byAbbr = Object.fromEntries(data.teams.map(t => [t.abbr, t]));
    const tpl = document.getElementById("team-tpl");
    wrap.innerHTML = "";
    cards = data.teams.map(t => {
      const node = tpl.content.firstElementChild.cloneNode(true);
      const rgb = hexToRgb(t.color);
      const barSeen = blend(rgb, BAR_A), dropSeen = blend(rgb, DROP_A);
      const dropInk = inkFor(dropSeen);
      node.style.setProperty("--bar-bg", rgba(rgb, BAR_A));
      node.style.setProperty("--bar-ink", inkFor(barSeen));
      node.style.setProperty("--drop-bg", rgba(rgb, DROP_A));
      node.style.setProperty("--drop-ink", dropInk);
      node.style.setProperty("--drop-line", dropInk === "#fff" ? "rgba(255,255,255,.18)" : "rgba(0,0,0,.12)");
      node.style.setProperty("--drop-line-strong", dropInk === "#fff" ? "rgba(255,255,255,.4)" : "rgba(0,0,0,.3)");
      node.style.setProperty("--seam", luminance(barSeen) > 0.22 ? "rgba(0,0,0,.35)" : "rgba(255,255,255,.45)");
      node.querySelector('[data-side="team_qb"] .tab').textContent = `${t.short} Team QB`;
      node.setAttribute("aria-label", t.name);

      const [tq, aq] = node.querySelectorAll(".side");
      // Build each dropdown's table only the first time it's opened.
      const fill = () => {
        tq.querySelector(".bar-stats").innerHTML = statsHtml(t.team_qb.totals);
        aq.querySelector(".bar-stats").innerHTML = statsHtml(t.anti_qb.totals);
        // Dropdown tables are built only while open; closed ones are rebuilt next time they open.
        tq.querySelector(".drop").innerHTML = tq.open ? teamQbTable(t.team_qb.players) : "";
        aq.querySelector(".drop").innerHTML = aq.open ? antiQbTable(t.anti_qb.games, byAbbr) : "";
      };
      tq.addEventListener("toggle", () => {
        const d = tq.querySelector(".drop");
        if (tq.open && !d.innerHTML) d.innerHTML = teamQbTable(t.team_qb.players);
      });
      aq.addEventListener("toggle", () => {
        const d = aq.querySelector(".drop");
        if (aq.open && !d.innerHTML) d.innerHTML = antiQbTable(t.anti_qb.games, byAbbr);
      });
      return { t, node, fill };
    });

    draw();
    applyPct();
  }

  // ---- Controls that live outside the team list (set up once) ----
  const wrap = document.getElementById("teams");
  let cards = [];

  // Sorting: one button per side. Clicking the active one flips best/worst.
  // "Best" means the highest rating on either side: the best Team QB, or the best Anti-QB
  // (the QBs facing that defense did best, so the defense is the worst).
  const state = { side: "team_qb", bestFirst: true };
  const rating = (t, side) => t[side].totals.rating ?? 0;
  const btns = document.querySelectorAll(".sort-btn");
  const label = { team_qb: "Team QB", anti_qb: "Anti-QB" };
  function draw() {
    const dir = state.bestFirst ? -1 : 1;                 // best first = highest rating first
    cards.slice()
      .sort((a, b) => dir * (rating(a.t, state.side) - rating(b.t, state.side)) || a.t.name.localeCompare(b.t.name))
      .forEach(c => wrap.appendChild(c.node));
    btns.forEach(b => {
      const on = b.dataset.side === state.side;
      b.setAttribute("aria-pressed", on);
      b.textContent = on
        ? `${label[b.dataset.side]}: ${state.bestFirst ? "best \u2192 worst \u25BC" : "worst \u2192 best \u25B2"}`
        : `Sort by ${label[b.dataset.side]}`;
    });
  }
  btns.forEach(b => b.addEventListener("click", () => {
    if (state.side === b.dataset.side) state.bestFirst = !state.bestFirst;
    else { state.side = b.dataset.side; state.bestFirst = true; }
    draw();
  }));

  const pctBtn = document.getElementById("pct-toggle");
  function applyPct() {
    pctBtn.setAttribute("aria-pressed", SHOW_CMP_PCT);
    pctBtn.textContent = SHOW_CMP_PCT ? "Hide comp%" : "Show comp%";
    cards.forEach(c => c.fill());
  }
  pctBtn.addEventListener("click", () => {
    SHOW_CMP_PCT = !SHOW_CMP_PCT;
    try { localStorage.setItem("qb-show-pct", SHOW_CMP_PCT ? "1" : "0"); } catch (e) {}
    applyPct();
  });

  // ---- Seasons: data/seasons.json lists them; each season is data/<year>.json ----
  const tabsEl = document.getElementById("season-tabs");
  const cache = {};
  let seasons = [], shown = null;

  function loadSeason(year) {
    if (cache[year]) return Promise.resolve(cache[year]);
    return fetch(`data/${year}.json`, { cache: "no-cache" })
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(d => (cache[year] = d));
  }
  function drawTabs() {
    tabsEl.hidden = seasons.length < 2;          // only shown once there is a past season
    tabsEl.innerHTML = seasons.map(y =>
      `<a href="#${y}" class="season-tab" ${y === shown ? 'aria-current="page"' : ""}>${y}</a>`).join("");
  }
  function show(year) {
    if (!seasons.includes(year)) year = seasons[0];
    if (year === shown) return;
    loadSeason(year).then(d => { shown = year; render(d); drawTabs(); })
      .catch(() => fail(`Couldn't load the ${year} season.`));
  }
  window.addEventListener("hashchange", () => show(parseInt(location.hash.slice(1), 10)));

  function fail(msg) { document.getElementById("meta").textContent = msg; }

  fetch("data/seasons.json", { cache: "no-cache" })
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(idx => {
      seasons = idx.seasons.slice().sort((a, b) => b - a);   // newest first
      show(parseInt(location.hash.slice(1), 10));
    })
    .catch(() => fail("Couldn't load the data. If you opened this file directly, run a local server instead (see README)."));
})();
