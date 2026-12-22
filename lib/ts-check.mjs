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
    if (!full) return { files, directories };
    const dir = fs.opendirSync(full);
    try {
      if (resolve(full) !== full) throw new Error('Directory changed');
      for (let item; (item = dir.readSync());) {
        const info = item.isSymbolicLink() ? stat(path.join(full, item.name)) : item;
        if (info?.isDirectory()) directories.push(item.name);
        if (info?.isFile()) files.push(item.name);
      }
    } finally {
      dir.closeSync();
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
    const before = fs.lstatSync(full, { bigint: true, throwIfNoEntry: false });
    if (!before?.isFile() || before.size > 8_000_000) return undefined;
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const fd = fs.openSync(full, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      // A parent or the file itself may have been swapped after resolution.
      // Verify the opened object, then read only from that same descriptor.
      const opened = fs.fstatSync(fd, { bigint: true });
      if (!opened.isFile() || opened.size > 8_000_000 || opened.dev !== before.dev ||
          opened.ino !== before.ino || resolve(full) !== full) throw new Error('Compiler input changed');
      const bytes = fs.readFileSync(fd);
      if (bytes[0] === 0xfe && bytes[1] === 0xff) return bytes.subarray(2, bytes.length & ~1).swap16().toString('utf16le');
      if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
      return bytes.toString('utf8').replace(/^\uFEFF/, '');
    } finally {
      fs.closeSync(fd);
    }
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
  // TS18003 means no inputs matched. The active file is added explicitly below.
  if (project.errors.some(error => error.category === ts.DiagnosticCategory.Error && error.code !== 18003))
    throw new Error('Invalid project configuration');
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
