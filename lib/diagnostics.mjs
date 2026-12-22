import fs from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

// One compiler per server. Bound concurrent work and release memory after idle.
let worker, idle, pending = 0, tail = Promise.resolve();
function stop() {
  worker?.terminate();
  worker = undefined;
}

async function run(request) {
  clearTimeout(idle);
  worker ??= new Worker(new URL('./ts-check.mjs', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 384 },
  });
  const current = worker;
  return new Promise(resolve => {
    const timeout = setTimeout(failed, 10000);
    function failed() { finish(null); }
    function finish(result) {
      clearTimeout(timeout);
      current.off('message', finish);
      current.off('error', failed);
      current.off('exit', failed);
      if (!result) stop();
      else idle = setTimeout(stop, 30000).unref();
      resolve(result);
    }
    current.once('message', finish);
    current.once('error', failed);
    current.once('exit', failed);
    current.postMessage(request);
  });
}

export async function diagnostics(root, file, content, response) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const config = path.join(dir, 'tsconfig.json');
    // Keep the logical location for relative includes, even for linked configs.
    const target = await fs.realpath(config).catch(() => null);
    if (target?.startsWith(root + path.sep) && (await fs.stat(target).catch(() => null))?.isFile()) {
      if (pending >= 4) return null;
      pending++;
      const job = tail.then(() => response.destroyed ? null : run({ root, file, content, config }));
      tail = job.catch(() => null);
      try { return await job; } finally { pending--; }
    }
    if (dir === root || dir === path.dirname(dir)) return null;
  }
}
