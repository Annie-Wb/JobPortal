import { initFilters } from './filters';
import { initLive } from './live';
import { initPush } from './push';
import { seen } from './seen';

function markCards(ids: string[]): void {
  for (const id of ids) {
    const card = document.querySelector<HTMLElement>(`[data-job-id="${CSS.escape(id)}"]`);
    card?.classList.add('is-seen');
    card?.querySelector<HTMLElement>('[data-new-badge]')?.setAttribute('hidden', '');
  }
}

function initialize(): void {
  const detail = document.querySelector<HTMLElement>('[data-job-detail]');
  if (detail?.dataset.jobDetail) {
    seen.mark(detail.dataset.jobDetail);
    detail.classList.add('is-seen');
  }

  initFilters(document, seen);
  initLive();
  void initPush();

  document.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    if (!target?.closest('a')) return;
    const card = target.closest<HTMLElement>('[data-job-id]');
    if (!card?.dataset.jobId) return;
    seen.mark(card.dataset.jobId);
    card.classList.add('is-seen');
    card.querySelector<HTMLElement>('[data-new-badge]')?.setAttribute('hidden', '');
  });

  document.querySelector<HTMLElement>('[data-mark-all]')?.addEventListener('click', () => {
    const ids = [...document.querySelectorAll<HTMLElement>('[data-job-id]')]
      .map((card) => card.dataset.jobId)
      .filter((id): id is string => Boolean(id));
    seen.markAll(ids);
    markCards(ids);
  });

  // Use the visit timestamp only after the "new" calculation above, otherwise
  // every job would look old on the first render.
  seen.setLastVisit();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
  initialize();
}
