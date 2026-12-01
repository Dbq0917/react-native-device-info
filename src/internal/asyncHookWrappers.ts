import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NativeEventEmitter, NativeModules } from 'react-native';
import type { AsyncHookResult } from './types';

/**
 * One entry in the shared, keyed async-value cache.
 *
 * `pending` entries hold the promise shared by every caller that asks for the
 * same key while the request is in flight. `fulfilled` entries hold a stable
 * value that is reused across hook mounts. Rejected requests never get an
 * entry: the pending entry is removed as soon as the request fails.
 */
type AsyncCacheEntry =
  | { status: 'pending'; promise: Promise<unknown> }
  | { status: 'fulfilled'; value: unknown };

const asyncValueCache = new Map<string, AsyncCacheEntry>();

/**
 * Stable fallback keys for {@link useOnMount} callers that do not pass an
 * explicit key. The getter reference itself identifies the fetch chain so
 * two hook instances backed by the same getter still share one request.
 */
const fallbackGetterKeys = new WeakMap<() => Promise<unknown>, string>();
let fallbackGetterKeySequence = 0;

function getFallbackGetterKey(asyncGetter: () => Promise<unknown>): string {
  let key = fallbackGetterKeys.get(asyncGetter);
  if (!key) {
    fallbackGetterKeySequence += 1;
    key = `async-getter:${fallbackGetterKeySequence}`;
    fallbackGetterKeys.set(asyncGetter, key);
  }
  return key;
}

/**
 * Clears the shared async-value cache. Primarily intended for test isolation.
 */
export function clearAsyncValueCache(): void {
  asyncValueCache.clear();
}

/**
 * Fetches the value for `key` through `asyncGetter` with shared in-flight
 * requests and a cache of successful results.
 *
 * - Concurrent calls with the same key join the same promise, so the native
 *   getter is invoked only once.
 * - A fulfilled value is cached and returned immediately on later calls.
 * - A rejected request removes its pending entry, so the next call retries
 *   instead of replaying the failure.
 */
export function fetchAsyncValue<T>(key: string, asyncGetter: () => Promise<T>): Promise<T> {
  const existingEntry = asyncValueCache.get(key);
  if (existingEntry) {
    if (existingEntry.status === 'fulfilled') {
      return Promise.resolve(existingEntry.value as T);
    }
    return existingEntry.promise as Promise<T>;
  }

  const request = Promise.resolve().then(() => asyncGetter());
  const sharedRequest = request.then(
    (value) => {
      asyncValueCache.set(key, { status: 'fulfilled', value });
      return value;
    },
    (error: unknown) => {
      // The failed attempt must not stay in the cache: retry/remount has to
      // issue a fresh request and be able to recover.
      if (asyncValueCache.get(key)?.status === 'pending') {
        asyncValueCache.delete(key);
      }
      throw error;
    }
  );

  asyncValueCache.set(key, { status: 'pending', promise: sharedRequest });
  return sharedRequest;
}

interface AsyncHookState<T> {
  loading: boolean;
  result: T;
  error: unknown;
}

/**
 * simple hook wrapper for async functions for 'on-mount / componentDidMount' that only need to fired once
 * @param asyncGetter async function that 'gets' something
 * @param initialResult -1 | false | 'unknown'
 * @param key optional stable cache key. Callers that want two components to
 * share one native request (and to reuse the value across remounts) should
 * pass the same key, e.g. `'deviceName'` or `` `hasSystemFeature:${feature}` ``.
 *
 * The key may also be supplied as the first argument, i.e.
 * `useOnMount(key, asyncGetter, initialResult)`.
 */
export function useOnMount<T>(
  asyncGetter: () => Promise<T>,
  initialResult: T,
  key?: string
): AsyncHookResult<T>;
export function useOnMount<T>(
  key: string,
  asyncGetter: () => Promise<T>,
  initialResult: T
): AsyncHookResult<T>;
export function useOnMount<T>(
  first: string | (() => Promise<T>),
  second: T | (() => Promise<T>),
  third?: T | string
): AsyncHookResult<T> {
  let key: string | undefined;
  let asyncGetter: () => Promise<T>;
  let initialResult: T;

  if (typeof first === 'string') {
    key = first;
    asyncGetter = second as () => Promise<T>;
    initialResult = third as T;
  } else {
    asyncGetter = first;
    initialResult = second as T;
    key = typeof third === 'string' ? third : undefined;
  }

  return useAsyncValue(
    key ?? getFallbackGetterKey(asyncGetter as () => Promise<unknown>),
    asyncGetter,
    initialResult
  );
}

