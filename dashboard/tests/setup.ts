// MSW's Node interceptor uses Promise.withResolvers (Node 22+). package.json asks for Node 22,
// but this keeps the tests running on Node 20 too (e.g. Ubuntu's default in WSL).
if (!('withResolvers' in Promise)) {
  Object.assign(Promise, {
    withResolvers<T>() {
      let resolve!: (v: T | PromiseLike<T>) => void;
      let reject!: (e?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    },
  });
}
