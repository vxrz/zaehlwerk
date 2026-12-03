// Compile-time only: checked by `npm run typecheck`, never run. Pins the
// executor shapes to Laufzettel's (vendored declarations, see the fixture).
import type {
  AsyncExecutor as LzAsync,
  SyncExecutor as LzSync,
} from './laufzettel-types.fixture.js';
import type { AsyncExecutor, SyncExecutor } from './types.js';

declare const lzSync: LzSync;
declare const lzAsync: LzAsync;
declare const zwSync: SyncExecutor;
declare const zwAsync: AsyncExecutor;

// A Laufzettel executor passes unchanged ...
export const sync: SyncExecutor = lzSync;
export const async: AsyncExecutor = lzAsync;
// ... and the shapes are identical, so the reverse holds too.
export const lzSyncBack: LzSync = zwSync;
export const lzAsyncBack: LzAsync = zwAsync;
