import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFile } from '../lib/ts-check.mjs';

test('project diagnostics use inherited options, local types and unsaved content within the checkout', async t => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'commonroom-types-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, 'project');
  const file = join(root, 'app.ts');
  const config = join(root, 'tsconfig.json');
  await mkdir(root);
  await writeFile(file, 'const saved: number = 1;');
  await writeFile(config, '{"extends":"./base.json","include":["*.ts"]}');
  await writeFile(join(root, 'base.json'), JSON.stringify({
    compilerOptions: { strict: true, module: 'ESNext', moduleResolution: 'Bundler', paths: { '@data': ['./data.ts'] } },
  }));
  await writeFile(join(root, 'data.ts'), 'export const value: string = "ok";');
  await writeFile(join(root, 'env.d.ts'), 'declare const label: string;');
  await writeFile(join(temp, 'outside.ts'), 'export const secret = 1;');
  await symlink(join(temp, 'outside.ts'), join(root, 'link.ts'));
  const content = [
    "import { value } from '@data';",
    'const ok: string = value + label;',
    'const wrong: string = null;',
    "import { secret } from './link';",
    "import { missing } from '../outside';",
  ].join('\n');
  const markers = checkFile({ root, file, config, content });
  assert.deepEqual(markers.map(m => m.code), [2322, 2307, 2307]);
  assert.equal(content.slice(markers[0].start, markers[0].start + markers[0].length), 'wrong');
});

test('TS18003 keeps path aliases and strict checks for the explicitly opened file', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'commonroom-no-inputs-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'app.ts');
  const config = join(root, 'tsconfig.json');
  const content = "import { value } from '@data';\nconst wrong: typeof value = null;";
  await writeFile(file, content);
  await writeFile(join(root, 'data.ts'), 'export const value: string = "ok";');
  const options = {
    include: ['empty/**/*.ts'],
    compilerOptions: { strict: true, paths: { '@data': ['./data.ts'] } },
  };
  await writeFile(config, JSON.stringify(options));
  assert.deepEqual(checkFile({ root, file, config, content }).map(m => m.code), [2322]);
  await writeFile(config, JSON.stringify({ ...options, extends: './missing.json' }));
  assert.throws(() => checkFile({ root, file, config, content }), /Invalid project configuration/);
});

test('linked declarations participate in globs and broken inherited configs fail closed', async t => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'commonroom-linked-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, 'project');
  const file = join(root, 'main.ts');
  const config = join(root, 'tsconfig.json');
  const content = 'const text: string = linkedLabel + folderLabel;';
  await mkdir(join(root, 'shared'), { recursive: true });
  await writeFile(file, content);
  await writeFile(join(root, 'shared', 'folder.d.ts'), 'declare const folderLabel: string;');
  await writeFile(join(root, 'original.d.ts'), 'declare const linkedLabel: string;');
  await symlink('original.d.ts', join(root, 'link.d.ts'));
  await symlink('shared', join(root, 'types'));
  await symlink('missing', join(root, 'broken.d.ts'));
  await writeFile(config, '{"include":["main.ts","link*.ts","types/**/*.ts"]}');
  assert.deepEqual(checkFile({ root, file, config, content }), []);
  await writeFile(config, '{"extends":"./missing.json"}');
  assert.throws(() => checkFile({ root, file, config, content }), /Invalid project configuration/);
  await writeFile(join(temp, 'outside.json'), '{}');
  await writeFile(config, '{"extends":"../outside.json"}');
  assert.throws(() => checkFile({ root, file, config, content }), /Invalid project configuration/);
});

test('the compiler refuses a different file opened after path validation', async t => {
  const { default: fs } = await import('node:fs');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'commonroom-input-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'tsconfig.json');
  const file = join(root, 'main.ts');
  const content = 'const n = 1;';
  await writeFile(config, '{}');
  await writeFile(file, content);
  const open = fs.openSync;
  const read = fs.readFileSync;
  let replacement, readReplacement = false;
  t.mock.method(fs, 'openSync', (name, ...args) => {
    if (name !== config) return open(name, ...args);
    replacement = open(file, ...args);
    return replacement;
  });
  t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (name === replacement) readReplacement = true;
    return read(name, ...args);
  });
  assert.throws(() => checkFile({ root, file, config, content }), /Compiler input changed|Unreadable tsconfig/);
  assert.ok(Number.isInteger(replacement));
  assert.equal(readReplacement, false);
  assert.throws(() => fs.fstatSync(replacement), { code: 'EBADF' });
});
