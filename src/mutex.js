/** Простой mutex на цепочке промисов: последовательные мутации in-memory состояния. */
export function createMutex() {
  let tail = Promise.resolve();
  return function withLock(fn) {
    const result = tail.then(fn, fn);
    tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };
}
