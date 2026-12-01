import { useState, useEffect, useMemo } from 'react';
import { NativeEventEmitter, NativeModules } from 'react-native';
import type { AsyncHookResult } from './types';

/**
 * simple hook wrapper for async functions for 'on-mount / componentDidMount' that only need to fired once
 * @param asyncGetter async function that 'gets' something
 * @param initialResult -1 | false | 'unknown'
 */
export function useOnMount<T>(asyncGetter: () => Promise<T>, initialResult: T): AsyncHookResult<T> {
  const [response, setResponse] = useState<AsyncHookResult<T>>({
    loading: true,
    result: initialResult,
  });

  useEffect(() => {
    // async function cuz react complains if useEffect's effect param is an async function
    const getAsync = async () => {
      const result = await asyncGetter();
      setResponse({ loading: false, result });
    };

    getAsync();
  }, [asyncGetter]);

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
  const [response, setResponse] = useState<AsyncHookResult<T>>({
    loading: true,
    result: defaultValue,
  });

  useEffect(() => {
    let active = true;
    let eventSequence = 0;

    // Subscribe first so events that arrive while the initial query is in flight are not lost.
    const subscription = deviceInfoEmitter.addListener(eventName, (eventResult: T) => {
      if (!active) {
        return;
      }

      eventSequence += 1;
      setResponse({ loading: false, result: eventResult });
    });

    const querySequence = eventSequence;
    const getAsync = async () => {
      const result = await initialValueAsyncGetter();

      // Ignore a stale query result if an event has already superseded it.
      if (!active || querySequence !== eventSequence) {
        return;
      }

      setResponse({ loading: false, result });
    };

    getAsync();

    return () => {
      active = false;
      subscription.remove();
    };
  }, [eventName, initialValueAsyncGetter]);

  // loading will only be true while getting the initial value. After that, it will always be false, but a new result may occur
  return useMemo(() => response, [response]);
}
