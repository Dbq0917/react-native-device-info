import { act, renderHook } from '@testing-library/react-hooks';
import {
  clearAsyncValueCache,
  deviceInfoEmitter,
  fetchAsyncValue,
  useAsyncValue,
  useOnEvent,
  useOnMount,
} from '../src/internal/asyncHookWrappers';

describe('async-hook-wrappers', () => {
  let asyncGetter = jest.fn(() => Promise.resolve(true));
  let initialValue = false;

  beforeEach(() => {
    clearAsyncValueCache();
    asyncGetter.mockClear();
    initialValue = Math.random() > 0.5;
  });

  describe('useOnMount', () => {
    it('should exist as a function', () => {
      expect(typeof useOnMount).toBe('function');
    });

    it('should return initial value before effect load', async () => {
      const { result, waitForNextUpdate } = renderHook(() => useOnMount(asyncGetter, initialValue));
      expect(result.current).toEqual({
        loading: true,
        result: initialValue,
        error: null,
        retry: expect.any(Function),
      });
      await waitForNextUpdate();
    });

    it('should return a new Value after async result obtained', async () => {
      const { result, waitForNextUpdate } = renderHook(() => useOnMount(asyncGetter, initialValue));
      await waitForNextUpdate();

      expect(asyncGetter).toHaveBeenCalled();
      expect(result.current).toEqual({
        loading: false,
        result: true,
        error: null,
        retry: expect.any(Function),
      });
    });

    it('should share one in-flight request between two components using the same key', async () => {
      const modelGetter = jest.fn(() => Promise.resolve('iPhone 15 Pro'));

      const useTwoModelComponents = () => ({
        headerModel: useOnMount(modelGetter, 'unknown', 'device-model'),
        detailModel: useOnMount(modelGetter, 'unknown', 'device-model'),
      });

      const { result, waitFor } = renderHook(useTwoModelComponents);
      await waitFor(
        () =>
          result.current.headerModel.loading === false &&
          result.current.detailModel.loading === false,
        { timeout: 5000 }
      );

      expect(modelGetter).toHaveBeenCalledTimes(1);
      expect(result.current.headerModel.result).toBe('iPhone 15 Pro');
      expect(result.current.detailModel.result).toBe('iPhone 15 Pro');
      expect(result.current.headerModel.error).toBeNull();
      expect(result.current.detailModel.error).toBeNull();
    });

    it('should share one request for the legacy two-argument call form via the getter identity', async () => {
      const sharedGetter = jest.fn(() => Promise.resolve('shared-value'));

      const useTwice = () => ({
        first: useOnMount(sharedGetter, 'initial'),
        second: useOnMount(sharedGetter, 'initial'),
      });

      const { result, waitFor } = renderHook(useTwice);
      await waitFor(
        () => result.current.first.loading === false && result.current.second.loading === false,
        { timeout: 5000 }
      );

      expect(sharedGetter).toHaveBeenCalledTimes(1);
      expect(result.current.first.result).toBe('shared-value');
      expect(result.current.second.result).toBe('shared-value');
    });

    it('should keep a successful value cached across remounts without querying native again', async () => {
      const cachedGetter = jest.fn(() => Promise.resolve('cached-model'));

      const firstMount = renderHook(() => useOnMount(cachedGetter, 'unknown', 'stable-model'));
      await firstMount.waitFor(() => firstMount.result.current.loading === false, {
        timeout: 5000,
      });
      expect(firstMount.result.current.result).toBe('cached-model');
      firstMount.unmount();

      const remounted = renderHook(() => useOnMount(cachedGetter, 'unknown', 'stable-model'));
      expect(remounted.result.current.loading).toBe(false);
      expect(remounted.result.current.result).toBe('cached-model');

      expect(cachedGetter).toHaveBeenCalledTimes(1);
      remounted.unmount();
    });

    it('取值失败后重挂载能重试 (a failed fetch is retried by a remounted hook)', async () => {
      const flakyGetter = jest
        .fn()
        .mockRejectedValueOnce(new Error('permission dialog is still open'))
        .mockResolvedValueOnce('recovered-model');

      const firstMount = renderHook(() => useOnMount(flakyGetter, 'unknown', 'flaky-model'));

      await firstMount.waitForNextUpdate();
      expect(firstMount.result.current.loading).toBe(false);
      expect(firstMount.result.current.result).toBe('unknown');
      expect(firstMount.result.current.error).toBeInstanceOf(Error);
      expect((firstMount.result.current.error as Error).message).toBe(
        'permission dialog is still open'
      );
      expect(flakyGetter).toHaveBeenCalledTimes(1);

      firstMount.unmount();

      const remounted = renderHook(() => useOnMount(flakyGetter, 'unknown', 'flaky-model'));
      await remounted.waitForNextUpdate();

      expect(remounted.result.current.loading).toBe(false);
      expect(remounted.result.current.result).toBe('recovered-model');
      expect(remounted.result.current.error).toBeNull();
      expect(flakyGetter).toHaveBeenCalledTimes(2);
    });

    it('should recover through the returned retry action after a failed fetch', async () => {
      const flakyGetter = jest
        .fn()
        .mockRejectedValueOnce(new Error('temporary native failure'))
        .mockResolvedValueOnce('retried-model');

      const { result, waitFor } = renderHook(() =>
        useAsyncValue('retry-action-key', flakyGetter, 'unknown')
      );

      await waitFor(() => result.current.error !== null, { timeout: 5000 });
      expect(result.current.loading).toBe(false);

      await act(async () => {
        result.current.retry();
      });

      await waitFor(() => result.current.result === 'retried-model', { timeout: 5000 });
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBeNull();
      expect(flakyGetter).toHaveBeenCalledTimes(2);
    });

    it('supports the key-first signature and retries a failed fetch after remount', async () => {
      const flakyGetter = jest
        .fn()
        .mockRejectedValueOnce(new Error('key-first failure'))
        .mockResolvedValueOnce('key-first-recovered');

      const firstMount = renderHook(() =>
        useOnMount('key-first-signature', flakyGetter, 'initial')
      );
      await firstMount.waitForNextUpdate();
      expect(firstMount.result.current.error).toBeInstanceOf(Error);
      firstMount.unmount();

      const remounted = renderHook(() => useOnMount('key-first-signature', flakyGetter, 'initial'));
      await remounted.waitForNextUpdate();
      expect(remounted.result.current.result).toBe('key-first-recovered');
      expect(remounted.result.current.error).toBeNull();
      expect(flakyGetter).toHaveBeenCalledTimes(2);
    });

    it('should not write state after unmount while a request is still in flight', async () => {
      let resolveRequest: (value: string) => void = () => {};
      const pendingGetter = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveRequest = resolve;
          })
      );
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const mounted = renderHook(() =>
        useAsyncValue('unmount-guard-key', pendingGetter, 'unknown')
      );
      expect(mounted.result.current.loading).toBe(true);
      await mounted.waitFor(() => expect(pendingGetter).toHaveBeenCalledTimes(1), {
        timeout: 5000,
      });

      mounted.unmount();

      resolveRequest('late-model');
      await new Promise((resolve) => setTimeout(resolve, 0));

      const unmountedWarnings = consoleErrorSpy.mock.calls.filter(
        (call) =>
          typeof call[0] === 'string' &&
          call[0].includes("Can't perform a React state update on an unmounted component")
      );
      expect(unmountedWarnings).toHaveLength(0);
      consoleErrorSpy.mockRestore();

      const remounted = renderHook(() =>
        useAsyncValue('unmount-guard-key', pendingGetter, 'unknown')
      );
      expect(remounted.result.current.loading).toBe(false);
      expect(remounted.result.current.result).toBe('late-model');
      expect(pendingGetter).toHaveBeenCalledTimes(1);
      remounted.unmount();
    });
  });

  describe('shared async value cache', () => {
    it('should dedupe concurrent fetches for the same key at the store level', async () => {
      let resolveRequest: (value: string) => void = () => {};
      const getter = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveRequest = resolve;
          })
      );

      const firstRequest = fetchAsyncValue('store-inflight-key', getter);
      const secondRequest = fetchAsyncValue('store-inflight-key', getter);
      await Promise.resolve();

      expect(getter).toHaveBeenCalledTimes(1);

      resolveRequest('shared-store-value');
      await expect(Promise.all([firstRequest, secondRequest])).resolves.toEqual([
        'shared-store-value',
        'shared-store-value',
      ]);
    });

    it('should not keep a rejected request in the cache and refetch on the next call', async () => {
      const getter = jest
        .fn()
        .mockRejectedValueOnce(new Error('cache miss failure'))
        .mockResolvedValueOnce('cache recovered');

      await expect(fetchAsyncValue('store-failure-key', getter)).rejects.toThrow(
        'cache miss failure'
      );
      await expect(fetchAsyncValue('store-failure-key', getter)).resolves.toBe('cache recovered');
      expect(getter).toHaveBeenCalledTimes(2);
    });

    it('should serve a fulfilled value from the cache without invoking the getter again', async () => {
      const getter = jest.fn(() => Promise.resolve('stable-store-value'));

      await expect(fetchAsyncValue('store-hit-key', getter)).resolves.toBe('stable-store-value');
      await expect(fetchAsyncValue('store-hit-key', getter)).resolves.toBe('stable-store-value');
      expect(getter).toHaveBeenCalledTimes(1);
    });
  });

  describe('useOnEvent', () => {
    const eventName = 'event-hook-event';

    beforeEach(() => {
      deviceInfoEmitter.removeAllListeners(eventName);
    });

    it('should exist as a function', () => {
      expect(typeof useOnEvent).toBe('function');
    });

    it('should return a default value before effect load', async () => {
      const { result, waitForNextUpdate } = renderHook(() =>
        useOnEvent(eventName, asyncGetter, initialValue)
      );
      expect(result.current).toEqual({
        loading: true,
        result: initialValue,
        error: null,
        retry: expect.any(Function),
      });
      await waitForNextUpdate();
    });

    it('should return a new Value after async result obtained', async () => {
      const { result, waitForNextUpdate } = renderHook(() =>
        useOnEvent(eventName, asyncGetter, initialValue)
      );
      await waitForNextUpdate();

      expect(asyncGetter).toHaveBeenCalled();
      expect(result.current).toEqual({
        loading: false,
        result: true,
        error: null,
        retry: expect.any(Function),
      });
    });

    // TODO: add tests for NativeEventEmitter :/
  });
});
