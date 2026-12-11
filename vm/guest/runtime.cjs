const assert = require('node:assert/strict');
const { cpSync, existsSync, mkdirSync, readdirSync } = require('node:fs');
const { createRequire, isBuiltin } = require('node:module');
const { basename, dirname, join, relative, resolve } = require('node:path');

const output = resolve(process.argv[2]);
const fromBackend = createRequire(resolve('package.json'));
const esbuild = fromBackend('esbuild');
const lock = fromBackend('./package-lock.json').packages;

function copy(source, filter) {
  const destination = join(output, source);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true, filter });
}

const installed = new Set();
function includePackage(name, importer = '', optional = false) {
  for (let directory = importer; ; directory = dirname(directory)) {
    const source = join(directory, 'node_modules', name);
    const metadata = lock[source];
    if (metadata && existsSync(source)) {
      if (installed.has(source)) return;
      installed.add(source);
      copy(source, path => {
        const file = relative(source, path);
        if (basename(path) === 'node_modules') return false;
        if (name === '@prisma/client' && file.startsWith('runtime/')) {
          return file === 'runtime/library.js';
        }
        if (name === 'prisma') {
          return file !== 'prisma-client' && file !== 'build/public' && !/^build\/query_(compiler|engine)_bg\./.test(file);
        }
        if (name === '@prisma/engines' && basename(file).startsWith('libquery_engine-')) return false;
        return true;
      });
      for (const dependency of Object.keys(metadata.dependencies ?? {})) {
        includePackage(dependency, source, Object.hasOwn(metadata.optionalDependencies ?? {}, dependency));
      }
      for (const dependency of Object.keys(metadata.optionalDependencies ?? {})) includePackage(dependency, source, true);
      for (const dependency of Object.keys(metadata.peerDependencies ?? {})) {
        if (!metadata.peerDependenciesMeta?.[dependency]?.optional) includePackage(dependency, dirname(source));
      }
      return;
    }
    if (!directory || directory === '.') break;
  }
  assert(optional, `Missing runtime dependency ${name} imported from ${importer || 'backend'}`);
}

// Trace the compiled entry point, then copy original files to preserve Nest metadata and __dirname.
const { metafile } = esbuild.buildSync({
  entryPoints: ['dist/vm-main.js'],
  platform: 'node',
  packages: 'external',
  bundle: true,
  metafile: true,
  write: false,
  logOverride: { 'unsupported-dynamic-import': 'error', 'unsupported-require-call': 'error' },
});

for (const [file, { imports }] of Object.entries(metafile.inputs)) {
  assert(file.startsWith('dist/'), `Unexpected VM application input ${file}`);
  copy(file);
  for (const dependency of imports) {
    if (!dependency.external || isBuiltin(dependency.path)) continue;
    // The encoder references ts-node only when __filename is a TypeScript source file.
    if (file === 'dist/assistant/speaker-encoder-worker.js' && dependency.path === 'ts-node/register') continue;
    const components = dependency.path.split('/');
    const name = components.slice(0, dependency.path.startsWith('@') ? 2 : 1).join('/');
    includePackage(name);
  }
}

includePackage('prisma');
const client = 'node_modules/.prisma/client';
const engine = readdirSync(client).find(file => /^libquery_engine-.*\.so\.node$/.test(file));
assert(engine, 'Prisma generated client is missing its native query engine');
for (const file of ['default.js', 'index.js', 'package.json', 'schema.prisma', engine]) copy(join(client, file));
copy('prisma');
copy('package.json');
