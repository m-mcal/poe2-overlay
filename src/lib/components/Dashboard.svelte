<script lang="ts">
  // Dashboard: one glance at where the account stands and what to do next.
  // Everything here is read from the other tabs' state (Wealth, Maps, Gear,
  // Selling, Campaign rewards); clicking a card opens that tab.
  import { onMount } from 'svelte';
  import REWARDS_DATA from '#lib/data/rewards.json';
  import { CAMPAIGN_DATA } from '#lib/campaign.js';
  import { campaignProgress } from '#lib/campaignProgress.svelte.js';
  import { permanentRewards } from '#lib/permanentRewards.svelte.js';
  import { activeCharacter } from '#lib/activeCharacter.svelte.js';
  import { divineInEx, totalDiv, wealth } from '#lib/wealth.svelte.js';
  import { loadLeagueWindows, loadMaps, maps } from '#lib/maps.svelte.js';
  import { dayKey, fmtDur, inWindow, mapName, runMs } from '#lib/maps/mapRuns.js';
  import { entryVerdict, selling } from '#lib/selling.svelte.js';
  import {
    autoSync, effectiveProfile, gear, loadGear, pobStaleReasons, runUpgradeScan, syncFromAccount, syncFromPob, viewChar,
  } from '#lib/gear/gear.svelte.js';
  import { evalSet, rateSlots } from '#lib/gear/score.js';
  import { SCORE_REV } from '#lib/gear/profiles.js';
  import { dpsBothWays, type DpsBoth } from '#lib/gear/dps.js';
  import CharacterCard from './CharacterCard.svelte';
  import TrendChart, { type TrendSeries } from './TrendChart.svelte';
  import { GEAR_SLOT_LABEL, GEAR_SLOTS } from '#lib/gear/items.js';

  type Tab = 'wealth' | 'maps' | 'gear' | 'selling' | 'campaign-rewards' | 'guide';
  let { onopen }: { onopen?: (tab: Tab) => void } = $props();

  let now = $state(Date.now());
  onMount(() => {
    permanentRewards.load();
    campaignProgress.load();
    // Fresh gear when the dashboard opens: re-read this character's PoB build
    // (also applies the campaign resist rewards), and the account page if
    // that's the gear source.
    void loadGear().then(async () => {
      await syncFromPob(false, true);
      if (gear.source === 'account') await autoSync(60_000);
    });
    void loadMaps();
    void loadLeagueWindows();
    const t = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(t);
  });

  // ── account value ────────────────────────────────────────────────────────
  const worth = $derived.by(() => {
    void wealth.priceTick;
    return totalDiv(wealth.holdings);
  });
  const divEx = $derived.by(() => {
    void wealth.priceTick;
    return divineInEx();
  });
  /** Worth about a day ago, from the chart series. */
  const dayAgo = $derived.by(() => {
    const target = now - 24 * 3600_000;
    let best: number | null = null;
    let bestGap = Infinity;
    for (const [t, d] of wealth.series) {
      const gap = Math.abs(t - target);
      if (gap < bestGap) { bestGap = gap; best = d; }
    }
    return bestGap <= 8 * 3600_000 ? best : null;
  });
  const dayChange = $derived(dayAgo === null || !worth ? null : worth - dayAgo);

  // ── maps ─────────────────────────────────────────────────────────────────
  const leagueRuns = $derived(maps.current ? maps.runs.filter((r) => inWindow(r, maps.current!)) : maps.runs);
  const mapsToday = $derived(maps.runs.filter((r) => dayKey(r.t) === dayKey(now)).length);
  const leagueDay = $derived(maps.current ? Math.max(1, Math.ceil((now - maps.current.start) / 86400_000)) : 0);

  // ── small charts ─────────────────────────────────────────────────────────
  const CW = 300;
  const CH = 70;
  const CP = { l: 4, r: 4, t: 6, b: 6 };
  /** Account worth over the league (every sync), as a line. */
  const worthChart = $derived.by(() => {
    const pts = wealth.series.filter((p) => !maps.current || p[0] >= maps.current.start);
    if (pts.length < 2) return null;
    const t0 = pts[0][0];
    const t1 = pts[pts.length - 1][0];
    const vals = pts.map((p) => p[1]);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = hi - lo || hi || 1;
    const x = (t: number) => CP.l + ((t - t0) / (t1 - t0 || 1)) * (CW - CP.l - CP.r);
    const y = (v: number) => CP.t + (1 - (v - lo) / span) * (CH - CP.t - CP.b);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
    const area = `${line} L${x(t1).toFixed(1)},${CH - CP.b} L${x(t0).toFixed(1)},${CH - CP.b} Z`;
    const days = Math.max(1, Math.round((t1 - t0) / 86400_000));
    return { line, area, lo, hi, first: vals[0], last: vals[vals.length - 1], days };
  });
  /** Map time per run (last 60 runs), with the average of the last 10 as a line. */
  const AVG_OF = 10;
  const mapChart = $derived.by(() => {
    const pts = leagueRuns
      .map((r) => ({ r, ms: runMs(r, maps.open, maps.lastT) }))
      .filter((p) => p.ms >= 20_000)
      .slice(-60);
    if (pts.length < 2) return null;
    const sorted = pts.map((p) => p.ms).sort((a, b) => a - b);
    const yMax = Math.max(60_000, sorted[Math.floor((sorted.length - 1) * 0.95)]);
    const x = (i: number) => CP.l + (i / (pts.length - 1)) * (CW - CP.l - CP.r);
    const y = (ms: number) => CP.t + (1 - Math.min(ms, yMax) / yMax) * (CH - CP.t - CP.b);
    const avg = pts.map((_, i) => {
      const win = pts.slice(Math.max(0, i - AVG_OF + 1), i + 1);
      return win.reduce((a, p) => a + p.ms, 0) / win.length;
    });
    return {
      dots: pts.map((p, i) => ({ x: x(i), y: y(p.ms), over: p.ms > yMax, title: `${mapName(p.r.area)}: ${fmtDur(p.ms)}` })),
      line: avg.map((a, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(a).toFixed(1)}`).join(' '),
      lastAvg: avg[avg.length - 1],
      firstAvg: avg[Math.min(avg.length - 1, AVG_OF - 1)],
      count: pts.length,
    };
  });
  const mapTimeToday = $derived(
    maps.runs.filter((r) => dayKey(r.t) === dayKey(now)).reduce((a, r) => a + runMs(r, maps.open, maps.lastT), 0),
  );

  // ── selling ──────────────────────────────────────────────────────────────
  const reprice = $derived.by(() => {
    void selling.tick;
    return selling.entries.filter((e) => ['lower', 'raise'].includes(entryVerdict(e).advice));
  });

  // ── character + gear ─────────────────────────────────────────────────────
  const ch = $derived(viewChar());
  const level = $derived(activeCharacter.current?.level ?? (Object.keys(ch.set).length ? ch.base.level : 0));
  const charName = $derived(activeCharacter.current?.name ?? (ch.name || ''));
  const prof = $derived(effectiveProfile());
  const hasGear = $derived(Object.keys(ch.set).length > 0);
  const resists = $derived.by(() => {
    if (!hasGear) return null;
    const r = evalSet(GEAR_SLOTS.map((s) => ch.set[s]), prof, ch.base).res;
    const short = (['fireRes', 'coldRes', 'lightRes'] as const)
      .filter((k) => r[k] < prof.resCap)
      .map((k) => `${k === 'fireRes' ? 'Fire' : k === 'coldRes' ? 'Cold' : 'Lightning'} ${Math.round(r[k])}%`);
    return { short, chaos: Math.round(r.chaosRes) };
  });
  /** Weakest slots (the Gear tab's rating), lowest first. */
  const weakest = $derived.by(() => {
    if (!hasGear) return [];
    return rateSlots(ch.set, prof, ch.base)
      .sort((a, b) => a.rating - b.rating)
      .slice(0, 3);
  });
  /** Best upgrades from the last trade scan, if one ran since the app started. */
  const found = $derived.by(() => {
    const p = gear.scan.plan;
    if (!p) return [];
    return [...p.singles, ...p.combos].sort((a, b) => b.gainPct - a.gainPct).slice(0, 3);
  });

  /** DPS per PoB save for the three skills saved last, each with and without fight bonuses. */
  const dpsSeries = $derived.by((): TrendSeries[] => {
    const pts = ch.dps ?? [];
    const recent = [...new Set([...pts].reverse().map((p) => p.skill))].slice(0, 3);
    return [...new Set(pts.map((p) => p.skill))].filter((s) => recent.includes(s)).flatMap((name) => {
      const both = dpsBothWays(pts, name);
      const line = (kind: string, own: DpsBoth[], dash: boolean): TrendSeries => ({
        name, kind, dash,
        points: own.map((p, i) => {
          const prev = own[i - 1];
          const split = !!prev && !prev.est && !p.est && prev.cfg !== p.cfg;
          return {
            t: p.t, v: p.dps, split, est: p.est,
            when: p.rough ? `About ${new Date(p.t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : undefined,
            notes: [`Level ${p.level}`, ...(p.rough ? ['Rough figure'] : []), ...(p.est ? ['~ = estimate, not in that save'] : []), ...(p.withSigil ? [`PoB shows ${Math.round(p.withSigil / 1000)}k: it also counts Sigil of Power`] : []), ...(split ? ['Different fight bonuses ticked in PoB'] : [])],
          };
        }),
      });
      return [line('in a fight', both.fight, false), line('no bonuses', both.plain, true)].filter((s) => s.points.length);
    });
  });
  const sigilLeftOut = $derived((ch.dps ?? []).some((p) => p.withSigil));
  /** Gear score each time it changed, from the Gear tab's Progress log. */
  const scoreSeries = $derived.by((): TrendSeries[] => {
    // Life 0 = gear read before the overlay understood PoB's newer item format
    // (every stat came out as 0), so the score is wrong.
    const pts = ch.history.filter((h) => h.rev === SCORE_REV && h.score > 0 && h.life > 0).filter((h, i, a) => !i || h.score !== a[i - 1].score);
    if (!pts.length) return [];
    return [{
      name: 'Gear score',
      points: pts.map((h) => ({ t: h.t, v: h.score, notes: [`Level ${h.level} · ${h.life} life, ${h.es} ES from gear`] })),
    }];
  });

  let gearBusy = $state(false);
  async function syncGear() {
    gearBusy = true;
    try {
      if (gear.source === 'account') await syncFromAccount(true);
      else await syncFromPob(true);
    } finally {
      gearBusy = false;
    }
  }
  /** Where the gear shown came from, and how old it is. */
  const gearAge = $derived.by(() => {
    void now;
    if (!hasGear) return '';
    if (gear.source === 'account') return `Gear from your account, synced ${ago(ch.syncedAt ?? 0)}.`;
    return ch.pob ? `Gear from Path of Building (${ch.pob.file}), saved ${ago(ch.pob.savedAt)}.` : 'Gear from Path of Building.';
  });
  const gearStale = $derived.by(() => {
    void now;
    if (!hasGear) return '';
    if (gear.source === 'account') {
      return ch.syncedAt && now - ch.syncedAt > 30 * 60_000 ? 'Account gear is over 30 min old.' : '';
    }
    const r = pobStaleReasons();
    const hours = ch.pob ? (now - ch.pob.savedAt) / 3600_000 : 0;
    if (r.length) return `PoB build may be out of date: ${r.join(', ')}.`;
    return hours >= 3 ? `PoB build saved ${Math.round(hours)}h ago. If you changed gear since, import in PoB and save (Ctrl+S).` : '';
  });

  // ── campaign rewards ─────────────────────────────────────────────────────
  type Reward = (typeof REWARDS_DATA.groups)[number]['rewards'][number];
  /** Highest act you've got past, from the campaign checklist, level and maps. */
  const actReached = $derived.by(() => {
    if (leagueRuns.length > 0 || level >= 65) return 99; // campaign finished
    let hi = 0;
    for (const act of CAMPAIGN_DATA) {
      if (act.temporary) continue;
      if (act.zones.some((z) => z.objectives.some((o) => campaignProgress.completed.has(o.id)))) hi = Math.max(hi, act.number);
    }
    return hi;
  });
  const campaignDone = $derived(actReached === 99);
  const MISSED_SHOWN = 8;
  const actNum = (r: Reward) => Number(/\d+/.exec(r.act)?.[0] ?? 0);
  function rewardLabel(r: Reward, groupId: string): string {
    if ('label' in r && r.label) return r.label as string;
    if (groupId === 'resistances' && 'element' in r) {
      const e = r.element as string;
      return `+${r.value}% ${e[0].toUpperCase()}${e.slice(1)} res`;
    }
    if (groupId === 'skill_points') return `+${r.value} passive points`;
    if (groupId === 'spirit') return `+${r.value} Spirit`;
    return r.value ? `+${r.value}` : '';
  }
  /** Rewards from acts you're already past that aren't ticked as collected. */
  const missed = $derived.by(() => {
    const out: { id: string; label: string; source: string; where: string; color: string }[] = [];
    // Past the campaign there's nothing left to pick up on this character.
    if (campaignDone) return out;
    for (const g of REWARDS_DATA.groups) {
      for (const r of g.rewards) {
        if (permanentRewards.collected.has(r.id)) continue;
        if (!campaignDone && actNum(r) >= actReached) continue;
        out.push({
          id: r.id,
          label: rewardLabel(r, g.id),
          source: r.source,
          where: `${r.act}, ${r.location}`,
          color: 'element' in r && r.element ? (({ cold: '#93c5fd', fire: '#fca5a5', lightning: '#fde68a' }) as Record<string, string>)[r.element as string] ?? g.color : g.color,
        });
      }
    }
    return out;
  });

  // ── to do ────────────────────────────────────────────────────────────────
  const todo = $derived.by(() => {
    const out: { text: string; tab: Tab }[] = [];
    if (gearStale) out.push({ text: gearStale, tab: 'gear' });
    if (resists?.short.length) out.push({ text: `Cap your resists: ${resists.short.join(', ')} (want ${prof.resCap}%)`, tab: 'gear' });
    if (missed.length) {
      const pts = missed.filter((m) => m.id.startsWith('sp_')).length * 2;
      out.push({ text: `${missed.length} campaign reward${missed.length === 1 ? '' : 's'} may be missing${pts ? ` (incl. ${pts} passive points)` : ''}`, tab: 'campaign-rewards' });
    }
    if (reprice.length) out.push({ text: `${reprice.length} listing${reprice.length === 1 ? '' : 's'} to reprice`, tab: 'selling' });
    if (found.length) out.push({ text: `${found.length} upgrade${found.length === 1 ? '' : 's'} found in budget`, tab: 'gear' });
    else if (weakest[0] && weakest[0].rating < 0.5) out.push({ text: `Weakest slot: ${GEAR_SLOT_LABEL[weakest[0].slot]} (${Math.round(weakest[0].rating * 100)}%)`, tab: 'gear' });
    if (!wealth.holdings.syncedAt) out.push({ text: 'Set your account on the Wealth tab to track its value', tab: 'wealth' });
    if (!maps.path && maps.loaded) out.push({ text: 'Set Client.txt in Settings → Log file to count maps', tab: 'maps' });
    return out;
  });

  const fmt = (n: number, d = 1) => (Math.abs(n) >= 100 ? Math.round(n).toLocaleString() : n.toFixed(d));
  function ago(t: number): string {
    if (!t) return 'never';
    const m = Math.round((now - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  }
  const open = (t: Tab) => onopen?.(t);
</script>

<div class="dash">
  <div class="d-tiles">
    <button class="d-tile big" type="button" onclick={() => open('wealth')} title="Open the Wealth tab">
      <span class="d-num">{worth ? fmt(worth, 2) : '–'}<small> div</small></span>
      <span class="d-lbl">
        account value{#if worth && divEx}{' '}≈ {Math.round(worth * divEx).toLocaleString()} ex{/if}
      </span>
      {#if dayChange !== null}
        <span class="d-chg" class:up={dayChange > 0} class:down={dayChange < 0}>
          {dayChange >= 0 ? '▲' : '▼'} {fmt(Math.abs(dayChange), 2)} div in 24h
        </span>
      {:else}
        <span class="d-lbl">synced {ago(wealth.holdings.syncedAt)}</span>
      {/if}
    </button>

    <button class="d-tile" type="button" onclick={() => open('maps')} title="Open the Maps tab">
      <span class="d-num">{leagueRuns.length}</span>
      <span class="d-lbl">maps this league</span>
      <span class="d-lbl">{mapsToday} today{#if leagueDay}{' '}· day {leagueDay}{/if}</span>
    </button>

    <button class="d-tile" type="button" onclick={() => open('selling')} title="Open the Selling tab">
      <span class="d-num" class:warn={reprice.length > 0}>{selling.entries.length}</span>
      <span class="d-lbl">listed for sale</span>
      <span class="d-lbl">{reprice.length ? `${reprice.length} to reprice` : 'prices look fine'}</span>
    </button>

    {#if !hasGear}
    <button class="d-tile" type="button" onclick={() => open('gear')} title="Open the Gear tab">
      <span class="d-num">{level || '–'}</span>
      <span class="d-lbl">{charName ? `${charName}` : 'character level'}</span>
      <span class="d-lbl">
        {#if resists}{resists.short.length ? `${resists.short.length} resist${resists.short.length === 1 ? '' : 's'} uncapped` : 'resists capped'} · chaos {resists.chaos}%{:else}no gear loaded{/if}
      </span>
    </button>
    {/if}

    {#if divEx}
      <button class="d-tile" type="button" onclick={() => open('wealth')} title="Divine Orb price, from poe.ninja">
        <span class="d-num">{Math.round(divEx)}</span>
        <span class="d-lbl">ex per divine</span>
      </button>
    {/if}
  </div>

  {#if hasGear}
    <CharacterCard name={charName} {level} onopen={() => open('gear')} />
  {/if}

  {#if worthChart || mapChart || dpsSeries.length || scoreSeries.length}
    <div class="d-charts">
      {#if worthChart}
        <button class="d-chart" type="button" onclick={() => open('wealth')} title="Open the Wealth tab">
          <span class="d-chart-h">
            <span class="d-sec-t">Account worth</span>
            <span class="d-dim">
              {fmt(worthChart.first, 2)} → {fmt(worthChart.last, 2)} div over {worthChart.days} day{worthChart.days === 1 ? '' : 's'}
            </span>
          </span>
          <svg viewBox={`0 0 ${CW} ${CH}`} preserveAspectRatio="none" aria-hidden="true">
            <path d={worthChart.area} class="c-area" />
            <path d={worthChart.line} class="c-line" />
          </svg>
        </button>
      {/if}
      {#if mapChart}
        <button
          class="d-chart"
          type="button"
          onclick={() => open('maps')}
          title={`Last ${mapChart.count} maps: each dot is one map, the line is the average of the last ${AVG_OF}. Click to open the Maps tab.`}
        >
          <span class="d-chart-h">
            <span class="d-sec-t">Map time</span>
            <span class="d-dim">
              {fmtDur(mapChart.lastAvg)} a map lately · {fmtDur(mapTimeToday)} today
            </span>
          </span>
          <svg viewBox={`0 0 ${CW} ${CH}`} preserveAspectRatio="none" aria-hidden="true">
            {#each mapChart.dots as d, i (i)}
              <line x1={d.x} x2={d.x} y1={d.y} y2={d.y} class="c-dot" class:over={d.over}><title>{d.title}</title></line>
            {/each}
            <path d={mapChart.line} class="c-line" />
          </svg>
        </button>
      {/if}
      {#if dpsSeries.length}
        <TrendChart title="DPS" series={dpsSeries} caption={`Solid: in a fight (crits, Arcane Surge, enemy pinned). Dashed: no bonuses.${sigilLeftOut ? ' Sigil of Power not counted.' : ''}`} onopen={() => open('gear')} />
      {/if}
      {#if scoreSeries.length}
        <TrendChart title="Gear score" zoom series={scoreSeries} caption="Damage and defence from your gear only, one dot per change" onopen={() => open('gear')} />
      {/if}
    </div>
  {/if}

  <div class="d-cols">
    {#if todo.length}
      <div class="d-col">
        <div class="d-sec">What you could do next</div>
        {#each todo as t, i (i)}
          <button class="d-row link" type="button" onclick={() => open(t.tab)}>
            <span>{t.text}</span><span class="d-go">›</span>
          </button>
        {/each}
      </div>
    {/if}
    <div class="d-col">
      <div class="d-sec">
        <span title="Your weakest slots, until a search finds better ones">Possible upgrades</span>
        <button
          class="d-btn"
          type="button"
          disabled={gear.scan.running || !hasGear}
          onclick={() => void runUpgradeScan()}
          title="Search the trade site for upgrades within your Gear tab budget"
        >{gear.scan.running ? 'Searching…' : 'Find upgrades'}</button>
      </div>
      {#if gearAge}
        <p class="d-dim">
          {gearAge}
          <button class="d-link" type="button" disabled={gearBusy || gear.sync.running} onclick={() => void syncGear()}>
            {gearBusy || gear.sync.running ? 'Syncing…' : 'Sync gear'}
          </button>
        </p>
      {/if}
      {#if gear.scan.running}
        <p class="d-dim">{gear.scan.progress}</p>
      {/if}
      {#if found.length}
        {#each found as sw, i (i)}
          <button class="d-row link" type="button" onclick={() => open('gear')}>
            <span class="d-ell">{sw.picks.map((p) => `${GEAR_SLOT_LABEL[p.slot]}: ${p.item.name}`).join(' + ')}</span>
            <span class="d-val">+{Math.round(sw.gainPct * 100)}% · {fmt(sw.cost, 2)} div</span>
          </button>
        {/each}
        <p class="d-dim">From the trade search {ago(gear.scan.at)}, budget {fmt(gear.scan.budgetDiv, 2)} div.</p>
      {:else if weakest.length}
        {#each weakest as w (w.slot)}
          <button class="d-row link" type="button" onclick={() => open('gear')} title={w.issues.join('\n') || 'Rated against a good item for your level'}>
            <span class="d-ell">{GEAR_SLOT_LABEL[w.slot]}: {w.item?.name ?? 'empty'}{#if w.issues[0]} <span class="d-dim">({w.issues[0]})</span>{/if}</span>
            <span class="d-val" class:warn={w.rating < 0.5}>{Math.round(w.rating * 100)}%</span>
          </button>
        {/each}
      {:else}
        <p class="d-dim">No gear yet. It comes from Path of Building or your account on the Gear tab.</p>
      {/if}
      {#if gear.scan.error && !gear.scan.running}<p class="d-dim">{gear.scan.error}</p>{/if}
    </div>

    {#if !campaignDone}
    <div class="d-col">
      <div class="d-sec">
        Campaign rewards you may be missing
        <button class="d-btn" type="button" onclick={() => open('campaign-rewards')}>All rewards</button>
      </div>
      {#if missed.length}
        {#each missed.slice(0, MISSED_SHOWN) as r (r.id)}
          <div class="d-row" title={`${r.source}\n${r.where}`}>
            <span class="d-ell"><b style:color={r.color}>{r.label}</b> {r.source} <span class="d-dim">· {r.where}</span></span>
            <button class="d-tick" type="button" onclick={() => permanentRewards.toggle(r.id)} title="I have this one">Got it</button>
          </div>
        {/each}
        {#if missed.length > MISSED_SHOWN}
          <button class="d-row link" type="button" onclick={() => open('campaign-rewards')}>
            <span class="d-dim">+{missed.length - MISSED_SHOWN} more on the Campaign → Rewards list</span><span class="d-go">›</span>
          </button>
        {/if}
        <p class="d-dim">
          Acts before Act {actReached}: rewards not ticked yet. The overlay ticks them from the game log when it sees them, so some you already have may still show. Press "Got it" for those.
        </p>
      {:else}
        <p class="d-dim">{actReached ? 'Nothing missing from the acts you have done.' : 'Shows rewards you skipped once you are past their act.'}</p>
      {/if}
    </div>
    {/if}
  </div>
</div>

<style>
  .dash {
    display: flex;
    flex-direction: column;
    gap: 8px;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    color: var(--c-primary);
    font-size: 10px;
    padding-top: 4px;
  }
  .d-tiles { display: flex; flex-wrap: wrap; gap: 6px; }
  .d-tiles > * { flex: 1 1 auto; }
  .d-tile {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    background: var(--c-mid);
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 5px 9px;
    min-width: 78px;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .d-tile:hover { border-color: color-mix(in srgb, var(--c-accent) 50%, transparent); }
  .d-tile.big .d-num { color: var(--c-accent); font-size: 20px; }
  .d-num { font-size: 15px; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .d-num small { font-size: 10px; font-weight: 600; }
  .d-lbl, .d-dim { color: color-mix(in srgb, var(--c-primary) 55%, transparent); }
  .d-dim { margin: 0; line-height: 1.4; }
  .d-chg { font-variant-numeric: tabular-nums; }
  .up { color: #86efac; }
  .down { color: #fca5a5; }
  .warn { color: #fbbf24; }
  .d-sec {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-weight: 600;
    color: var(--c-accent);
    margin-bottom: 2px;
  }
  .d-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .d-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; }
  .d-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    background: var(--c-mid);
    border: 0;
    border-radius: 3px;
    padding: 3px 6px;
    color: inherit;
    font: inherit;
    text-align: left;
    min-width: 0;
  }
  .d-row.link { cursor: pointer; }
  .d-row.link:hover { background: color-mix(in srgb, var(--c-accent) 14%, var(--c-mid)); }
  .d-ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .d-val { white-space: nowrap; font-variant-numeric: tabular-nums; }
  .d-go { color: var(--c-accent); }
  .d-btn, .d-tick {
    background: transparent;
    border: 1px solid color-mix(in srgb, var(--c-accent) 55%, transparent);
    color: var(--c-accent);
    border-radius: 3px;
    font: inherit;
    font-weight: 500;
    padding: 1px 6px;
    cursor: pointer;
    white-space: nowrap;
  }
  .d-btn:disabled { opacity: 0.5; cursor: default; }
  .d-tick { flex: none; }
  .d-charts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(max(240px, 34%), 1fr));
    gap: 6px;
    flex: 1 0 auto;
  }
  /* Two columns at most; a third chart alone on its row takes all of it. */
  .d-charts > :global(:last-child:nth-child(odd)) { grid-column: 1 / -1; }
  .d-chart {
    display: flex;
    flex-direction: column;
    gap: 3px;
    background: var(--c-mid);
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 5px 8px;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 0;
  }
  .d-chart:hover { border-color: color-mix(in srgb, var(--c-accent) 50%, transparent); }
  /* Fills a card made taller by its neighbour or by a tall window. */
  .d-chart svg { width: 100%; height: 0; flex: 1 1 48px; min-height: 48px; display: block; }
  /* The page scrolls as a whole; cards and charts never squash to fit. */
  .dash > :global(*) { flex-shrink: 0; }
  .d-chart-h { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; flex-wrap: wrap; }
  .d-sec-t { font-weight: 600; color: var(--c-accent); }
  .c-line { fill: none; stroke: var(--c-accent); stroke-width: 1.8; vector-effect: non-scaling-stroke; }
  .c-area { fill: color-mix(in srgb, var(--c-accent) 16%, transparent); stroke: none; }
  /* Zero-length round-capped lines = dots that stay round in a stretched chart. */
  .c-dot { stroke: color-mix(in srgb, var(--c-primary) 40%, transparent); stroke-width: 4; stroke-linecap: round; vector-effect: non-scaling-stroke; }
  .c-dot.over { stroke: #d0644a; }
  .d-link {
    background: none;
    border: 0;
    padding: 0 2px;
    color: var(--c-accent);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
  .d-link:disabled { opacity: 0.6; cursor: default; }
</style>
