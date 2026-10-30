/**
 * Stand-ins for projectPaths' readers (`readProjectFile`, `listProjectDir`,
 * `projectEntryExists`, `isPlainProjectFile`) for the unit tests that replace `fs` with mocks and
 * invent the files a loader reads.
 *
 * The real readers look at the disk with lstat, open (O_NOFOLLOW), fstat and
 * read, which a test that mocks `readFileSync` and friends cannot feed. Those
 * tests are about what a loader does with the text — its parsing, precedence
 * and caps — so they get readers that take the text from the mocked `fs`. What
 * the real readers refuse (symlinks, special files, symlinked directories,
 * oversize files) is tested against real files in projectPaths.read.test.ts
 * and the *.symlink.test.ts files, once per loader.
 */

type Fn = (...args: any[]) => any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface MockedFs {
  readFileSync: Fn;
  statSync?: Fn;
  existsSync?: Fn;
  readdirSync?: Fn;
}

export function mockedFsReaders(fs: MockedFs) {
  return {
    readProjectFile(_root: string, path: string, opts: { maxBytes?: number; truncate?: boolean } = {}) {
      const max = opts.maxBytes ?? 1024 * 1024;
      // A file the test says does not exist (a loader checks existsSync first).
      try { if (fs.existsSync && fs.existsSync(path) === false) return null; } catch { /* fall through */ }
      let stat: { isFile?: () => boolean; size?: number } | undefined;
      try { stat = fs.statSync?.(path); } catch { stat = undefined; }
      if (stat && typeof stat.isFile === 'function' && !stat.isFile()) return null;
      if (stat && typeof stat.size === 'number' && stat.size > max && !opts.truncate) return null;
      let raw: unknown;
      try { raw = fs.readFileSync(path, 'utf-8'); } catch { return null; }
      if (typeof raw !== 'string') return null;
      if (Buffer.byteLength(raw) > max) {
        return opts.truncate ? { text: raw.slice(0, max), truncated: true } : null;
      }
      return { text: raw, truncated: false };
    },
    listProjectDir(_root: string, dir: string): string[] {
      try {
        if (fs.existsSync && !fs.existsSync(dir)) return [];
        const names = fs.readdirSync?.(dir);
        return Array.isArray(names) ? names.map(String) : [];
      } catch { return []; }
    },
    // lstat-based on the real disk; here "exists" is whatever the test's mocked existsSync says.
    projectEntryExists(_root: string, path: string): boolean {
      try { return !!fs.existsSync?.(path); } catch { return false; }
    },
    isPlainProjectFile(_root: string, path: string): boolean {
      try {
        const stat = fs.statSync?.(path);
        return !!stat && typeof stat.isFile === 'function' && stat.isFile();
      } catch { return false; }
    },
  };
}

/**
 * The same for privateFiles' writers (`ensureHomePrivateDir`,
 * `writePrivateFile`, ...), for the tests that assert the `writeFileSync` and
 * `mkdirSync` calls a module makes against a mocked `fs`. The real ones open
 * the file with a mode and tighten an old one; their modes are tested against
 * real directories in privateFiles.test.ts and privateModes.test.ts.
 */
export function mockedFsWriters(fs: { writeFileSync: Fn; mkdirSync: Fn; existsSync?: Fn; appendFileSync?: Fn }) {
  const ensure = (dir: string): void => {
    if (!fs.existsSync || !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  };
  return {
    ensureHomePrivateDir: ensure,
    ensurePrivateDir: ensure,
    writePrivateFile: (path: string, data: string) => fs.writeFileSync(path, data),
    writeHomePrivateFile: (path: string, data: string) => {
      const dir = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')));
      ensure(dir);
      fs.writeFileSync(path, data);
    },
    appendPrivateFile: (path: string, data: string) => fs.appendFileSync?.(path, data),
  };
}
