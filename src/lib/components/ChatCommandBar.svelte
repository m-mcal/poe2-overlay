<script lang="ts">
  import { COMMANDS, chatButtons, sendChatCommand } from '#lib/chatCommands.svelte.js';
</script>

{#if chatButtons.enabled}
  <div class="chat-cmds" role="group" aria-label="Chat commands">
    {#each COMMANDS as cmd (cmd.id)}
      <button
        type="button"
        class="chat-cmd"
        class:busy={chatButtons.busy === cmd.id}
        disabled={chatButtons.busy !== null}
        title={cmd.title}
        onclick={() => sendChatCommand(cmd)}
      >
        {#if cmd.id === 'hideout'}
          <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 11 12 4l9 7" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" />
          </svg>
        {/if}
        {cmd.label}
      </button>
    {/each}
    {#if chatButtons.error}
      <span class="chat-cmd-error" title={chatButtons.error}>{chatButtons.error}</span>
    {/if}
  </div>
{/if}

<style>
  .chat-cmds {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .chat-cmd {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 20px;
    padding: 0 8px;
    border: 1px solid color-mix(in srgb, var(--c-accent) 35%, transparent);
    background: color-mix(in srgb, var(--c-accent) 8%, transparent);
    color: color-mix(in srgb, var(--c-accent) 85%, transparent);
    font-family: var(--font-ui);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    line-height: 1;
    cursor: pointer;
    transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
  }
  .chat-cmd:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--c-accent) 65%, transparent);
    background: color-mix(in srgb, var(--c-accent) 18%, transparent);
    color: var(--c-primary);
  }
  .chat-cmd:disabled {
    cursor: progress;
    opacity: 0.6;
  }
  .chat-cmd-error {
    font-size: 9px;
    color: var(--c-red-bright);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 140px;
  }
</style>
