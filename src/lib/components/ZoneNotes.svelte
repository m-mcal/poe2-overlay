<script lang="ts">
  // Campaign notes for the zone you're in, shown under the zone layout map:
  // this zone's steps (with tips and rewards, ticked as in the Campaign tab)
  // and the Plant Oracle guide's notes for the current act.
  //
  // The zone comes from Campaign auto-progress, which the main window keeps in
  // localStorage (shared by every window of the app), so it handles repeat
  // visits like "The Grelwood (Return)" that a raw area id can't tell apart.
  import { onMount } from 'svelte';
  import { marked } from 'marked';
  import DOMPurify from 'dompurify';
  import { CAMPAIGN_DATA } from '#lib/campaign.js';
  import { persistGet } from '#lib/persist.js';
  import bundledGuide from '../../../guides/builds/plant-oracle.md?raw';

  const POS_KEY = 'EXILECOMPASS_CAMPAIGN_AUTO_PROGRESS_POS_V2';
  const ENABLED_KEY = 'EXILECOMPASS_CAMPAIGN_AUTO_PROGRESS_ENABLED_V1';
  const PROGRESS_KEY = 'EXILECOMPASS_CAMPAIGN_PROGRESS_V1';
  const SHOW_LEAGUE_KEY = 'EXILECOMPASS_CAMPAIGN_SHOW_LEAGUE_V1';
  const SHOW_OPTIONAL_KEY = 'EXILECOMPASS_CAMPAIGN_SHOW_OPTIONAL_V1';
  const GUIDE_CACHE_KEY = 'POE2OVERLAY_GUIDE_PLANT_ORACLE_V1';

  let zoneId = $state<string | null>(null);
  let autoEnabled = $state(true);
  let done = $state<Set<string>>(new Set());
  let showLeague = $state(true);
  let showOptional = $state(true);
  let guide = $state<string>(bundledGuide);
  let buildOpen = $state(true);

  const actIdx = $derived(zoneId ? CAMPAIGN_DATA.findIndex((a) => a.zones.some((z) => z.id === zoneId)) : -1);
  const act = $derived(actIdx >= 0 ? CAMPAIGN_DATA[actIdx] : null);
  const zone = $derived(act?.zones.find((z) => z.id === zoneId) ?? null);
  const objectives = $derived(
    (zone?.objectives ?? []).filter((o) => (o.league ? showLeague : !o.optional || showOptional)),
  );
  const nextId = $derived(
    (objectives.find((o) => !o.optional && !done.has(o.id)) ?? objectives.find((o) => !done.has(o.id)))?.id ?? null,
  );

  const inline = (s: string) => DOMPurify.sanitize(marked.parseInline(s, { async: false }) as string);

  // Pull this act's build notes out of the guide markdown:
  // "### Act N" (or "### Acts 5-6") under "## Skills by stage" → its bold
  // "New this act" / "Packs" / "Bosses" lines, and this act's rows of the
  // "## Campaign choices" table.
  function section(md: string, heading: RegExp): string {
    const lines = md.split('\n');
    const start = lines.findIndex((l) => heading.test(l));
    if (start < 0) return '';
    const level = lines[start].match(/^#+/)![0].length;
    const out: string[] = [];
    for (let i = start + 1; i < lines.length; i++) {
      const h = lines[i].match(/^(#+) /);
      if (h && h[1].length <= level) break;
      out.push(lines[i]);
    }
    return out.join('\n');
  }

  const buildNotes = $derived.by(() => {
    if (!act) return { lines: [] as string[], choices: [] as string[] };
    const n = act.number;
    const skills = section(guide, /^## Skills by stage/);
    let actSec = '';
    for (const m of skills.matchAll(/^### (.+)$/gm)) {
      const t = m[1];
      const range = t.match(/^Acts? (\d+)(?:-(\d+))?$/);
      if (range && n >= +range[1] && n <= +(range[2] ?? range[1])) {
        actSec = section(skills, new RegExp(`^### ${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
        break;
      }
    }
    const lines = actSec
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^\*\*[^*]+:?\*\*/.test(l));
    const choices = section(guide, /^## Campaign choices/)
      .split('\n')
      .filter((l) => l.startsWith('|') && l.split('|')[1]?.trim() === String(n))
      .map((l) => {
        const c = l.split('|').map((x) => x.trim());
        // | Act | Where | Options | Pick | Why |
        return `${c[2]}: ${c[4]}. ${c[5]}`;
      });
    return { lines, choices };
  });

  function readState() {
    try {
      const pos = localStorage.getItem(POS_KEY);
      zoneId = pos ? (JSON.parse(pos).zoneId ?? null) : null;
      const en = localStorage.getItem(ENABLED_KEY);
      autoEnabled = en === null ? true : en === 'true';
      const raw = localStorage.getItem(PROGRESS_KEY);
      const next = new Set<string>(raw ? JSON.parse(raw) : []);
      if (next.size !== done.size || [...next].some((id) => !done.has(id))) done = next;
      const sl = localStorage.getItem(SHOW_LEAGUE_KEY);
      showLeague = sl === null ? true : sl === 'true';
      const so = localStorage.getItem(SHOW_OPTIONAL_KEY);
      showOptional = so === null ? true : so === 'true';
    } catch {
      /* ignore corrupt state */
    }
  }

  onMount(() => {
    readState();
    void persistGet(GUIDE_CACHE_KEY).then((g) => {
      if (g && g.startsWith('#')) guide = g;
    });
    // storage events cover other windows' writes; the poll is a backstop.
    const onStorage = () => readState();
    window.addEventListener('storage', onStorage);
    const t = setInterval(readState, 1500);
    return () => {
      window.removeEventListener('storage', onStorage);
      clearInterval(t);
    };
  });
</script>

<div class="zone-notes">
  {#if !autoEnabled}
    <p class="hint">Turn on Auto-Progress in the Campaign tab to see notes for your zone.</p>
  {:else if !zone || !act}
    <p class="hint">Zone notes appear once the campaign tracker knows where you are.</p>
  {:else}
    <div class="zone-head">
      <span class="zone-name">{zone.name}</span>
      <span class="act-name">{act.name}</span>
    </div>
    <ul class="steps">
      {#each objectives as o (o.id)}
        <li class:done={done.has(o.id)} class:next={o.id === nextId}>
          <span class="tick">{done.has(o.id) ? '✓' : o.id === nextId ? '▸' : '•'}</span>
          <div class="step-body">
            <span class="text">{o.text}</span>
            {#if o.optional}<span class="tag">optional</span>{/if}
            {#if !done.has(o.id)}
              {#if o.reward}<span class="reward">{o.reward}</span>{/if}
              {#each o.notes ?? [] as note, i (i)}
                <div class="note">{note}</div>
              {/each}
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    {#if buildNotes.lines.length || buildNotes.choices.length}
      <button class="build-head" onclick={() => (buildOpen = !buildOpen)}>
        <span>{buildOpen ? '▾' : '▸'}</span> Plant Oracle: {act.name.toLowerCase().replace(/^act/, 'Act')}
      </button>
      {#if buildOpen}
        <div class="build">
          {#each buildNotes.lines as l, i (i)}
            <p>{@html inline(l)}</p>
          {/each}
          {#each buildNotes.choices as c, i (i)}
            <p><strong>Choice</strong>: {@html inline(c)}</p>
          {/each}
        </div>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .zone-notes {
    overflow-y: auto;
    padding: 8px 10px 10px;
    font-size: 13.5px;
    line-height: 1.4;
    color: #f2ede4;
    background: rgba(10, 10, 12, 0.9);
    text-shadow: 0 1px 1px #000;
    border-top: 1px solid color-mix(in srgb, var(--c-accent) 20%, transparent);
  }
  .hint {
    color: var(--c-accent);
    margin: 4px 0;
  }
  .zone-head {
    display: flex;
    padding-bottom: 4px;
    border-bottom: 1px solid color-mix(in srgb, var(--c-accent) 30%, transparent);
    align-items: baseline;
    gap: 8px;
    margin-bottom: 4px;
  }
  .zone-name {
    color: var(--c-accent);
    font-size: 15px;
  }
  .act-name {
    margin-left: auto;
    font-size: 11px;
    opacity: 0.75;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .steps li {
    display: flex;
    gap: 6px;
    padding: 3px 0;
  }
  .steps li.done {
    opacity: 0.5;
  }
  .steps li.next .text {
    color: var(--c-accent);
  }
  .tick {
    width: 10px;
    flex: none;
    color: var(--c-accent);
  }
  .tag {
    margin-left: 4px;
    font-size: 11px;
    opacity: 0.7;
  }
  .reward {
    display: inline-block;
    margin-left: 4px;
    padding: 0 4px;
    font-size: 11px;
    border: 1px solid color-mix(in srgb, var(--c-accent) 40%, transparent);
    border-radius: 3px;
    color: var(--c-accent);
  }
  .note {
    font-size: 12.5px;
    color: #cfc8bb;
    padding-left: 2px;
  }
  .note::before {
    content: '› ';
  }
  .build-head {
    margin-top: 8px;
    background: none;
    border: none;
    padding: 2px 0;
    color: var(--c-accent);
    font: inherit;
    font-size: 13.5px;
    cursor: pointer;
  }
  .build p {
    margin: 4px 0;
    font-size: 12.5px;
  }
  .build :global(strong) {
    color: var(--c-accent);
    font-weight: normal;
  }
</style>
