import type { JobSummary } from '../lib/types';

const TYPE_LABELS: Record<JobSummary['employmentType'], string> = {
  summer: 'Summer job',
  internship: 'Internship',
  part_time: 'Part-time',
  thesis: 'Thesis',
  trainee: 'Trainee',
  full_time: 'Full-time',
  other: 'Other',
  unknown: 'Job',
};

const WORK_LABELS: Record<NonNullable<JobSummary['workMode']>, string> = {
  onsite: 'On-site',
  hybrid: 'Hybrid',
  remote: 'Remote',
};

function metaItem(text: string): HTMLLIElement {
  const item = document.createElement('li');
  item.textContent = text;
  return item;
}

function addJob(job: JobSummary): void {
  const list = document.querySelector<HTMLElement>('.job-list');
  const template = document.querySelector<HTMLTemplateElement>('#new-job-template');
  if (!list || !template) return;
  if (document.querySelector(`[data-job-id="${CSS.escape(String(job.id))}"]`)) return;

  const fragment = template.content.cloneNode(true) as DocumentFragment;
  const card = fragment.querySelector<HTMLElement>('.job-card');
  if (!card) return;
  card.dataset.jobId = String(job.id);
  card.dataset.firstSeen = String(job.firstSeenAt);
  card.dataset.type = job.employmentType;
  card.dataset.location = job.locationKey ?? '';
  card.dataset.company = job.company;
  card.dataset.keywords = job.keywords.join(' ');
  card.dataset.title = job.title;

  const company = card.querySelector<HTMLElement>('[data-field="company"]');
  const title = card.querySelector<HTMLAnchorElement>('[data-field="title"]');
  const meta = card.querySelector<HTMLUListElement>('[data-field="meta"]');
  const tags = card.querySelector<HTMLUListElement>('[data-field="tags"]');
  const view = card.querySelector<HTMLAnchorElement>('[data-field="view"]');
  if (!company || !title || !meta || !tags || !view) return;

  company.textContent = job.company;
  title.textContent = job.title;
  title.href = `/jobs/${job.id}`;
  view.href = `/jobs/${job.id}`;

  if (job.location) meta.append(metaItem(job.location));
  meta.append(metaItem(TYPE_LABELS[job.employmentType]));
  if (job.workMode) meta.append(metaItem(WORK_LABELS[job.workMode]));
  meta.append(metaItem('Just added'));

  for (const keyword of job.keywords.slice(0, 6)) {
    const tag = document.createElement('li');
    tag.textContent = keyword;
    tags.append(tag);
  }
  if (!job.keywords.length) tags.remove();

  list.querySelector('.empty-state')?.remove();
  list.prepend(card);
  const status = document.querySelector<HTMLElement>('[data-live-status]');
  if (status) {
    status.hidden = false;
    status.textContent = 'New job added — scroll up to see it.';
  }
}

/** Subscribe to the server's new-job stream. No polling from the client. */
export function initLive(): void {
  if (typeof EventSource === 'undefined') return;
  if (!document.querySelector('.job-list')) return;
  const cards = [...document.querySelectorAll<HTMLElement>('[data-job-id]')];
  const after = cards.reduce((max, card) => {
    const id = Number(card.dataset.jobId);
    return Number.isFinite(id) ? Math.max(max, id) : max;
  }, 0);

  const source = new EventSource(`/api/events?after=${after}`);
  source.addEventListener('jobs', (event) => {
    try {
      const jobs = JSON.parse((event as MessageEvent<string>).data) as JobSummary[];
      if (Array.isArray(jobs)) for (const job of jobs) addJob(job);
    } catch {
      // Ignore malformed events; the next matching event will still be handled.
    }
  });
}
