import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedDevelopmentBuild, sharedPluginCacheRoot, developmentDataDirectory } from './shared-plugin-cache.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pal-worktree-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = join(root, 'main');
  const b = join(root, 'branch');
  await mkdir(a);
  const git = (...args) => execFileSync('git', ['-C', a, ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  await writeFile(join(a, '.gitignore'), 'dist/\n');
  await writeFile(join(a, 'package.json'), JSON.stringify({ pal: { manifest: 'pal-manifest.json' } }));
  await writeFile(join(a, 'pal-manifest.json'), JSON.stringify({ main: 'dist/index.cjs' }));
  await writeFile(join(a, 'source.js'), 'one');
  await writeFile(join(a, 'lock.json'), 'dependencies');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  git('worktree', 'add', '-qb', 'fixture', b);
  const options = (directory, build, extra = {}) => ({
    directory, workspace: directory, build,
    sharedInputs: [join(directory, 'lock.json')], runtime: 'win32/x64/node-137/electron-136', ...extra,
  });
  const emit = async (directory, text = 'one') => {
    await mkdir(join(directory, 'dist'), { recursive: true });
    await writeFile(join(directory, 'dist/index.cjs'), text);
  };
  return { root, a, b, options, emit };
}

test('actual Git worktrees reuse outputs while keeping runtime data and restored files separate', async t => {
  const { a, b, options, emit } = await fixture(t);
  assert.equal(sharedPluginCacheRoot(a), sharedPluginCacheRoot(b));
  assert.notEqual(developmentDataDirectory(a), developmentDataDirectory(b));
  assert.equal(await cachedDevelopmentBuild(options(a, () => emit(a))), 'built');
  assert.equal(await cachedDevelopmentBuild(options(b, () => assert.fail('must reuse sibling cache'))), 'restored');
  await writeFile(join(b, 'dist/index.cjs'), 'branch mutation');
  assert.equal(await readFile(join(a, 'dist/index.cjs'), 'utf8'), 'one');
  await cachedDevelopmentBuild(options(b, () => assert.fail('shared entry must remain immutable')));
  assert.equal(await readFile(join(b, 'dist/index.cjs'), 'utf8'), 'one');
});

test('branch source, lockfile and runtime changes each miss the cache', async t => {
  const { a, b, options, emit } = await fixture(t);
  await cachedDevelopmentBuild(options(a, () => emit(a)));
  await writeFile(join(b, 'source.js'), 'two');
  assert.equal(await cachedDevelopmentBuild(options(b, () => emit(b, 'two'))), 'built');
  await writeFile(join(b, 'lock.json'), 'new dependencies');
  assert.equal(await cachedDevelopmentBuild(options(b, () => emit(b, 'three'))), 'built');
  assert.equal(await cachedDevelopmentBuild(options(b, () => emit(b, 'four'), { runtime: 'other ABI' })), 'built');
  assert.equal(await readFile(join(a, 'dist/index.cjs'), 'utf8'), 'one');
});

test('concurrent publishers never expose partial artifacts or mix branch output', async t => {
  const { a, b, options, emit } = await fixture(t);
  let count = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const build = directory => async () => {
    if (++count === 2) release();
    await gate;
    await emit(directory);
  };
  await Promise.all([cachedDevelopmentBuild(options(a, build(a))), cachedDevelopmentBuild(options(b, build(b)))]);
  assert.equal((await readdir(sharedPluginCacheRoot(a))).filter(x => !x.startsWith('.')).length, 1);
  await cachedDevelopmentBuild(options(b, () => assert.fail('complete winner should be reusable')));
  assert.equal(await readFile(join(b, 'dist/index.cjs'), 'utf8'), 'one');
});

test('failed and source-racing builds do not publish cache entries', async t => {
  const { a, options, emit } = await fixture(t);
  await assert.rejects(cachedDevelopmentBuild(options(a, async () => { throw new Error('failed'); })), /failed/);
  await assert.rejects(cachedDevelopmentBuild(options(a, async () => {
    await emit(a);
    await writeFile(join(a, 'source.js'), 'edited during build');
  })), /changed during build/);
  assert.equal(await cachedDevelopmentBuild(options(a, () => emit(a, 'fresh'))), 'built');
});

test('corrupt cache contents are not restored', async t => {
  const { a, b, options, emit } = await fixture(t);
  await cachedDevelopmentBuild(options(a, () => emit(a)));
  const root = sharedPluginCacheRoot(a);
  const [key] = await readdir(root);
  await writeFile(join(root, key, 'dist/index.cjs'), 'corrupt');
  assert.equal(await cachedDevelopmentBuild(options(b, () => emit(b, 'rebuilt'))), 'built');
  assert.equal(await readFile(join(b, 'dist/index.cjs'), 'utf8'), 'rebuilt');
});
