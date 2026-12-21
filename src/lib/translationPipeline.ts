/* Bounded concurrent translation pipeline, canonical prose fingerprinting, and in-flight deduplication.
   - Kept free of static imports from `./translator` so the entry bundle stays within budget. */

import type { ExtractedField } from "./docMeta";
import { stripMarkdownTables } from "./table";
import { collectEntitiesFromFields } from "./translationGate";
import type {
  ProtectedEntity,
  TranslationOptions,
  TranslationProvider,
  TranslationResult,
} from "./translator";

export const DEFAULT_TRANSLATION_CONCURRENCY = 4;

export interface CanonicalProsePageInput {
  proseText?: string;
  plainText: string;
  tables: readonly unknown[];
}

/**
 * Extracts the canonical prose text for a page by stripping GitHub-Flavored Markdown tables
 * whenever `tables.length > 0`, matching the active page view (`proseTextOut`).
 */
export function extractCanonicalProseText(page: CanonicalProsePageInput): string {
  const raw = page.proseText !== undefined ? page.proseText : page.plainText;
  return page.tables.length > 0 ? stripMarkdownTables(raw) : raw;
}

/**
 * Computes a deterministic cache key for a page's prose translation using its canonical
 * prose text, locked field entities, and active translation provider key.
 */
export function computeTranslationFingerprint(
  canonicalProseText: string,
  fields: readonly ExtractedField[],
  providerKey: string
): string {
  const entities = collectEntitiesFromFields(fields)
    .map((e) => `${e.kind}:${e.source}=>${e.replacement}`)
    .join("|");
  return `${providerKey}::${canonicalProseText}::${entities}`;
}

/**
 * Executes an async worker over `items` with bounded concurrency, stopping new dequeues if
 * `signal` is aborted while preserving output ordering matching `items`.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<Array<R | undefined>> {
  const results = new Array<R | undefined>(items.length);
  if (items.length === 0 || signal?.aborted) {
    return results;
  }

  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      if (signal?.aborted) return;
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export interface BoundedTaskPool {
  enqueue<R>(task: () => Promise<R>, signal?: AbortSignal): Promise<R | undefined>;
  whenIdle(): Promise<void>;
  pendingCount(): number;
}

/**
 * Dynamic bounded-concurrency task pool for overlapping sequential OCR with background translation.
 * Enqueueing returns a promise immediately without blocking the caller when the pool is full.
 */
export function createBoundedTaskPool(
  concurrency: number = DEFAULT_TRANSLATION_CONCURRENCY
): BoundedTaskPool {
  const limit = Math.max(1, Math.floor(concurrency) || 1);
  let active = 0;
  const queue: Array<() => void> = [];
  const idleResolvers: Array<() => void> = [];

  const notifyIdleIfDone = () => {
    if (active === 0 && queue.length === 0 && idleResolvers.length > 0) {
      const resolvers = idleResolvers.splice(0, idleResolvers.length);
      for (const resolve of resolvers) resolve();
    }
  };

  const pump = () => {
    while (active < limit && queue.length > 0) {
      const start = queue.shift()!;
      active++;
      start();
    }
  };

  const enqueue = <R>(task: () => Promise<R>, signal?: AbortSignal): Promise<R | undefined> => {
    if (signal?.aborted) {
      return Promise.resolve(undefined);
    }
    return new Promise<R | undefined>((resolve, reject) => {
      const run = () => {
        if (signal?.aborted) {
          active--;
          pump();
          notifyIdleIfDone();
          resolve(undefined);
          return;
        }
        Promise.resolve()
          .then(task)
          .then(
            (value) => {
              active--;
              pump();
              notifyIdleIfDone();
              resolve(value);
            },
            (err) => {
              active--;
              pump();
              notifyIdleIfDone();
              reject(err);
            }
          );
      };
      queue.push(run);
      pump();
    });
  };

  const whenIdle = (): Promise<void> => {
    if (active === 0 && queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      idleResolvers.push(resolve);
    });
  };

  const pendingCount = (): number => active + queue.length;

  return { enqueue, whenIdle, pendingCount };
}

export type TranslateWithProtectionFn = (
  text: string,
  provider: TranslationProvider,
  options?: TranslationOptions
) => Promise<TranslationResult>;

export interface PageTranslationRequest {
  docId: string;
  pageNum: number;
  fingerprint: string;
  text: string;
  provider: TranslationProvider;
  entities?: readonly ProtectedEntity[];
  signal?: AbortSignal;
}

