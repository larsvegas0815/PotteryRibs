<script lang="ts">
  // Update check at start: asks GitHub for the latest release (latest.json, see
  // .github/workflows/release.yml). When it is newer, offers to download it; the updater checks
  // its signature, installs it (macOS: replaces the app, Windows: runs the setup, which asks
  // for administrator rights) and the app restarts.
  import { onMount } from 'svelte';
  import { check, type Update } from '@tauri-apps/plugin-updater';
  import { relaunch } from '@tauri-apps/plugin-process';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { getVersion } from '@tauri-apps/api/app';
  import { t } from '$lib/i18n';

  const PAGE = 'https://larsvegas0815.github.io/PotteryRibs/';

  type Phase =
    | { kind: 'available'; update: Update }
    | { kind: 'downloading'; update: Update; done: number; total: number }
    | { kind: 'installing'; update: Update }
    | { kind: 'failed'; message: string };

  let phase = $state<Phase | null>(null);
  let current = $state('');
  const isWindows = navigator.userAgent.includes('Windows');

  onMount(() => {
    // not in development builds, and quietly: no network, no release yet, no dialog
    if (import.meta.env.DEV) return;
    (async () => {
      try {
        current = await getVersion();
        const update = await check();
        if (update) phase = { kind: 'available', update };
      } catch (e) {
        console.warn('update check failed', e);
      }
    })();
  });

  async function install(update: Update) {
    phase = { kind: 'downloading', update, done: 0, total: 0 };
    try {
      let done = 0;
      let total = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0;
        else if (event.event === 'Progress') done += event.data.chunkLength;
        else if (event.event === 'Finished') {
          phase = { kind: 'installing', update };
          return;
        }
        phase = { kind: 'downloading', update, done, total };
      });
      // Windows: the setup has already ended the app and starts it again
      await relaunch();
    } catch (e) {
      phase = { kind: 'failed', message: String(e) };
    }
  }

  const mb = (n: number) => (n / 1e6).toFixed(1);
</script>

{#if phase}
  <div class="backdrop">
    <div class="dialog" role="dialog" aria-modal="true">
      {#if phase.kind === 'available'}
        <h2>{$t('update.available')}</h2>
        <p>{$t('update.question', { version: phase.update.version, current })}</p>
        {#if phase.update.body}
          <pre class="notes">{phase.update.body}</pre>
        {/if}
        {#if isWindows}
          <p class="muted small">{$t('update.windowsAdmin')}</p>
        {/if}
        <div class="buttons">
          <button class="primary" onclick={() => phase?.kind === 'available' && install(phase.update)}>
            {$t('update.now')}
          </button>
          <button onclick={() => openUrl(PAGE)}>{$t('update.page')}</button>
          <span class="spacer"></span>
          <button onclick={() => (phase = null)}>{$t('update.later')}</button>
        </div>
      {:else if phase.kind === 'downloading'}
        <h2>PotteryRibs {phase.update.version}</h2>
        <p>{$t('update.downloading')}</p>
        <progress max={phase.total || 1} value={phase.total ? phase.done : 0}></progress>
        {#if phase.total}
          <p class="muted small">{mb(phase.done)} / {mb(phase.total)} MB</p>
        {/if}
      {:else if phase.kind === 'installing'}
        <h2>PotteryRibs {phase.update.version}</h2>
        <p>{$t('update.installing')}</p>
      {:else}
        <h2>{$t('update.failed')}</h2>
        <p class="error-text">{phase.message}</p>
        <p>{$t('update.failedHint')}</p>
        <div class="buttons">
          <button class="primary" onclick={() => openUrl(PAGE)}>{$t('update.page')}</button>
          <span class="spacer"></span>
          <button onclick={() => (phase = null)}>{$t('update.close')}</button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(40, 30, 20, 0.25);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }
  .dialog {
    width: 440px;
    max-width: calc(100vw - 2rem);
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 12px 40px rgba(60, 45, 30, 0.2);
    padding: 1.1rem 1.3rem 1.2rem;
  }
  h2 {
    margin: 0 0 0.5rem;
    font-size: 1.1rem;
  }
  p {
    margin: 0.4rem 0;
    line-height: 1.4;
  }
  .small {
    font-size: 0.85rem;
  }
  .notes {
    max-height: 180px;
    overflow: auto;
    margin: 0.6rem 0;
    padding: 0.5rem 0.7rem;
    background: white;
    border: 1px solid var(--line);
    border-radius: 6px;
    font: inherit;
    font-size: 0.85rem;
    color: var(--muted);
    white-space: pre-wrap;
  }
  progress {
    width: 100%;
    margin: 0.4rem 0;
    accent-color: var(--accent);
  }
  .buttons {
    display: flex;
    gap: 0.5rem;
    margin-top: 1rem;
  }
  .spacer {
    flex: 1;
  }
  .error-text {
    color: var(--error);
    font-size: 0.85rem;
    word-break: break-word;
  }
</style>
