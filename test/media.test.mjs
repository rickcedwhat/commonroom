import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLimitedBytes } from '../lib/media.mjs';

test('media read stops after the first byte beyond the limit', async () => {
  const content = Buffer.from('123456789abcdef');
  const positions = [];
  const handle = { async read(buffer, offset, length, position) {
    positions.push(position);
    const count = Math.min(length, 3, content.length - position);
    content.copy(buffer, offset, position, position + count);
    return { bytesRead: count };
  } };
  const result = await readLimitedBytes(handle, 8);
  assert.equal(result.exceeded, true);
  assert.equal(result.bytes.toString(), '123456789');
  assert.deepEqual(positions, [0, 3, 6]);
});

test('extensionless media names remain editable text candidates', async () => {
  const source = await fs.readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/main.js'), 'utf8');
  const start = source.indexOf('const fileExtension =');
  const end = source.indexOf('const isImageFile =', start);
  assert.ok(start >= 0 && end > start);
  const extension = vm.runInNewContext(`${source.slice(start, end)}\nfileExtension`);
  assert.equal(extension('png'), '');
  assert.equal(extension('folder/pdf'), '');
  assert.equal(extension('folder/photo.PNG'), 'png');
});
