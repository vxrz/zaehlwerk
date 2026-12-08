import {
  defaultView,
  formatFragment,
  parseFragment,
  type ViewState,
} from './view-state.js';

/** The most views one dashboard keeps. */
export const MAX_VIEWS = 20;
/** The longest name, in characters. */
export const MAX_NAME = 60;
/** The longest stored fragment; longer entries are ignored. */
const MAX_FRAGMENT = 2000;
/** The most characters read from storage; a larger value is ignored whole. */
const MAX_STORED = 64 * 1024;

/** One saved view: a name and the URL fragment it stands for. */
export interface SavedView {
  name: string;
  fragment: string;
}

export type StoreError =
  | 'unavailable'
  | 'write_failed'
  | 'invalid_name'
  | 'taken'
  | 'full'
  | 'missing';

export type StoreResult =
  | { ok: true; views: SavedView[] }
  | { ok: false; error: StoreError; views: SavedView[] };

/** A name is 1 to `MAX_NAME` characters, trimmed, without control characters. */
export function cleanName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name === '' || Array.from(name).length > MAX_NAME) return undefined;
  if (/\p{C}/u.test(name)) return undefined;
  return name;
}

const sameName = (a: string, b: string) =>
  a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** Keeps only what the dashboard itself would have written. */
function validEntry(entry: unknown): SavedView | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const { name: rawName, fragment } = entry as Record<string, unknown>;
  const name = cleanName(rawName);
  if (
    name === undefined ||
    typeof fragment !== 'string' ||
    fragment.length > MAX_FRAGMENT
  )
    return undefined;
  // The fragment is only ever parsed, never evaluated or rendered. It must
  // be exactly what `formatFragment` writes for the view it parses to.
  const canonical = formatFragment(parseFragment(fragment, defaultView()));
  return canonical === fragment ? { name, fragment } : undefined;
}

/** Reads and checks a stored value; anything malformed gives no views. */
export function parseStored(raw: string | null): SavedView[] {
  if (raw === null || raw.length > MAX_STORED) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const views: SavedView[] = [];
  for (const entry of data.slice(0, MAX_VIEWS * 2)) {
    const view = validEntry(entry);
    if (view === undefined || views.some((v) => sameName(v.name, view.name)))
      continue;
    views.push(view);
    if (views.length === MAX_VIEWS) break;
  }
  return views;
}

/** The view a saved fragment stands for. */
export const viewOf = (fragment: string): ViewState =>
  parseFragment(fragment, defaultView());

/**
 * The views of one dashboard, in the reader's own `localStorage` and
 * nowhere else. The key holds the dashboard's `api` value, so two embeds
 * with different backends do not share views. Every method is safe to call
 * when storage is missing or throws; the result says what happened.
 */
export class SavedViews {
  readonly key: string;
  readonly #storage: () => Storage | undefined;

  constructor(
    namespace: string,
    storage: () => Storage | undefined = defaultStorage,
  ) {
    this.key = `zaehlwerk:views:v1:${namespace}`;
    this.#storage = storage;
  }

  get available(): boolean {
    return this.#storage() !== undefined;
  }

  list(): SavedView[] {
    try {
      return parseStored(this.#storage()?.getItem(this.key) ?? null);
    } catch {
      return [];
    }
  }

  save(rawName: string, view: ViewState): StoreResult {
    return this.#change((views) => {
      const name = cleanName(rawName);
      if (name === undefined) return 'invalid_name';
      if (views.some((v) => sameName(v.name, name))) return 'taken';
      if (views.length >= MAX_VIEWS) return 'full';
      views.push({ name, fragment: formatFragment(view) });
      return undefined;
    });
  }

  rename(from: string, rawName: string): StoreResult {
    return this.#change((views) => {
      const name = cleanName(rawName);
      if (name === undefined) return 'invalid_name';
      const item = views.find((v) => v.name === from);
      if (item === undefined) return 'missing';
      if (views.some((v) => v !== item && sameName(v.name, name)))
        return 'taken';
      item.name = name;
      return undefined;
    });
  }

  remove(name: string): StoreResult {
    return this.#change((views) => {
      const at = views.findIndex((v) => v.name === name);
      if (at < 0) return 'missing';
      views.splice(at, 1);
      return undefined;
    });
  }

  #change(edit: (views: SavedView[]) => StoreError | undefined): StoreResult {
    const storage = this.#storage();
    const views = this.list();
    if (storage === undefined)
      return { ok: false, error: 'unavailable', views };
    const error = edit(views);
    if (error !== undefined) return { ok: false, error, views: this.list() };
    try {
      storage.setItem(this.key, JSON.stringify(views));
    } catch {
      return { ok: false, error: 'write_failed', views: this.list() };
    }
    return { ok: true, views };
  }
}

/** `localStorage`, or `undefined` when the browser refuses it (private mode). */
function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