/**
 * Keyed async-value hook backed by the shared cache.
 *
 * The first mount for a key starts (or joins) the shared request; a remount
 * after a successful fetch renders the cached value immediately without
 * touching the native module again. A failed fetch exposes `error` and a
 * `retry` action; because failures are evicted from the cache, retrying or
 * remounting starts a fresh request that can succeed. State updates from a
 * request are ignored after the hook unmounts.
 */
export function useAsyncValue<T>(
  key: string,
  asyncGetter: () => Promise<T>,
  initialResult: T
): AsyncHookResult<T> {
  const [state, setState] = useState<AsyncHookState<T>>(() => {
    const cachedEntry = asyncValueCache.get(key);
    if (cachedEntry && cachedEntry.status === 'fulfilled') {
      return { loading: false, result: cachedEntry.value as T, error: null };
    }
    return { loading: true, result: initialResult, error: null };
  });

  const mountedRef = useRef(true);
  const requestSequenceRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runFetch = useCallback(
    (resetPendingState: boolean) => {
      const cachedEntry = asyncValueCache.get(key);
      if (cachedEntry && cachedEntry.status === 'fulfilled') {
        setState({ loading: false, result: cachedEntry.value as T, error: null });
        return;
      }

      const sequence = requestSequenceRef.current + 1;
      requestSequenceRef.current = sequence;
      if (resetPendingState) {
        setState((previous) => ({ ...previous, loading: true, error: null }));
      }

      // async function cuz react complains if useEffect's effect param is an async function
      fetchAsyncValue(key, asyncGetter).then(
        (result) => {
          if (!mountedRef.current || requestSequenceRef.current !== sequence) {
            return;
          }
          setState({ loading: false, result, error: null });
        },
        (error: unknown) => {
          if (!mountedRef.current || requestSequenceRef.current !== sequence) {
            return;
          }
          setState((previous) => ({ loading: false, result: previous.result, error }));
        }
      );
    },
    [key, asyncGetter]
  );

  const retry = useCallback(() => {
    runFetch(true);
  }, [runFetch]);

  useEffect(() => {
    // The useState initializer already hydrates a fulfilled cache entry and
    // starts in the loading state on a cache miss, so the mount fetch only
    // needs to run when there is no stable value to render.
    if (asyncValueCache.get(key)?.status !== 'fulfilled') {
      runFetch(false);
    }
  }, [key, runFetch]);

  return {
    loading: state.loading,
    result: state.result,
    error: state.error,
    retry,
  };
}

export const deviceInfoEmitter = new NativeEventEmitter(NativeModules.RNDeviceInfo);

/**
 * simple hook wrapper for handling events
 * @param eventName
 * @param initialValueAsyncGetter
 * @param defaultValue
 */
export function useOnEvent<T>(
  eventName: string,
  initialValueAsyncGetter: () => Promise<T>,
  defaultValue: T
): AsyncHookResult<T> {
  const { loading, result: initialResult, error, retry } = useOnMount(
    initialValueAsyncGetter,
    defaultValue,
    eventName
  );
  const [result, setResult] = useState<T>(defaultValue);

  // sets the result to what the intial value is on mount
  useEffect(() => {
    setResult(initialResult);
  }, [initialResult]);

  // - set up the event listener to set the result
  // - set up the clean up function to remove subscription on unmount
  useEffect(() => {
    const subscription = deviceInfoEmitter.addListener(eventName, setResult);
    return () => subscription.remove();
  }, [eventName]);

  // loading will only be true while getting the inital value. After that, it will always be false, but a new result may occur
  return useMemo(() => ({ loading, result, error, retry }), [loading, result, error, retry]);
}
