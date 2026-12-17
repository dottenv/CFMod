import { useEffect, useRef, useState } from "react";

/** Подтверждение удаления двойным нажатием в течение заданного окна. */
export function useDoubleTap(timeoutMs: number, onConfirm: () => void) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmRef = useRef(onConfirm);
  confirmRef.current = onConfirm;

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    []
  );

  const tap = (): void => {
    if (armed) {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      setArmed(false);
      confirmRef.current();
      return;
    }
    setArmed(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setArmed(false);
    }, timeoutMs);
  };

  return { armed, tap };
}
