import { syncFavoriteButtons } from './favorite-button.client';

const RECOVERY_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 750;

class HomeCatalogPanel extends HTMLElement {
  private pending?: AbortController;

  connectedCallback() {
    this.querySelector('[data-home-catalog-retry]')?.addEventListener('click', this.retry);
    void this.load();
  }

  disconnectedCallback() {
    this.querySelector('[data-home-catalog-retry]')?.removeEventListener('click', this.retry);
    this.pending?.abort();
    this.pending = undefined;
  }

  private retry = () => { void this.load(); };

  private async load() {
    const section = this.dataset.section;
    const status = this.querySelector<HTMLElement>('[data-home-catalog-status]');
    const retry = this.querySelector<HTMLButtonElement>('[data-home-catalog-retry]');
    if (this.pending || !status || !retry || (section !== 'tracks' && section !== 'albums')) return;

    const controller = new AbortController();
    this.pending = controller;
    const label = section === 'tracks' ? 'trending tracks' : 'recent albums';
    status.textContent = `Loading ${label}…`;
    retry.hidden = true;

    try {
      let content = await this.fetchContent(section, controller.signal);
      if (!content && !controller.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        content = await this.fetchContent(section, controller.signal);
      }
      if (!content || controller.signal.aborted) return;
      this.replaceWith(content);
      syncFavoriteButtons(content.querySelectorAll<HTMLButtonElement>('[data-favorite-button]'));
    } catch {
      // Rate limits and invalid responses require a manual retry.
    } finally {
      if (!controller.signal.aborted) {
        this.pending = undefined;
        status.textContent = `Could not load ${label}.`;
        retry.hidden = false;
      }
    }
  }

  private async fetchContent(section: 'tracks' | 'albums', signal: AbortSignal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(RECOVERY_TIMEOUT_MS)]);
    const response = await fetch(`/home/catalog?section=${section}`, { signal: deadline }).catch(() => null);
    if (!response || response.status >= 500) return null;
    if (!response.ok) throw new Error('Catalog request rejected');
    const html = new DOMParser().parseFromString(await response.text(), 'text/html');
    const content = html.querySelector(`[data-home-catalog-content="${section}"]`);
    if (!content) throw new Error('Catalog section missing');
    return content;
  }
}

customElements.define('home-catalog-panel', HomeCatalogPanel);
