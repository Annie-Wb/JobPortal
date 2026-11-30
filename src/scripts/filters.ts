import { isNewJob, type SeenStore } from './seen';

export interface FilterState {
  q: string;
  types: Set<string>;
  locations: Set<string>;
  companies: Set<string>;
  newOnly: boolean;
  hideSeen: boolean;
}

export interface JobAttributes {
  id: string;
  type: string;
  location: string;
  company: string;
  title: string;
  keywords: string;
  firstSeen: number;
}

export function parseFilterState(params: URLSearchParams): FilterState {
  const set = (name: string) =>
    new Set(
      params
        .getAll(name)
        .flatMap((value) => value.split(','))
        .map((value) => value.trim())
        .filter(Boolean),
    );
  return {
    q: (params.get('q') ?? '').trim(),
    types: set('type'),
    locations: set('location'),
    companies: set('company'),
    newOnly: params.get('new') === '1',
    hideSeen: params.get('hideSeen') === '1',
  };
}

export function filterStateToParams(state: FilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.types.size) params.set('type', [...state.types].join(','));
  if (state.locations.size) params.set('location', [...state.locations].join(','));
  if (state.companies.size) params.set('company', [...state.companies].join(','));
  if (state.newOnly) params.set('new', '1');
  if (state.hideSeen) params.set('hideSeen', '1');
  return params;
}

export function readJobAttributes(element: HTMLElement): JobAttributes {
  return {
    id: element.dataset.jobId ?? '',
    type: element.dataset.type ?? '',
    location: element.dataset.location ?? '',
    company: element.dataset.company ?? '',
    title: element.dataset.title ?? '',
    keywords: element.dataset.keywords ?? '',
    firstSeen: Number(element.dataset.firstSeen ?? 0),
  };
}

export function jobMatches(
  job: JobAttributes,
  state: FilterState,
  seen: SeenStore,
  now = Date.now(),
): boolean {
  if (state.types.size && !state.types.has(job.type)) return false;
  if (state.locations.size && !state.locations.has(job.location)) return false;
  if (state.companies.size && !state.companies.has(job.company)) return false;
  if (state.hideSeen && job.id && seen.isSeen(job.id)) return false;
  if (state.newOnly) {
    if (job.id && seen.isSeen(job.id)) return false;
    if (!isNewJob(job.firstSeen, seen.lastVisit(), now)) return false;
  }
  if (state.q) {
    const haystack = `${job.title} ${job.company} ${job.keywords}`.toLowerCase();
    const terms = state.q
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!terms.every((term) => haystack.includes(term))) return false;
  }
  return true;
}

export function applyFilters(root: ParentNode, state: FilterState, seen: SeenStore): number {
  const jobs = root.querySelectorAll<HTMLElement>('[data-job-id]');
  let visible = 0;
  for (const job of jobs) {
    const matches = jobMatches(readJobAttributes(job), state, seen);
    job.hidden = !matches;
    if (matches) visible += 1;
  }
  const count = root.querySelector<HTMLElement>('[data-filter-count]');
  if (count) count.textContent = `${visible} shown`;
  return visible;
}

function readFormState(root: ParentNode): FilterState {
  const state: FilterState = {
    q: '',
    types: new Set(),
    locations: new Set(),
    companies: new Set(),
    newOnly: false,
    hideSeen: false,
  };
  for (const input of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
    '[data-filter]',
  )) {
    const name = input.dataset.filter;
    if (!name) continue;
    if (input instanceof HTMLInputElement && input.type === 'checkbox') {
      if (name === 'newOnly') state.newOnly = input.checked;
      else if (name === 'hideSeen') state.hideSeen = input.checked;
    } else if (name === 'q') {
      state.q = input.value.trim();
    } else if (name === 'type' && input.value) {
      state.types.add(input.value);
    } else if (name === 'location' && input.value) {
      state.locations.add(input.value);
    } else if (name === 'company' && input.value) {
      state.companies.add(input.value);
    }
  }
  return state;
}

function writeFormState(root: ParentNode, state: FilterState): void {
  for (const input of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
    '[data-filter]',
  )) {
    const name = input.dataset.filter;
    if (!name) continue;
    if (input instanceof HTMLInputElement && input.type === 'checkbox') {
      input.checked = name === 'newOnly' ? state.newOnly : state.hideSeen;
    } else if (name === 'q') input.value = state.q;
    else if (name === 'type') input.value = [...state.types][0] ?? '';
    else if (name === 'location') input.value = [...state.locations][0] ?? '';
    else if (name === 'company') input.value = [...state.companies][0] ?? '';
  }
}

export function initFilters(root: Document, seen: SeenStore): void {
  const form = root.querySelector<HTMLElement>('[data-filters]');
  if (!form) return;

  let state = parseFilterState(new URLSearchParams(location.search));
  writeFormState(form, state);
  applyFilters(root, state, seen);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    state = readFormState(form);
    applyFilters(root, state, seen);
    const params = filterStateToParams(state);
    const query = params.toString();
    const next = `${location.pathname}${query ? `?${query}` : ''}`;
    history.replaceState(null, '', next);
  };

  form.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(update, 120);
  });
  form.addEventListener('change', update);
  form.addEventListener('submit', (event) => event.preventDefault());

  const clear = root.querySelector<HTMLElement>('[data-clear-filters]');
  clear?.addEventListener('click', () => {
    const empty: FilterState = {
      q: '',
      types: new Set(),
      locations: new Set(),
      companies: new Set(),
      newOnly: false,
      hideSeen: false,
    };
    writeFormState(form, empty);
    applyFilters(root, empty, seen);
    history.replaceState(null, '', location.pathname);
  });
}
