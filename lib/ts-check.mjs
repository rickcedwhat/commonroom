import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parentPort } from 'node:worker_threads';

// Never load a project's compiler, plugins or executable config. Limit compiler
// reads (including extends, wildcard includes and dependency symlinks) to this
// checkout and Commonroom's own TypeScript standard library.
const library = path.dirname(ts.getDefaultLibFilePath({}));
function projectHost(root, file, content) {
  const host = ts.createCompilerHost({});
  const resolve = name => {
    try {
      const full = fs.realpathSync.native(path.resolve(root, name));
      if (full === root || full.startsWith(root + path.sep)) {
        if (!path.relative(root, full).split(path.sep).some(part => ['.git', '.commonroom', '.commonroom-trash'].includes(part))) return full;
      }
      if (path.dirname(full) === library && /^lib[\w.]*\.d\.ts$/.test(path.basename(full))) return full;
    } catch {}
  };
  function stat(name) {
    const full = resolve(name);
    return full && fs.statSync(full, { throwIfNoEntry: false });
  }
  function entries(name) {
    const files = [], directories = [];
    const full = resolve(name);
    if (full) for (const item of fs.readdirSync(full, { withFileTypes: true })) {
      if (item.isDirectory()) directories.push(item.name);
      if (item.isFile()) files.push(item.name);
    }
    return { files, directories };
  }
  host.getCurrentDirectory = () => root;
  host.realpath = name => resolve(name) ?? name;
  host.directoryExists = name => !!stat(name)?.isDirectory();
  host.fileExists = name => !!stat(name)?.isFile();
  host.getDirectories = name => entries(name).directories;
  host.readDirectory = (dir, extensions, excludes, includes, depth) =>
    ts.matchFiles(dir, extensions, excludes, includes, ts.sys.useCaseSensitiveFileNames, root, depth, entries, host.realpath);
  host.readFile = name => {
    const full = resolve(name);
    if (full === file) return content;
    if (!full) return undefined;
    const info = fs.statSync(full, { throwIfNoEntry: false });
    if (info?.isFile() && info.size <= 8_000_000) return ts.sys.readFile(full);
  };
  host.trace = () => {};
  return host;
}

export function checkFile({ root, file, content, config }) {
  const host = projectHost(root, file, content);
  const parsed = ts.readConfigFile(config, host.readFile);
  if (parsed.error) throw new Error('Unreadable tsconfig');
  const project = ts.parseJsonConfigFileContent(parsed.config, {
    ...host, useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
  }, path.dirname(config), {}, config);
  const program = ts.createProgram([...new Set([...project.fileNames, file])], { ...project.options, noEmit: true }, host);
  const source = program.getSourceFile(file);
  if (!source) throw new Error('Missing source');
  return program.getSemanticDiagnostics(source).filter(d => d.file === source && d.start != null)
    .slice(0, 200).map(d => ({
      code: d.code, start: d.start, length: d.length ?? 1,
      message: ts.flattenDiagnosticMessageText(d.messageText, '\n').slice(0, 2000),
    }));
}

parentPort?.on('message', request => {
  try { parentPort.postMessage(checkFile(request)); }
  catch { parentPort.postMessage(null); }
});
