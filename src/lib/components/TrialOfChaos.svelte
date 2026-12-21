<script lang="ts">
  // Trial of Chaos modifier list for the second screen, plus the on/off switch
  // for the chips that pop up over the game when the choice is on screen.
  import { TIER_LABEL, TIER_ORDER, TRIAL_MODS, ratingFor, type TrialTier } from '#lib/trial/trialMods.js';
  import { buildTraits, forgetTrialIcons, setTrialAdvice, setTrialTier, trialWatch } from '#lib/trial/trialScan.svelte.js';

  let filter = $state('');
  const traits = $derived({ ...buildTraits(), overrides: trialWatch.overrides });
  const rated = $derived(TRIAL_MODS.map((m) => ({ ...m, ...ratingFor(m, traits) })));
  const groups = $derived(
    TIER_ORDER.map((t) => ({
      tier: t,
      mods: rated.filter((m) => m.tier === t && m.name.toLowerCase().includes(filter.trim().toLowerCase())),
    })).filter((g) => g.mods.length),
  );
  const cls = (t: TrialTier) => (t === 'S' || t === 'A' ? 'take' : t === 'B' ? 'ok' : t === 'C' ? 'maybe' : 'avoid');
</script>

<div class="toc">
  <div class="head">
    <label class="switch">
      <input type="checkbox" checked={trialWatch.enabled} onchange={(e) => void setTrialAdvice(e.currentTarget.checked)} />
      Show Take / Avoid over the game
    </label>
    <input class="search" placeholder="Find a modifier" bind:value={filter} />
  </div>
  <p class="intro">
    In the Trial of Chaos, each modifier icon on the round panel gets a Take / Avoid chip and a box on the left of the
    screen ranks them. The game only names a modifier in its tooltip, so hover each icon once: the overlay remembers
    its picture and rates it by itself after that ({trialWatch.learned} of {TRIAL_MODS.length} learned{#if trialWatch.learned}, <button class="link" type="button" onclick={() => void forgetTrialIcons()}>forget them</button>{/if}). Alt+B turns it on and off.
    {#if traits.es}Your build runs on Energy Shield, so Damaged Defences is moved to never take.{/if}
    Change any rating with the box at the end of its row.
  </p>

  {#each groups as g (g.tier)}
    <section>
      <h3 class={cls(g.tier)}><b>{g.tier}</b> {TIER_LABEL[g.tier]}</h3>
      <ul>
        {#each g.mods as m (m.name)}
          <li>
            <span class="name">{m.name}</span>
            <span class="note">{m.why ?? m.note}{#if m.why && m.why !== m.note}<small> {m.note}</small>{/if}</span>
            <select
              title="Your rating"
              value={trialWatch.overrides[m.name] ?? ''}
              onchange={(e) => void setTrialTier(m.name, (e.currentTarget.value || null) as TrialTier | null)}
            >
              <option value="">List ({TRIAL_MODS.find((x) => x.name === m.name)?.tier})</option>
              {#each TIER_ORDER as t (t)}<option value={t}>{t}</option>{/each}
            </select>
          </li>
        {/each}
      </ul>
    </section>
  {/each}

  <p class="src">
    Ratings: <a href="https://conquestcapped.com/guides/path-of-exile-2/trial-of-chaos-tier-list/" target="_blank" rel="noreferrer">ConquestCapped 1.0 tier list</a> (12 Dec 2026).
  </p>
</div>

<style>
  .toc {
    padding: 10px 12px 16px;
    font-size: 12px;
    color: var(--text, #f3ead7);
  }
  .head {
    display: flex;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
  }
  .switch {
    display: flex;
    gap: 6px;
    align-items: center;
    cursor: pointer;
  }
  .search {
    flex: 0 1 180px;
    padding: 3px 8px;
    border-radius: 4px;
    border: 1px solid rgba(255, 255, 255, 0.15);
    background: rgba(0, 0, 0, 0.25);
    color: inherit;
    font-size: 12px;
  }
  .intro,
  .src {
    color: var(--text-muted, #a0aec0);
    font-size: 11px;
    margin: 8px 0;
  }
  .link {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }
  .src a {
    color: inherit;
  }
  section {
    margin-top: 10px;
  }
  h3 {
    font-size: 12px;
    margin: 0 0 4px;
    display: flex;
    gap: 6px;
    align-items: center;
  }
  h3 b {
    display: inline-grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 3px;
    font-size: 11px;
    color: #111;
  }
  .take b { background: #5fd18a; }
  .ok b { background: #c8aa6e; }
  .maybe b { background: #e0b84a; }
  .avoid b { background: #e0665a; }
  .take { color: #5fd18a; }
  .maybe { color: #e0b84a; }
  .avoid { color: #e0665a; }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: grid;
    grid-template-columns: 170px 1fr auto;
    align-items: center;
    gap: 8px;
    padding: 3px 0;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  }
  .name {
    font-weight: 600;
  }
  .note {
    color: var(--text-muted, #a0aec0);
  }
  .note small {
    opacity: 0.7;
  }
  select {
    font-size: 11px;
    background: rgba(0, 0, 0, 0.25);
    color: inherit;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 3px;
  }
</style>
