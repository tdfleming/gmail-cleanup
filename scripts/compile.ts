/**
 * Builds standalone `gmail-cleanup` executables with Bun (no Node.js needed to run them).
 *
 *   bun scripts/compile.ts            # this machine only
 *   bun scripts/compile.ts --all      # every supported platform
 *   bun scripts/compile.ts darwin-x64 linux-x64
 */
import path from 'node:path';

const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'windows-x64'] as const;
type Target = (typeof TARGETS)[number];

const root = path.resolve(import.meta.dir, '..');
const outDir = path.join(root, 'release');

function hostTarget(): Target {
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  const target = `${os}-${process.arch}` as Target;
  if (!TARGETS.includes(target)) throw new Error(`Unsupported host platform: ${target}`);
  return target;
}

const args = process.argv.slice(2);
const targets: Target[] = args.includes('--all')
  ? [...TARGETS]
  : args.length > 0
    ? args.map((a) => {
        if (!TARGETS.includes(a as Target)) throw new Error(`Unknown target "${a}". Choose from: ${TARGETS.join(', ')}`);
        return a as Target;
      })
    : [hostTarget()];

const stubDevtools: import('bun').BunPlugin = {
  name: 'stub-react-devtools-core',
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({
      path: path.join(root, 'src/stubs/react-devtools-core.ts'),
    }));
  },
};

let failed = false;
for (const target of targets) {
  const host = target === hostTarget();
  const name = target === 'windows-x64' ? 'gmail-cleanup-windows-x64.exe' : `gmail-cleanup-${target}`;
  const outfile = path.join(outDir, host && args.length === 0 ? (target.startsWith('windows') ? 'gmail-cleanup.exe' : 'gmail-cleanup') : name);
  const started = Date.now();
  const result = await Bun.build({
    entrypoints: [path.join(root, 'src/index.ts')],
    compile: {
      target: `bun-${target}`,
      outfile,
      // Behave the same in any working directory: don't pick up stray .env / bunfig.toml files.
      autoloadDotenv: false,
      autoloadBunfig: false,
    },
    minify: true,
    sourcemap: 'linked',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    plugins: [stubDevtools],
  } as Parameters<typeof Bun.build>[0]);

  if (!result.success) {
    failed = true;
    console.error(`✗ ${target}`);
    for (const log of result.logs) console.error(`  ${log}`);
    continue;
  }
  const size = (Bun.file(outfile).size / 1024 / 1024).toFixed(0);
  console.log(`✓ ${target.padEnd(13)} ${path.relative(root, outfile)}  (${size} MB, ${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

if (failed) process.exit(1);
