<script lang="ts">
  // Gear tab: what your character wears, how each slot rates for your build,
  // and trade-site upgrades within a share of your account worth.
  import { onMount } from 'svelte';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { activeCharacter } from '#lib/activeCharacter.svelte.js';
  import { tradeUrl } from '#lib/price/priceChecker.js';
  import { divineInEx, refreshPrices, totalDiv, wealth } from '#lib/wealth.svelte.js';
  import { BUILD_CHANGED_EVENT, loadStoredBuild, RARITY_COLOR, type PobItem } from '#lib/pob.js';
  import {
    budgetDiv, followCharacter, gear, importPob, loadGear, moveItem, recordItemText, removeItem,
    runUpgradeScan, saveBudget, setActive, setPools, setProfile, setSheetResists, viewChar,
    autoSync, syncFromAccount, syncFromPob, startPobWatch, setPobFolder, pobFolder, iconFor, loadUniqueIcons, setSource, type GearSource,
    effectiveProfile, pobStaleReasons,
  } from '#lib/gear/gear.svelte.js';
  import { GEAR_SLOT_LABEL, GEAR_SLOTS, parseGameItem, type GearItem, type GearSlot } from '#lib/gear/items.js';
  import { DEFENCE_LABEL, PRESETS, presetById, type DefenceStyle, SCORE_REV } from '#lib/gear/profiles.js';
  import { activeSlots, compareItems, evalSet, rateSlots } from '#lib/gear/score.js';
  import { STATS, type StatKey } from '#lib/gear/stats.js';
  import type { Swap } from '#lib/gear/upgrades.js';

  type Section = 'gear' | 'skills' | 'upgrades' | 'progress' | 'build';
  let section = $state<Section>('gear');
  let pobInput = $state('');
  let pasteInput = $state('');
  let pasteSlot = $state<GearSlot | ''>('');
  let busy = $state(false);
  let error = $state('');
  let sheet = $state({ fireRes: 0, coldRes: 0, lightRes: 0, chaosRes: 0 });
  let editingSheet = $state(false);
  let expanded = $state<GearSlot | null>(null);
  let copiedId = $state('');
  let pobBusy = $state(false);
  let pobDir = $state('');
  async function syncNow() {
    error = '';
    if (gear.source === 'account') {
      await syncFromAccount(true);
      return;
    }
    pobBusy = true;
    try {
      await syncFromPob(true);
    } finally {
      pobBusy = false;
    }
  }
  /** Search the trade site for upgrades to just this slot. */
  function findFor(slot: GearSlot) {
    if (gear.scan.running) return;
    section = 'upgrades';
    void runUpgradeScan([slot]);
  }
  async function pickSource(src: GearSource) {
    if (src === gear.source) return;
    error = '';
    pobBusy = src === 'pob';
    try {
      await setSource(src);
    } finally {
      pobBusy = false;
    }
  }
  // Items planned in the build imported on the Build tab (PoB item set), by slot.
  let planned = $state<Record<string, PobItem>>({});
  function loadPlanned() {
    const b = loadStoredBuild();
    const set = b?.itemSets[b.activeItemSet] ?? b?.itemSets[0];
    planned = Object.fromEntries((set?.items ?? []).map((it) => [it.slot, it]));
  }

  const char = $derived.by(() => { void gear.active; void gear.characters; return viewChar(); });
  // Profile weights tuned to the skills in your PoB build.
  const prof = $derived.by(() => { void gear.profile; void char.skills; return effectiveProfile(); });
  const slots = $derived(activeSlots(char.set, prof));
  const ratings = $derived(rateSlots(char.set, prof, char.base, slots));
  const setEval = $derived(evalSet(slots.map((s) => char.set[s]), prof, char.base));
  const stale = $derived.by(() => { void char.pob; void char.set; void char.base.level; void gear.source; return pobStaleReasons(); });
  const tuned = $derived(Object.entries(prof.weights).filter(([k, v]) => (gear.profile.weights[k as StatKey] ?? 0) !== v));
  const filled = $derived(ratings.filter((r) => r.item));
  const weakest = $derived([...ratings].sort((a, b) => a.rating - b.rating)[0]?.slot);
  const divEx = $derived.by(() => { void wealth.priceTick; return divineInEx(); });
  const worth = $derived.by(() => { void wealth.priceTick; return totalDiv(wealth.holdings); });
  const budget = $derived.by(() => { void wealth.priceTick; void gear.budget.mode; void gear.budget.share; void gear.budget.fixedDiv; return budgetDiv(); });
  const plan = $derived(gear.scan.plan);
  // "Is this an upgrade?": items pasted from the game, compared against what you wear.
  let cmpText = $state('');
  let cmpError = $state('');
  let cmpList = $state<{ item: GearItem; text: string }[]>([]);
  const cmp = $derived(cmpList.length ? compareItems(char.set, cmpList.map((c) => c.item), prof, char.base) : null);
  function addCompare() {
    cmpError = '';
    const text = cmpText.trim();
    const item = text ? parseGameItem(text) : null;
    if (!item) {
      cmpError = "That doesn't look like a copied piece of gear. In game, hover the item and press Ctrl+C, then paste here.";
      return;
    }
    cmpList = [...cmpList.filter((c) => c.item.slot !== item.slot || item.slot === 'ring1'), { item, text }].slice(-4);
    cmpText = '';
  }
  async function pasteCompare() {
    try {
      cmpText = await navigator.clipboard.readText();
      addCompare();
    } catch {
      cmpError = 'Could not read the clipboard. Paste into the box with Ctrl+V instead.';
    }
  }
  function wearCompared() {
    if (!cmp) return;
    for (const r of cmp.removed) removeItem(r.slot);
    for (const pl of cmp.placed) {
      const src = cmpList.find((c) => c.item.name === pl.item.name && c.item.base === pl.item.base);
      if (src) recordItemText(src.text, pl.slot);
    }
    cmpList = [];
  }
  const ratingBySlot = $derived(Object.fromEntries(ratings.map((r) => [r.slot, r])) as Partial<Record<GearSlot, (typeof ratings)[number]>>);
  const selected = $derived<GearSlot | undefined>(expanded ?? weakest);
  const avgRating = $derived(ratings.length ? ratings.reduce((a, r) => a + Math.min(1, r.rating), 0) / ratings.length : 0);
  // Paper-doll layout, like the in-game equipment screen.
  const DOLL: { slot: GearSlot; area: string }[] = [
    { slot: 'weapon1', area: 'weap' }, { slot: 'helm', area: 'helm' }, { slot: 'offhand', area: 'off' },
    { slot: 'ring1', area: 'ring1' }, { slot: 'body', area: 'body' }, { slot: 'amulet', area: 'amu' },
    { slot: 'ring2', area: 'ring2' }, { slot: 'gloves', area: 'glove' }, { slot: 'belt', area: 'belt' },
    { slot: 'boots', area: 'boots' },
  ];

  const RES = [
    { k: 'fireRes', label: 'Fire', cls: 'fire' },
    { k: 'coldRes', label: 'Cold', cls: 'cold' },
    { k: 'lightRes', label: 'Lightning', cls: 'light' },
    { k: 'chaosRes', label: 'Chaos', cls: 'chaos' },
  ] as const;

  function fmtDiv(div: number): string {
    if (div >= 100) return `${Math.round(div)} div`;
    if (div >= 1) return `${div.toFixed(1)} div`;
    return divEx ? `${Math.max(1, Math.round(div * divEx))} ex` : `${div.toFixed(2)} div`;
  }
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const signed = (n: number) => `${n > 0 ? '+' : ''}${n}`;

  async function doImport() {
    error = '';
    busy = true;
    try {
      await importPob(pobInput);
      pobInput = '';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
  function doPaste() {
    error = '';
    const it = recordItemText(pasteInput, pasteSlot || undefined);
    if (it) pasteInput = '';
    else error = gear.message;
  }
  function openSheet() {
    sheet = { ...setEval.res };
    editingSheet = true;
  }
  function saveSheet() {
    setSheetResists({ ...sheet });
    editingSheet = false;
  }
  function pickPreset(id: string) {
    setProfile(presetById(id));
  }
  function setDefence(d: DefenceStyle) {
    setProfile({ ...gear.profile, defence: d });
  }
  function setWeight(k: StatKey, v: number) {
    setProfile({ ...gear.profile, weights: { ...gear.profile.weights, [k]: Number.isFinite(v) ? v : 0 } });
  }
  async function copyWhisper(id: string, text?: string) {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    copiedId = id;
    setTimeout(() => (copiedId = ''), 1500);
  }
  function resAfter(s: Swap) {
    return RES.map((r) => ({ ...r, v: s.after.res[r.k], before: s.before.res[r.k] }));
  }
  function capFor(k: string) {
    return k === 'chaosRes' ? gear.profile.chaosTarget : gear.profile.resCap;
  }

  onMount(() => {
    loadPlanned();
    window.addEventListener(BUILD_CHANGED_EVENT, loadPlanned);
    void (async () => {
      await loadGear();
      await followCharacter(activeCharacter.current?.name, activeCharacter.current?.level);
      startPobWatch();
      void loadUniqueIcons();
      pobDir = await pobFolder();
      void autoSync();
      await refreshPrices();
    })();
    return () => window.removeEventListener(BUILD_CHANGED_EVENT, loadPlanned);
  });
</script>

{#snippet swapCard(s: Swap, kind: string)}
  <div class="g-swap">
    <div class="g-swap-head">
      <span class="g-gain">+{Math.round(s.gain)} pts ({pct(s.gainPct)} better)</span>
      <span class="g-cost">{fmtDiv(s.cost)}</span>
      {#if kind}<span class="g-tag">{kind}</span>{/if}
    </div>
    {#each s.picks as c (c.id)}
      <div class="g-pick">
        <span class="g-slot-label">{GEAR_SLOT_LABEL[c.slot]}</span>
        {#if iconFor(c.item)}<img class="g-pick-icon" src={iconFor(c.item)} alt="" loading="lazy" />{/if}
        <span class="g-item-name" style:color={RARITY_COLOR[c.item.rarity]}>{c.item.name}</span>
        <span class="g-dim">{c.item.base !== c.item.name ? c.item.base : ''}</span>
        <span class="g-price">{c.price.amount} {c.price.currency}</span>
        <span class="g-pick-actions">
          {#if c.whisper}<button class="g-btn" onclick={() => copyWhisper(c.id, c.whisper)} title="Copy the whisper to paste in game">{copiedId === c.id ? 'Copied' : 'Whisper'}</button>{/if}
          <button class="g-btn" onclick={() => openUrl(tradeUrl(c.searchId))} title="Open this search on the trade site">Trade ↗</button>
        </span>
      </div>
      <div class="g-mods">{c.item.mods.join(' · ')}</div>
    {/each}
    <div class="g-res-row">
      {#each resAfter(s) as r (r.k)}
        <span class="g-res-chip {r.cls}" class:under={r.v < capFor(r.k)}>
          {r.label} {r.v}%{#if r.v !== r.before}<small> ({signed(r.v - r.before)})</small>{/if}
        </span>
      {/each}
    </div>
    <div class="g-diff">
      {#each s.diff.slice(0, 10) as d (d.key)}
        <span class:up={d.delta > 0} class:down={d.delta < 0}>{signed(d.delta)} {d.label}</span>
      {/each}
    </div>
  </div>
{/snippet}

<div class="gear">
  <div class="g-head">
    <div class="g-who">
      <select value={gear.active} onchange={(e) => setActive((e.target as HTMLSelectElement).value)} title="Character">
        {#each Object.keys(gear.characters).length ? Object.keys(gear.characters) : [gear.active] as n (n)}
          <option value={n}>{n}</option>
        {/each}
      </select>
      <span class="g-dim">Level {char.base.level}</span>
    </div>
    <div class="g-src" role="group" aria-label="Gear source">
      <button class="g-src-btn" class:on={gear.source === 'pob'} disabled={gear.sync.running || pobBusy} onclick={() => pickSource('pob')}
        title="Take gear from the build you save in Path of Building (checked every minute)">PoB</button>
      <button class="g-src-btn" class:on={gear.source === 'account'} disabled={gear.sync.running || pobBusy} onclick={() => pickSource('account')}
        title="Take gear from your pathofexile2.com account page">Account</button>
    </div>
    <button class="g-btn g-primary" disabled={gear.sync.running || pobBusy} onclick={syncNow}
      title={gear.source === 'pob' ? 'Re-read your saved Path of Building build' : 'Read your gear from your pathofexile2.com account page'}>
      {gear.sync.running || pobBusy ? 'Syncing…' : 'Sync gear'}
    </button>
    {#if char.syncedAt}<span class="g-dim" title={gear.source === 'account' ? 'Re-read from your account page every 5 minutes and after you change area' : 'Re-read whenever you save the build in Path of Building'}>synced {new Date(char.syncedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>{/if}
    <div class="g-score" title="Whole set, resistances counted up to the cap">
      <span class="g-score-val">{Math.round(setEval.value)}</span>
      <span class="g-dim">gear score</span>
    </div>
    <div class="g-sections">
      {#each [['gear', 'Gear'], ['skills', 'Skills'], ['upgrades', 'Upgrades'], ['progress', 'Progress'], ['build', 'Profile']] as [id, label] (id)}
        <button class="g-range" class:active={section === id} onclick={() => (section = id as Section)}>{label}</button>
      {/each}
    </div>
  </div>

  <div class="g-res-row">
    {#each RES as r (r.k)}
      <span class="g-res-chip {r.cls}" class:under={setEval.res[r.k] < capFor(r.k)} title="Target {capFor(r.k)}%">
        {r.label} {setEval.res[r.k]}% / {capFor(r.k)}
      </span>
    {/each}
    <span class="g-dim">Life +{Math.round(setEval.gear.life ?? 0)} · ES {Math.round(setEval.gear.es ?? 0)} from gear</span>
    <button class="g-link" onclick={openSheet} title="Correct the resistances to match your character sheet">
      {char.baseSource === 'pob' ? 'from PoB' : char.baseSource === 'sheet' ? 'from your sheet' : char.baseSource === 'campaign' ? 'act penalty only, fix from sheet' : 'set from sheet'}
    </button>
  </div>
  {#if editingSheet}
    <form class="g-box g-sheet" onsubmit={(e) => { e.preventDefault(); saveSheet(); }}>
      <span>Resistances on your in-game character sheet now (the uncapped numbers in the tooltip if you're over cap):</span>
      <div class="g-row">
        {#each RES as r (r.k)}
          <label>{r.label} <input type="number" bind:value={sheet[r.k]} /></label>
        {/each}
        <button class="g-btn g-primary" type="submit">Save</button>
        <button class="g-btn" type="button" onclick={() => (editingSheet = false)}>Cancel</button>
      </div>
    </form>
  {/if}
  {#if gear.source === 'pob' && gear.pobStatus.found}<div class="g-dim">Following Path of Building build "{gear.pobStatus.found}". Save it in PoB after re-importing and this tab updates within a minute.</div>{/if}
  {#if gear.pobStatus.error}<div class="g-warn">{gear.pobStatus.error}</div>{/if}
  {#if gear.sync.status}<div class="g-note">{gear.sync.status}</div>{/if}
  {#if gear.sync.error}<div class="g-warn">{gear.sync.error}</div>{/if}
  {#if error || gear.message}
    <div class={error ? 'g-warn' : 'g-note'}>{error || gear.message}</div>
  {/if}
  {#if stale.length}
    <div class="g-warn g-stale" title="Skills and upgrade checks use your saved PoB build">
      Update Path of Building: {stale.join(', ')}. In PoB, Import/Export Build → Import character, then Ctrl+S.
    </div>
  {/if}

  <div class="g-body">
    {#if section === 'gear'}
      {#if !filled.length}
        <div class="g-box">
          <p><b>Easiest:</b> in Path of Building, import your character (Import/Export Build → Import character) and save the build. The overlay watches PoB's Builds folder and fills this tab in by itself, with your exact resistances.</p>
          <p>Or switch the source to <b>Account</b> to read your gear from your pathofexile2.com account page instead (sign in once in the window that opens).</p>
        </div>
      {/if}
      <div class="g-doll">
        {#each DOLL as cell (cell.slot)}
          {@const r = ratingBySlot[cell.slot]}
          <button
            class="g-cell"
            style:grid-area={cell.area}
            class:sel={selected === cell.slot}
            class:weak={cell.slot === weakest && filled.length > 0}
            class:low={r?.item && r.rating < 0.35}
            class:mid={r?.item && r.rating >= 0.35 && r.rating < 0.7}
            class:good={r?.item && r.rating >= 0.7}
            class:off={!r}
            class:tall={cell.slot === 'weapon1' || cell.slot === 'offhand' || cell.slot === 'body'}
            disabled={!r}
            title={r ? [`${GEAR_SLOT_LABEL[cell.slot]}${r.item ? `: ${r.item.name}` : ''}`, `${pct(r.rating)} of a well-rolled item for this slot at your level`, ...r.issues, 'Double-click to find upgrades for this slot'].join('\n') : 'Not used with a two-handed weapon'}
            onclick={() => (expanded = cell.slot)}
            ondblclick={() => findFor(cell.slot)}
          >
            <span class="g-cell-label">{GEAR_SLOT_LABEL[cell.slot]}</span>
            {#if r?.item && iconFor(r.item)}<img class="g-cell-icon" src={iconFor(r.item)} alt="" loading="lazy" />{/if}
            {#if r?.item}
              <span class="g-cell-name" style:color={RARITY_COLOR[r.item.rarity]}>{r.item.name}</span>
              <span class="g-cell-score">{pct(r.rating)}</span>
              <span class="g-bar"><span class="g-bar-fill" class:low={r.rating < 0.35} class:mid={r.rating >= 0.35 && r.rating < 0.7} style:width="{Math.min(100, r.rating * 100)}%"></span></span>
              {#if r.issues.length}<span class="g-cell-warn">⚠</span>{/if}
            {:else if r}
              <span class="g-dim">empty</span>
              <span class="g-cell-score">0%</span>
            {:else}
              <span class="g-dim">2-hander</span>
            {/if}
            {#if cell.slot === weakest && filled.length > 0}<span class="g-tag">weakest</span>{/if}
          </button>
        {/each}
        {#if filled.length}
          <div class="g-cell g-total" style:grid-area="total">
            <span class="g-cell-label">Overall</span>
            <span class="g-cell-score">{pct(avgRating)}</span>
          </div>
        {/if}
      </div>

      {#if selected && ratingBySlot[selected]}
        {@const r = ratingBySlot[selected]}
        <div class="g-slot" class:weak={r.slot === weakest && filled.length > 0}>
          <div class="g-slot-main">
            <span class="g-slot-label">{GEAR_SLOT_LABEL[r.slot]}</span>
            {#if r.item}<span class="g-item-name" style:color={RARITY_COLOR[r.item.rarity]}>{r.item.name}</span>{:else}<span class="g-dim">empty</span>{/if}
            <span class="g-pct">{pct(r.rating)}</span>
            <button class="g-btn g-primary g-find" disabled={gear.scan.running} onclick={() => findFor(r.slot)}
              title="Search the trade site for a better {GEAR_SLOT_LABEL[r.slot].toLowerCase()} within your budget">
              {gear.scan.running ? 'Searching…' : `Find ${r.item ? 'upgrades' : 'one'}`}
            </button>
          </div>
          {#if r.issues.length}<div class="g-issues">{r.issues.join(' · ')}</div>{/if}
          <div class="g-detail">
            {#if r.item}
              <div class="g-dim">{r.item.base}{r.item.levelReq ? ` · level ${r.item.levelReq}` : ''} · worth {Math.round(r.value)} pts, set loses {Math.round(r.marginal)} without it</div>
              <div class="g-mods">{[
                r.item.defences.es ? `Energy Shield ${r.item.defences.es}` : '',
                r.item.defences.evasion ? `Evasion ${r.item.defences.evasion}` : '',
                r.item.defences.armour ? `Armour ${r.item.defences.armour}` : '',
                ...r.item.mods,
              ].filter(Boolean).join(' · ')}</div>
            {/if}
            {#if gear.profile.targets[r.slot]}<div class="g-target">Build target: {gear.profile.targets[r.slot]}</div>{/if}
            {#if planned[r.slot]}
              <div class="g-target">
                Build tab plan: <span style:color={RARITY_COLOR[planned[r.slot].rarity]}>{planned[r.slot].name}</span>
                {planned[r.slot].base !== planned[r.slot].name ? `(${planned[r.slot].base})` : ''} · {planned[r.slot].mods.slice(0, 8).join(' · ')}
              </div>
            {/if}
            <div class="g-row">
              {#if r.item}
                {#if r.slot === 'ring1'}<button class="g-btn" onclick={() => moveItem('ring1', 'ring2')}>Swap rings</button>{/if}
                <button class="g-btn" onclick={() => removeItem(r.slot)}>Remove</button>
              {/if}
            </div>
          </div>
        </div>
      {/if}

      <div class="g-box g-compare">
        <h4>Is this an upgrade?</h4>
        <div class="g-dim">Hover an item in game (stash, trade, ground), press Ctrl+C, then paste it here. Add a wand and a focus together to compare them against your staff.</div>
        <textarea rows="2" bind:value={cmpText} placeholder="Item Class: Wands&#10;Rarity: Rare&#10;…" onpaste={() => setTimeout(addCompare, 0)}></textarea>
        <div class="g-row">
          <button class="g-btn g-primary" onclick={pasteCompare}>Paste from clipboard</button>
          {#if cmpText.trim()}<button class="g-btn" onclick={addCompare}>Add</button>{/if}
          {#if cmpList.length}<button class="g-btn" onclick={() => (cmpList = [])}>Clear</button>{/if}
        </div>
        {#if cmpError}<div class="g-warn">{cmpError}</div>{/if}
        {#if cmp}
          {#each cmp.placed as pl, i (i)}
            <div class="g-cmp-line">
              <span class="g-slot-label">{GEAR_SLOT_LABEL[pl.slot]}</span>
              {#if iconFor(pl.item)}<img class="g-pick-icon" src={iconFor(pl.item)} alt="" loading="lazy" />{/if}
              <span style:color={RARITY_COLOR[pl.item.rarity]}>{pl.item.name}</span>
              <span class="g-dim">replaces {pl.replaces ? pl.replaces.name : 'empty slot'}</span>
              <button class="g-x" title="Remove from comparison" onclick={() => (cmpList = cmpList.filter((c) => c.item.name !== pl.item.name || c.item.base !== pl.item.base))}>✕</button>
            </div>
          {/each}
          {#each cmp.removed as r (r.slot)}
            <div class="g-cmp-line"><span class="g-slot-label">{GEAR_SLOT_LABEL[r.slot]}</span><span class="g-dim">{r.name} comes off (two-handed weapon)</span></div>
          {/each}
          <div class="g-verdict" class:up={cmp.deltaPct > 0.01} class:down={cmp.deltaPct < -0.01}>
            {#if cmp.deltaPct > 0.01}Upgrade: {signed(Math.round(cmp.deltaPct * 100))}% overall gear score
            {:else if cmp.deltaPct < -0.01}Downgrade: {Math.round(cmp.deltaPct * 100)}% overall gear score
            {:else}About the same as what you wear{/if}
            <span class="g-dim">({Math.round(cmp.before.value)} → {Math.round(cmp.after.value)} pts)</span>
          </div>
          {#if cmp.diff.length}
            <div class="g-mods">{cmp.diff.slice(0, 14).map((d) => `${signed(d.delta)} ${d.label.replace(/^\+\s*/, "")}`).join(' · ')}</div>
          {/if}
          <div class="g-mods">Resistances after: {RES.map((r) => `${r.label} ${Math.round(cmp.after.res[r.k])}%`).join(' · ')}</div>
          {#each cmp.notes as n, i (i)}<div class="g-warn">{n}</div>{/each}
          {#if cmp.deltaPct > 0.01}<div class="g-row"><button class="g-btn" onclick={wearCompared}>I equipped these, update my gear</button></div>{/if}
        {/if}
      </div>

      <details class="g-box">
        <summary>Other ways to add gear (PoB code, paste an item)</summary>
        <div class="g-inner">
        <label for="g-pob">PoB code or pobb.in link of this character (replaces all slots, sets resistances)</label>
        <div class="g-row">
          <input id="g-pob" bind:value={pobInput} placeholder="eNrtfWl…" />
          <button class="g-btn g-primary" disabled={!pobInput.trim() || busy} onclick={doImport}>{busy ? '…' : 'Import'}</button>
        </div>
        <label for="g-paste">Or paste one item (Ctrl+C on it in game)</label>
        <textarea id="g-paste" rows="3" bind:value={pasteInput} placeholder="Item Class: Helmets&#10;Rarity: Rare&#10;…"></textarea>
        <div class="g-row">
          <select bind:value={pasteSlot}>
            <option value="">Slot from item</option>
            {#each GEAR_SLOTS as s (s)}<option value={s}>{GEAR_SLOT_LABEL[s]}</option>{/each}
          </select>
          <button class="g-btn g-primary" disabled={!pasteInput.trim()} onclick={doPaste}>Add</button>
        </div>
        </div>
      </details>

    {:else if section === 'upgrades'}
      <div class="g-box">
        <div class="g-row g-wrap">
          <label>
            Budget
            <select bind:value={gear.budget.mode} onchange={saveBudget}>
              <option value="share">share of account worth</option>
              <option value="fixed">fixed amount</option>
            </select>
          </label>
          {#if gear.budget.mode === 'share'}
            <label>
              <input type="range" min="0.05" max="1" step="0.05" bind:value={gear.budget.share} onchange={saveBudget} />
              {pct(gear.budget.share)} of {fmtDiv(worth)}
            </label>
          {:else}
            <label><input type="number" min="0" step="0.5" bind:value={gear.budget.fixedDiv} onchange={saveBudget} /> div</label>
          {/if}
          <b>= {fmtDiv(budget)}</b>
        </div>
        <div class="g-row g-wrap">
          <label><input type="checkbox" bind:checked={gear.budget.wearableNow} onchange={saveBudget} /> Only items I can wear at level {char.base.level}</label>
          <label><input type="checkbox" checked={gear.budget.status === 'securable'} onchange={(e) => { gear.budget.status = (e.target as HTMLInputElement).checked ? 'securable' : 'online'; saveBudget(); }} /> Instant buyout only</label>
          <button class="g-btn g-primary" disabled={gear.scan.running || !filled.length} onclick={() => runUpgradeScan()}>
            {gear.scan.running ? 'Searching…' : 'Find upgrades'}
          </button>
        </div>
        <div class="g-dim">
          Searches each slot for items that score higher for {gear.profile.name}, on {DEFENCE_LABEL[gear.profile.defence]} bases, then checks every swap against your whole set so resistances stay capped. Takes about a minute (trade site rate limits).
        </div>
      </div>
      {#if gear.scan.progress}<div class="g-note">{gear.scan.progress}</div>{/if}
      {#if gear.scan.error}<div class="g-warn">{gear.scan.error}</div>{/if}

      {#if plan}
        {#if !plan.singles.length && !plan.combos.length}
          <div class="g-box">
            No upgrade within {fmtDiv(gear.scan.budgetDiv)} keeps your resistances and defences. Try a bigger budget, or untick "instant buyout only".
            <div class="g-dim">What each search found (listings · checked · priced · in budget · better · would break defences):</div>
            {#each Object.entries(gear.scan.report) as [sl, r] (sl)}
              <div class="g-dim">{GEAR_SLOT_LABEL[sl as GearSlot]}: {r.error ? `failed: ${r.error}` : `${r.total} · ${r.fetched} · ${r.priced} · ${r.inBudget} · ${r.better} · ${r.blocked}`}</div>
            {/each}
          </div>
        {/if}
        {#if plan.combos.length}
          <h4>Swap several pieces</h4>
          <div class="g-dim">Spreading resistances over cheaper pieces beats any single swap here.</div>
          {#each plan.combos as s, i (i)}{@render swapCard(s, `${s.picks.length} pieces`)}{/each}
        {/if}
        {#if plan.singles.length}
          <h4>Best single upgrades</h4>
          {#each plan.singles.slice(0, 5) as s, i (i)}{@render swapCard(s, '')}{/each}
        {/if}
        {#if plan.value.length}
          <h4>Most improvement per divine</h4>
          {#each plan.value.slice(0, 3) as s, i (i)}{@render swapCard(s, '')}{/each}
        {/if}
        {#if plan.blocked.length}
          <details class="g-box">
            <summary>Bigger upgrades that break your defences on their own ({plan.blocked.length})</summary>
            <div class="g-inner">
            {#each plan.blocked as b, i (i)}
              <div class="g-warn">{b.problems.join(', ')}</div>
              {@render swapCard(b, '')}
            {/each}
            </div>
          </details>
        {/if}
        <div class="g-dim">Checked {gear.scan.candidates.length} listings across {Object.keys(gear.scan.searches).length} slots{Object.values(gear.scan.report).filter((r) => r?.error).length ? ` (${Object.values(gear.scan.report).filter((r) => r?.error).length} failed)` : ''}, budget {fmtDiv(gear.scan.budgetDiv)}.</div>
      {/if}

    {:else if section === 'skills'}
      {#if !char.skills?.length}
        <div class="g-box">Skills come from your Path of Building build. In PoB, import your character (Import/Export Build → Import character) and save it (Ctrl+S); this tab picks it up within a minute.</div>
      {:else}
        <div class="g-dim">From {char.pob?.file ?? 'PoB'}{char.pob ? `, saved ${new Date(char.pob.savedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} at level ${char.pob.level}` : ''}.</div>
        {#each char.skills as sk (sk.name)}
          <div class="g-skill" class:main={sk.main}>
            <div class="g-skill-head">
              <span class="g-skill-name">{sk.main ? '★ ' : ''}{sk.name}</span>
              <span class="g-dim">{sk.level ? `lvl ${sk.level}` : ''}{sk.quality ? ` · ${sk.quality}%` : ''}{sk.kind === 'spirit' ? ' · spirit' : ''}</span>
              {#if sk.tags.length}<span class="g-skill-tags">{sk.tags.filter((t) => !['area', 'duration', 'sustained', 'payoff', 'conditional'].includes(t)).join(' · ')}</span>{/if}
            </div>
            {#if sk.supports.length}
              <div class="g-skill-sup">{#each sk.supports as su, i (i)}<span>{su.name}{su.level && su.level > 1 ? ` ${su.level}` : ''}{su.quality ? `/${su.quality}%` : ''}</span>{/each}</div>
            {/if}
          </div>
        {/each}
        {#if tuned.length}
          <div class="g-dim">Upgrade checks are tuned to your main skill: {tuned.map(([k, v]) => `${STATS.find((s) => s.key === k)?.label ?? k} ${v ? `→ ${v}` : 'ignored'}`).join(' · ')}.</div>
        {/if}
      {/if}

    {:else if section === 'progress'}
      {#if char.history.length}
        <table class="g-table">
          <thead><tr><th>When</th><th>Lvl</th><th>Score</th><th>Life</th><th>ES</th><th>F/C/L/Ch res</th></tr></thead>
          <tbody>
            {#each [...char.history].reverse().slice(0, 30) as h, i (i)}
              <tr>
                <td>{new Date(h.t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                <td>{h.level}</td>
                <td title={h.rev === SCORE_REV ? undefined : 'Scored the old way, so not comparable with newer scores'}>{h.rev === SCORE_REV ? h.score : '–'}</td>
                <td>{h.life}</td>
                <td>{h.es}</td>
                <td>{h.res.join(' / ')}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else}
        <div class="g-box">Your gear score, life, ES and resistances are logged here each time your gear or level changes.</div>
      {/if}

    {:else if section === 'build'}
      <div class="g-box">
        <div class="g-row g-wrap">
          <label>Profile
            <select value={PRESETS.find((p) => p.name === gear.profile.name)?.id ?? ''} onchange={(e) => pickPreset((e.target as HTMLSelectElement).value)}>
              {#each PRESETS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
            </select>
          </label>
          <label>Defence
            <select value={gear.profile.defence} onchange={(e) => setDefence((e.target as HTMLSelectElement).value as DefenceStyle)}>
              {#each Object.entries(DEFENCE_LABEL) as [id, label] (id)}<option value={id}>{label}</option>{/each}
            </select>
          </label>
          <label>Res cap <input type="number" value={gear.profile.resCap} onchange={(e) => setProfile({ ...gear.profile, resCap: Number((e.target as HTMLInputElement).value) || 75 })} /></label>
          <label>Chaos target <input type="number" value={gear.profile.chaosTarget} onchange={(e) => setProfile({ ...gear.profile, chaosTarget: Number((e.target as HTMLInputElement).value) || 0 })} /></label>
        </div>
        <div class="g-row g-wrap">
          <label>Total life <input type="number" value={char.base.lifePool} onchange={(e) => setPools(Number((e.target as HTMLInputElement).value), char.base.esPool)} /></label>
          <label>Total ES <input type="number" value={char.base.esPool} onchange={(e) => setPools(char.base.lifePool, Number((e.target as HTMLInputElement).value))} /></label>
          <span class="g-dim">Used to value "% increased maximum Life/ES".</span>
        </div>
        <div class="g-row g-wrap">
          <label>Path of Building builds folder <input class="g-wide" bind:value={pobDir} placeholder="Documents\Path of Building (PoE2)\Builds" /></label>
          <button class="g-btn" onclick={() => { setPobFolder(pobDir); void syncFromPob(true); }}>Use folder</button>
        </div>
        {#if gear.profile.source}<div class="g-dim">Targets from {gear.profile.source}.</div>{/if}
      </div>
      <div class="g-box">
        <div class="g-dim">Points per 1 of each stat (1 point is about 1 Energy Shield on gear). Resistances only count up to the cap.</div>
        <div class="g-weights">
          {#each STATS as s (s.key)}
            <label class:zero={!gear.profile.weights[s.key]}>
              <span>{s.label}</span>
              <input type="number" step="0.1" value={gear.profile.weights[s.key] ?? 0} onchange={(e) => setWeight(s.key, Number((e.target as HTMLInputElement).value))} />
            </label>
          {/each}
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  .gear {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    gap: 4px;
    color: var(--c-primary);
    font-size: 9px;
  }
  .g-head {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    padding-top: 2px;
  }
  .g-who {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .g-score {
    display: flex;
    align-items: baseline;
    gap: 4px;
  }
  .g-score-val {
    font-size: 13px;
    font-weight: 600;
  }
  .g-sections {
    margin-left: auto;
    display: flex;
    gap: 2px;
  }
  .g-range {
    background: none;
    border: none;
    color: var(--c-accent);
    cursor: pointer;
    font-size: 9px;
    padding: 2px 6px;
    border-radius: 3px;
  }
  .g-range.active {
    background: var(--c-muted);
    color: var(--c-primary);
  }
  .g-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .g-box {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 5px 7px;
    line-height: 1.35;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .g-box p {
    margin: 0;
  }
  .g-inner {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 6px;
  }
  .g-box summary {
    cursor: pointer;
    color: var(--c-accent);
  }
  .g-row {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .g-wrap {
    flex-wrap: wrap;
  }
  .g-row input:not([type='checkbox']):not([type='range']),
  .g-box textarea,
  select {
    background: var(--c-bg);
    color: var(--c-primary);
    border: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 10px;
  }
  .g-row input[type='number'] {
    width: 64px;
  }
  .g-wide {
    width: 280px !important;
  }
  #g-pob {
    flex: 1;
    min-width: 0;
  }
  .g-box textarea {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    font-family: inherit;
  }
  label {
    color: var(--c-accent);
    font-size: 9px;
  }
  .g-btn {
    background: var(--c-muted);
    color: var(--c-primary);
    border: none;
    border-radius: 4px;
    height: 22px;
    padding: 0 8px;
    cursor: pointer;
    font-size: 9px;
    white-space: nowrap;
  }
  .g-btn.g-primary {
    background: var(--c-red);
    color: var(--c-on-accent);
  }
  .g-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .g-link {
    background: none;
    border: none;
    color: var(--c-accent);
    text-decoration: underline;
    cursor: pointer;
    font-size: 9px;
    padding: 0;
  }
  .g-dim {
    color: var(--c-accent);
    font-size: 9px;
  }
  .g-warn {
    color: var(--c-warning);
  }
  .g-note {
    color: var(--c-accent);
  }
  .g-res-row {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    align-items: center;
  }
  .g-res-chip {
    padding: 1px 6px;
    border-radius: 3px;
    font-size: 9px;
    background: var(--c-mid);
    border-left: 3px solid;
  }
  .g-res-chip.fire { border-color: #d0542e; }
  .g-res-chip.cold { border-color: #4c8fd6; }
  .g-res-chip.light { border-color: #d8c23a; }
  .g-res-chip.chaos { border-color: #b24fc4; }
  .g-res-chip.under {
    color: var(--c-warning);
  }
  .g-doll {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    grid-template-areas:
      'weap .     helm  .     off'
      'weap ring1 body  amu   off'
      'weap .     body  ring2 off'
      'total glove belt boots .';
    gap: 3px;
    padding: 4px;
    max-width: 340px;
    background: var(--c-bg);
    border: 1px solid color-mix(in srgb, var(--c-accent) 18%, transparent);
    border-radius: 4px;
  }
  .g-cell {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    min-height: 40px;
    min-width: 0;
    padding: 2px;
    background: var(--c-mid);
    border: 1px solid color-mix(in srgb, var(--c-accent) 20%, transparent);
    border-radius: 3px;
    color: inherit;
    cursor: pointer;
    font-size: 8px;
    text-align: center;
  }
  .g-cell.tall {
    min-height: 84px;
  }
  .g-cell.good { border-color: color-mix(in srgb, var(--c-success) 70%, transparent); }
  .g-cell.mid { border-color: color-mix(in srgb, var(--c-warning) 70%, transparent); }
  .g-cell.low { border-color: color-mix(in srgb, var(--c-red-bright) 70%, transparent); }
  .g-cell.weak { box-shadow: 0 0 0 1px var(--c-warning); }
  .g-cell.sel { outline: 1px solid var(--c-primary); outline-offset: 1px; }
  .g-cell.off { opacity: 0.3; cursor: default; }
  .g-total { cursor: default; background: none; border-style: dashed; }
  .g-cell-icon {
    max-width: 90%;
    max-height: 26px;
    object-fit: contain;
  }
  .g-cell.tall .g-cell-icon {
    max-height: 62px;
  }
  .g-pick-icon {
    width: 20px;
    height: 20px;
    object-fit: contain;
    flex-shrink: 0;
  }
  .g-cell-label {
    color: var(--c-accent);
    font-size: 8px;
    line-height: 1;
  }
  /* Names live in the tooltip; the picture is the glanceable bit. */
  .g-cell-name {
    display: none;
  }
  .g-cell:not(:has(.g-cell-icon)) .g-cell-name {
    display: block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 8px;
  }
  .g-cell-score {
    font-size: 10px;
    font-weight: bold;
    line-height: 1.1;
  }
  .g-cell.good .g-cell-score { color: var(--c-success); }
  .g-cell.mid .g-cell-score { color: var(--c-warning); }
  .g-cell.low .g-cell-score { color: var(--c-red-bright); }
  .g-cell .g-bar { display: none; }
  .g-cell .g-tag { display: none; }
  .g-cell-warn {
    position: absolute;
    top: 1px;
    right: 2px;
    font-size: 8px;
    color: var(--c-warning);
  }
  .g-src {
    display: inline-flex;
    border: 1px solid var(--c-border, #4a3f2e);
    border-radius: 4px;
    overflow: hidden;
  }
  .g-src-btn {
    background: none;
    border: none;
    color: var(--c-primary);
    padding: 3px 9px;
    font-size: 9px;
    cursor: pointer;
  }
  .g-src-btn.on {
    background: var(--c-accent);
    color: var(--c-bg);
  }
  .g-find {
    margin-left: auto;
    padding: 1px 8px;
  }
  .g-stale { font-size: 10px; }
  .g-skill {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 3px 6px;
  }
  .g-skill.main { box-shadow: inset 2px 0 0 var(--c-red); }
  .g-skill-head {
    display: flex;
    gap: 6px;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .g-skill-name { font-weight: 600; }
  .g-skill-tags {
    margin-left: auto;
    font-size: 9px;
    color: var(--c-accent);
  }
  .g-skill-sup {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 8px;
    font-size: 10px;
    color: var(--c-accent);
    padding-left: 8px;
  }
  .g-compare textarea { width: 100%; }
  .g-cmp-line {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 10px;
  }
  .g-x {
    margin-left: auto;
    background: none;
    border: none;
    color: var(--c-primary);
    cursor: pointer;
  }
  .g-verdict {
    font-size: 12px;
    font-weight: bold;
  }
  .g-verdict.up { color: var(--c-success); }
  .g-verdict.down { color: var(--c-red-bright); }
  .g-slot {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 4px 8px;
  }
  .g-slot.weak {
    box-shadow: inset 0 0 0 1px var(--c-warning);
  }
  .g-slot-main {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    padding: 0;
    font-size: 10px;
    text-align: left;
  }
  .g-slot-label {
    width: 70px;
    flex-shrink: 0;
    color: var(--c-accent);
    font-size: 9px;
  }
  .g-item-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .g-bar {
    width: 80px;
    height: 6px;
    background: var(--c-bg);
    border-radius: 3px;
    overflow: hidden;
    flex-shrink: 0;
  }
  .g-bar-fill {
    display: block;
    height: 100%;
    background: var(--c-success);
  }
  .g-bar-fill.mid {
    background: var(--c-warning);
  }
  .g-bar-fill.low {
    background: var(--c-red-bright);
  }
  .g-pct {
    width: 34px;
    text-align: right;
    font-size: 9px;
  }
  .g-tag {
    font-size: 8px;
    padding: 0 5px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--c-warning) 25%, transparent);
    color: var(--c-warning);
  }
  .g-issues {
    color: var(--c-warning);
    font-size: 9px;
    padding-left: 78px;
  }
  .g-detail {
    padding: 4px 0 2px 78px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .g-mods {
    font-size: 9px;
    color: var(--c-primary);
    opacity: 0.85;
  }
  .g-target {
    font-size: 9px;
    color: var(--c-accent);
    font-style: italic;
  }
  h4 {
    margin: 6px 0 0;
    font-size: 10px;
    color: var(--c-accent);
  }
  .g-swap {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .g-swap-head {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .g-gain {
    color: var(--c-success);
    font-weight: 600;
  }
  .g-cost {
    margin-left: auto;
    font-weight: 600;
  }
  .g-pick {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .g-price {
    font-size: 9px;
    white-space: nowrap;
  }
  .g-pick-actions {
    display: flex;
    gap: 3px;
  }
  .g-diff {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 9px;
  }
  .up {
    color: var(--c-success);
  }
  .down {
    color: var(--c-red-bright);
  }
  .g-table {
    border-collapse: collapse;
    font-size: 9px;
  }
  .g-table th,
  .g-table td {
    padding: 2px 6px;
    text-align: left;
  }
  .g-table th {
    color: var(--c-accent);
    font-weight: normal;
  }
  .g-weights {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 3px 10px;
  }
  .g-weights label {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    color: var(--c-primary);
  }
  .g-weights label.zero {
    opacity: 0.55;
  }
  .g-weights input {
    width: 54px;
    background: var(--c-bg);
    color: var(--c-primary);
    border: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
    border-radius: 4px;
    padding: 2px 4px;
    font-size: 9px;
  }
  .g-sheet span {
    font-size: 9px;
  }
</style>
