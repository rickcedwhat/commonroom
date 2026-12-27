const unsupportedMediaExtensions = new Set(['bmp', 'tif', 'tiff', 'ico', 'heic', 'pdf', 'mp3', 'wav', 'ogg', 'mp4', 'mov', 'webm']);
export const fileExtension = file => { const name = file.split('/').at(-1), dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''; };
export const isUnsupportedMedia = file => unsupportedMediaExtensions.has(fileExtension(file));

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
