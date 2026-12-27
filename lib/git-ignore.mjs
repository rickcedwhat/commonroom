import { spawn } from 'node:child_process';

export async function ignoredPaths(directory, paths, { strict = false, allowNonGit = false, signal } = {}) {
  if (!paths.length) return new Set();
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['check-ignore', '-z', '--stdin'], {
      cwd: directory, signal, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' },
    });
    const output = [], errors = [];
    const failed = () => strict ? reject(Error('Could not verify project exclusions')) : resolve(new Set());
    child.stdout.on('data', chunk => output.push(chunk));
    child.stderr.on('data', chunk => errors.push(chunk));
    child.stdin.on('error', failed);
    child.on('error', failed);
    child.on('close', code => {
      const message = Buffer.concat(errors).toString();
      if (allowNonGit && code === 128 && message.startsWith('fatal: not a git repository (or any of the parent directories): .git'))
        return resolve(new Set());
      if ((code !== 0 && code !== 1) || (strict && message)) return failed();
      resolve(new Set(Buffer.concat(output).toString('utf8').split('\0').filter(Boolean)));
    });
    child.stdin.end(`${[...new Set(paths)].join('\0')}\0`);
  });
}
