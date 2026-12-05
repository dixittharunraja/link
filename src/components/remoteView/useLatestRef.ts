import { useEffect, useRef } from 'react';

/** A ref that always holds the latest `value`, for listeners that must not restart when it changes. */
export function useLatestRef<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}
