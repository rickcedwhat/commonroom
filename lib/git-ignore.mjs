import { spawn } from 'node:child_process';

export async function ignoredPaths(directory, paths) {
  if (!paths.length) return new Set();
  return new Promise(resolve => {
    const child = spawn('git', ['check-ignore', '-z', '--stdin'], { cwd: directory, stdio: ['pipe', 'pipe', 'ignore'] });
    const output = [];
    child.stdout.on('data', chunk => output.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', () => resolve(new Set()));
    child.on('close', code => resolve(code === 0 || code === 1
      ? new Set(Buffer.concat(output).toString('utf8').split('\0').filter(Boolean)) : new Set()));
    child.stdin.end(`${[...new Set(paths)].join('\0')}\0`);
  });
}
