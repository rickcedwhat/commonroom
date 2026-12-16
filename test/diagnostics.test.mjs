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
