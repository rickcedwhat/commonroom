import test from 'node:test';
import assert from 'node:assert/strict';
import { fileExtension, isUnsupportedMedia, readLimitedBytes } from '../lib/media.mjs';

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

test('extensionless media names remain editable text candidates', () => {
  assert.equal(fileExtension('png'), '');
  assert.equal(fileExtension('folder/pdf'), '');
  assert.equal(fileExtension('folder/photo.PNG'), 'png');
  assert.equal(isUnsupportedMedia('folder/pdf'), false);
  assert.equal(isUnsupportedMedia('folder/.pdf'), false);
  assert.equal(isUnsupportedMedia('folder/report.PDF'), true);
});
