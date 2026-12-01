import { act, renderHook } from '@testing-library/react-hooks';
import { useOnMount, useOnEvent, deviceInfoEmitter } from '../src/internal/asyncHookWrappers';

describe('async-hook-wrappers', () => {
  let asyncGetter = jest.fn(() => Promise.resolve(true));
  let initialValue = false;
  beforeEach(() => {
    asyncGetter.mockClear();
    initialValue = Math.random() > 0.5;
  });

  describe('useOnMount', () => {
    it('should exist as a function', () => {
      expect(typeof useOnMount).toBe('function');
    });
    it('should return initial value before effect load', async () => {
      const { result, waitForNextUpdate } = renderHook(() => useOnMount(asyncGetter, initialValue));
      expect(result.current).toEqual({ loading: true, result: initialValue });
      await waitForNextUpdate();
    });

    it('should return a new Value after async result obtained', async () => {
      const { result, waitForNextUpdate } = renderHook(() => useOnMount(asyncGetter, initialValue));
      await waitForNextUpdate();

      expect(asyncGetter).toHaveBeenCalled();
      expect(result.current).toEqual({ loading: false, result: true });
    });

    it('should not refetch on re-render when the getter is an inline arrow', async () => {
      const getDeviceName = jest.fn(() => Promise.resolve('Test Device'));

      // The page writes the getter inline in the render body, so every render
      // hands useOnMount a brand-new function reference.
      const { result, rerender, waitForNextUpdate } = renderHook(() =>
        useOnMount(() => getDeviceName(), 'unknown')
      );

      expect(result.current).toEqual({ loading: true, result: 'unknown' });
      await waitForNextUpdate();
      expect(result.current).toEqual({ loading: false, result: 'Test Device' });
      expect(getDeviceName).toHaveBeenCalledTimes(1);

      // Unrelated re-renders used to re-run the effect and fire the getter
      // again; the single mount flow must stay the only fetch.
      rerender();
      rerender();
      rerender();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(getDeviceName).toHaveBeenCalledTimes(1);
      expect(result.current).toEqual({ loading: false, result: 'Test Device' });
    });

    it('should fetch fresh device info again after a remount', async () => {
      const getDeviceName = jest
        .fn()
        .mockResolvedValueOnce('Old Device')
        .mockResolvedValueOnce('New Device');

      const firstMount = renderHook(() => useOnMount(getDeviceName, 'unknown'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(firstMount.result.current).toEqual({ loading: false, result: 'Old Device' });
      expect(getDeviceName).toHaveBeenCalledTimes(1);
      firstMount.unmount();

      // Coming back to the device info page mounts a fresh flow that must
      // query the native getter again instead of reusing the old request.
      const secondMount = renderHook(() => useOnMount(getDeviceName, 'unknown'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(secondMount.result.current).toEqual({ loading: false, result: 'New Device' });
      expect(getDeviceName).toHaveBeenCalledTimes(2);
      secondMount.unmount();
    });

    it('should not commit a result that resolves after unmount', async () => {
      let resolveDeviceName: (name: string) => void = () => {};
      const pendingGetter = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveDeviceName = resolve;
          })
      );
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const { result, unmount } = renderHook(() => useOnMount(pendingGetter, 'unknown'));
      expect(result.current).toEqual({ loading: true, result: 'unknown' });
      expect(pendingGetter).toHaveBeenCalledTimes(1);

      unmount();
      resolveDeviceName('Late Device');
      await new Promise((resolve) => setTimeout(resolve, 0));

      const unmountedStateWarnings = consoleErrorSpy.mock.calls.filter(
        (call) =>
          typeof call[0] === 'string' &&
          call[0].includes("Can't perform a React state update on an unmounted component")
      );
      expect(unmountedStateWarnings).toHaveLength(0);
      consoleErrorSpy.mockRestore();
    });
  });

  describe('useOnEvent', () => {
    const eventName = 'event-hook-event';
    beforeEach(() => {
      deviceInfoEmitter.removeAllListeners(eventName);
    });
    beforeAll((done) => {
      done();
    });
    it('should exist as a function', () => {
      expect(typeof useOnEvent).toBe('function');
    });

    it('should return a default value before effect load', async () => {
      const { result, waitForNextUpdate } = renderHook(() =>
        useOnEvent(eventName, asyncGetter, initialValue)
      );
      expect(result.current).toEqual({ loading: true, result: initialValue });
      await waitForNextUpdate();
    });

    it('should return a new Value after async result obtained', async () => {
      const { result, waitForNextUpdate } = renderHook(() =>
        useOnEvent(eventName, asyncGetter, initialValue)
      );
      await waitForNextUpdate();

      expect(asyncGetter).toHaveBeenCalled();
      expect(result.current).toEqual({ loading: false, result: true });
    });

    // TODO: add tests for NativeEventEmitter :/
  });
});
