// Only the piece of node:async_hooks the Worker uses (nodejs_compat). Bringing all of @types/node into the Worker
// tsconfig would mix Node globals with workerd's.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
  }
}
