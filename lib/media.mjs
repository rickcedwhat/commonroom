export async function readLimitedBytes(handle, limit) {
  const bounded = Buffer.alloc(limit + 1);
  let length = 0;
  while (length < bounded.length) {
    const { bytesRead } = await handle.read(bounded, length, bounded.length - length, length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  return { bytes: bounded.subarray(0, length), exceeded: length > limit };
}
