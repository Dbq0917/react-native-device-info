import { useState, useEffect, useMemo, useRef } from 'react';
import { NativeEventEmitter, NativeModules } from 'react-native';
import type { AsyncHookResult } from './types';

/**
 * simple hook wrapper for async functions for 'on-mount / componentDidMount' that only need to fired once
 *
 * The fetch lives in a single mount effect and always reads the getter through
 * a ref, so an inline arrow recreated on every render no longer changes the
 * effect dependencies and retriggers the request. A monotonic request id makes
 * sure only the latest result is committed, and the active flag drops results
 * that resolve after the hook unmounted.
 * @param asyncGetter async function that 'gets' something
 * @param initialResult -1 | false | 'unknown'
 */
export function useOnMount<T>(asyncGetter: () => Promise<T>, initialResult: T): AsyncHookResult<T> {
  const [response, setResponse] = useState<AsyncHookResult<T>>({
    loading: true,
    result: initialResult,
  });

  // Latest getter, kept in a ref so per-render inline arrow identity churn is
  // never part of the mount effect's dependency list.
  const asyncGetterRef = useRef(asyncGetter);
  asyncGetterRef.current = asyncGetter;

  // Monotonic id of the fetch owned by the current mount flow; only the
  // newest request is allowed to write its result into state.
  const latestRequestIdRef = useRef(0);

  useEffect(() => {
    const requestId = latestRequestIdRef.current + 1;
    latestRequestIdRef.current = requestId;
    let isActive = true;

    // async function cuz react complains if useEffect's effect param is an async function
    const getAsync = async () => {
      const result = await asyncGetterRef.current();
      if (!isActive || requestId !== latestRequestIdRef.current) {
        return;
      }
      setResponse({ loading: false, result });
    };

    getAsync();

    return () => {
      isActive = false;
    };
  }, []);

  return response;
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
  const { loading, result: initialResult } = useOnMount(initialValueAsyncGetter, defaultValue);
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
  return useMemo(() => ({ loading, result }), [loading, result]);
}