export interface PageTranslationCoordinator {
  translate(request: PageTranslationRequest): Promise<TranslationResult>;
  isInFlight(docId: string, pageNum: number, fingerprint: string): boolean;
  abortDoc(docId: string): void;
  abortAll(): void;
}

interface SubscriberEntry {
  signal?: AbortSignal;
  aborted: boolean;
  cleanup?: () => void;
}

interface InFlightTranslation {
  docId: string;
  providerId: string;
  controller: AbortController;
  promise: Promise<TranslationResult>;
  subscribers: Set<SubscriberEntry>;
}

function makeInFlightKey(docId: string, pageNum: number, fingerprint: string): string {
  return `${docId}\0${pageNum}\0${fingerprint}`;
}

function abortedResult(providerId: string): TranslationResult {
  return {
    text: "",
    providerId,
    usedFallback: false,
    error: "Aborted",
  };
}

/**
 * Coordinates page translations with in-flight deduplication keyed by `(docId, pageNum, fingerprint)`.
 * Multiple callers requesting the same page share one underlying translation request; the underlying
 * request is aborted only when all active subscribers abort or `abortDoc` / `abortAll` is invoked.
 */
export function createPageTranslationCoordinator(
  translateFn?: TranslateWithProtectionFn
): PageTranslationCoordinator {
  const executeTranslate: TranslateWithProtectionFn =
    translateFn ??
    (async (text, provider, opts) => {
      const { translateTextWithProtection } = await import("./translator");
      return translateTextWithProtection(text, provider, opts);
    });

  const inFlight = new Map<string, InFlightTranslation>();

  const attachSubscriber = (
    entry: InFlightTranslation,
    signal?: AbortSignal
  ): Promise<TranslationResult> => {
    if (signal?.aborted) {
      return Promise.resolve(abortedResult(entry.providerId));
    }

    return new Promise<TranslationResult>((resolve, reject) => {
      let settled = false;
      const sub: SubscriberEntry = { signal, aborted: false };
      entry.subscribers.add(sub);

      const detach = () => {
        sub.cleanup?.();
        sub.cleanup = undefined;
        entry.subscribers.delete(sub);
      };

      if (signal) {
        const onAbort = () => {
          if (settled) return;
          settled = true;
          sub.aborted = true;
          detach();
          if (entry.subscribers.size === 0 && !entry.controller.signal.aborted) {
            entry.controller.abort();
          }
          resolve(abortedResult(entry.providerId));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        sub.cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      entry.promise.then(
        (res) => {
          if (settled) return;
          settled = true;
          detach();
          if (signal?.aborted) {
            resolve(abortedResult(entry.providerId));
          } else {
            resolve(res);
          }
        },
        (err) => {
          if (settled) return;
          settled = true;
          detach();
          if (signal?.aborted) {
            resolve(abortedResult(entry.providerId));
          } else {
            reject(err);
          }
        }
      );
    });
  };

  const translate = (request: PageTranslationRequest): Promise<TranslationResult> => {
    if (request.signal?.aborted) {
      return Promise.resolve(abortedResult(request.provider.id));
    }
    if (!request.text.trim()) {
      return Promise.resolve({
        text: "",
        providerId: request.provider.id,
        usedFallback: false,
      });
    }

    const key = makeInFlightKey(request.docId, request.pageNum, request.fingerprint);
    let entry = inFlight.get(key);

    if (!entry) {
      const controller = new AbortController();
      const promise = executeTranslate(request.text, request.provider, {
        entities: request.entities,
        signal: controller.signal,
      }).finally(() => {
        if (inFlight.get(key) === entry) {
          inFlight.delete(key);
        }
      });

      entry = {
        docId: request.docId,
        providerId: request.provider.id,
        controller,
        promise,
        subscribers: new Set(),
      };
      inFlight.set(key, entry);
    }

    return attachSubscriber(entry, request.signal);
  };

  const isInFlight = (docId: string, pageNum: number, fingerprint: string): boolean => {
    return inFlight.has(makeInFlightKey(docId, pageNum, fingerprint));
  };

  const abortDoc = (docId: string): void => {
    for (const [key, entry] of inFlight.entries()) {
      if (entry.docId !== docId) continue;
      inFlight.delete(key);
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
    }
  };

  const abortAll = (): void => {
    for (const [key, entry] of inFlight.entries()) {
      inFlight.delete(key);
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
    }
  };

  return { translate, isInFlight, abortDoc, abortAll };
}
