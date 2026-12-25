<script lang="ts">
  // Conquerors of Wraeclast: on/off switch and short help for the troop
  // positions shown over the Battlefield screen.
  import { battleWatch, forgetTroops, setBattleAdvice, setSiege } from '#lib/battle/battleScan.svelte.js';
  import { TROOPS } from '#lib/battle/troops.js';
</script>

<div class="battle-help">
  <label>
    <input type="checkbox" checked={battleWatch.enabled} onchange={(e) => void setBattleAdvice(e.currentTarget.checked)} />
    Show troop positions over the game
  </label>
  <p>
    Open the Battlefield screen, before you start the battle. Each area on your side gets a number and a troop, and the
    portraits in your army panel get the same numbers. Alt+N turns it on and off.
  </p>
  <div class="siege">
    <span>Siege weapon's area in this battle:</span>
    <button type="button" class:on={battleWatch.siege === null} onclick={() => setSiege(null)}>Automatic</button>
    {#each Array(8) as _, i (i)}
      <button type="button" class:on={battleWatch.siege === i} onclick={() => setSiege(i)}>{i + 1}</button>
    {/each}
  </div>
  <p>
    When a battle needs a siege weapon, the plan keeps area 7 for it, puts a guard in front and says which troop to leave
    out. If the slot is on another area, pick that number here (1-4 front line, 5-8 behind, counted from the top left).
    It goes back to automatic for the next battle.
  </p>
  <p>
    The game only names a troop in its tooltip, so hover each kind once, yours and the enemy's. The overlay remembers its
    picture after that ({battleWatch.learned} of {TROOPS.length} learned{#if battleWatch.learned}, <button type="button" onclick={() => void forgetTroops()}>forget them</button>{/if}).
  </p>
  <p>
    Positions come from a quick battle estimate using troop life, damage, counters and bonuses. The game doesn't publish
    how strong bonuses such as Endurance or Inspired are, so those are guesses, and your own character isn't counted.
  </p>
  <p class="src">
    Troop data: <a href="https://poe2conquerors.com/troops/" target="_blank" rel="noreferrer">poe2conquerors.com</a>,
    <a href="https://poe2db.tw/us/Conquerors_of_Wraeclast_league" target="_blank" rel="noreferrer">poe2db</a> (25 Dec 2026).
  </p>
</div>

<style>
  .battle-help {
    padding: 10px 12px;
    font-size: 13px;
    line-height: 1.45;
    max-width: 640px;
  }
  label {
    display: flex;
    gap: 7px;
    align-items: center;
  }
  p {
    margin: 9px 0 0;
  }
  .siege {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    align-items: center;
    margin-top: 12px;
  }
  .siege button {
    min-width: 30px;
    padding: 3px 8px;
    border: 1px solid rgba(160, 174, 192, 0.45);
    border-radius: 4px;
    text-decoration: none;
  }
  .siege button.on {
    background: #1f6b3d;
    border-color: #5fd18a;
    color: #fff;
  }
  button {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }
  a {
    color: inherit;
  }
  .src {
    opacity: 0.75;
    font-size: 12px;
  }
</style>
