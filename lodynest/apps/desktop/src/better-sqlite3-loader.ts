import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

type BetterSqlite3Constructor = new (
  filename: string,
  options?: Record<string, unknown>
) => unknown;

let cachedConstructor: BetterSqlite3Constructor | null = null;

function resolveBetterSqlite3(): BetterSqlite3Constructor {
  if (cachedConstructor) return cachedConstructor;

  const candidates = [
    process.resourcesPath
      ? path.join(
          process.resourcesPath,
          'app.asar.unpacked',
          'resources',
          'cli',
          'node_modules',
          'better-sqlite3'
        )
      : undefined,
    typeof __dirname === 'string'
      ? path.resolve(__dirname, '../../resources/cli/node_modules/better-sqlite3')
      : undefined,
  ].filter((p): p is string => Boolean(p));

  const req = typeof require === 'function' ? require : createRequire(process.cwd() + '/index.js');
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedConstructor = req(candidate) as BetterSqlite3Constructor;
      return cachedConstructor;
    }
  }
  cachedConstructor = req('better-sqlite3') as BetterSqlite3Constructor;
  return cachedConstructor;
}

/**
 * Lazy proxy for `better-sqlite3` in LodyNest Desktop's embedded Local Mode main bundle.
 * Resolves the exact target-arch prebuild already staged in
 * `app.asar.unpacked/resources/cli/node_modules/better-sqlite3` without duplicating
 * native binaries or triggering `MODULE_NOT_FOUND` on startup.
 */
const DatabaseProxy = new Proxy(function BetterSqlite3Proxy() {}, {
  construct(_target, args, newTarget) {
    const Ctor = resolveBetterSqlite3();
    return Reflect.construct(Ctor, args, newTarget === DatabaseProxy ? Ctor : newTarget);
  },
  apply(_target, thisArg, args) {
    const Ctor = resolveBetterSqlite3();
    return Reflect.apply(Ctor as unknown as (...a: unknown[]) => unknown, thisArg, args);
  },
  get(_target, prop, receiver) {
    const Ctor = resolveBetterSqlite3();
    return Reflect.get(Ctor, prop, receiver);
  },
});

export default DatabaseProxy;
