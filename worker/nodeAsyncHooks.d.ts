// Só o pedaço de node:async_hooks que o Worker usa (nodejs_compat). Trazer @types/node inteiro para
// o tsconfig do Worker misturaria os globais do Node com os do workerd.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
  }
}
