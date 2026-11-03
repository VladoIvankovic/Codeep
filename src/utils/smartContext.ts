/**
 * Smart Context - automatically gather relevant files for better understanding
 *
 * Two kinds of file end up in the system prompt, and they are judged
 * differently, because only one of them was chosen by the user:
 *
 *   NAMED — the target (the path-like word in the prompt) and the paths named
 *   in the task text. Usually the user wrote them, but the text can also come
 *   from a custom command, a skill step or a delegated sub-agent, and this
 *   module cannot tell which. They are judged by where they resolve: inside
 *   the project, not a secrets file, not key material. A link to another file
 *   in the project is followed, as with `@file`; the agent's own read_file
 *   reaches the same files, so naming adds no reach.
 *
 *   IMPLICIT — everything Codeep adds on its own: the files the target
 *   imports, its test / spec / type / model ... siblings, and the fixed-name
 *   type-definition and config files. The repository decides what these
 *   resolve to (a committed `src/types.ts` or `foo.test.ts` can be a link to a
 *   file the user kept out of git, in the project, under a name the secrets
 *   check does not know). So an implicit file is admitted only if it passes
 *   `isPlainProjectFile`: a regular file, every directory from the project
 *   root down a real directory, no link anywhere on the way — a link counts as
 *   absent. That holds for the neighbours of a named target too, even when the
 *   target itself was reached through a link.
 *
 * Each route admits its files at one place (marked "IMPLICIT" below). A file
 * that turns into a link between that check and the read is not caught.
 */

import { existsSync, statSync, openSync, readSync, closeSync } from 'fs';
import { join, dirname, basename, extname, relative } from 'path';
import { StringDecoder } from 'string_decoder';
import { ProjectContext } from './project';
import { loadIgnoreRules, isIgnored } from './gitignore';
import { isRefusedMention, isSensitiveFile, looksLikeKeyMaterial, resolvesWithin } from './mentions';
import { logger } from './logger';
import { isPlainProjectFile } from './projectPaths';

export interface RelatedFile {
  path: string;
  relativePath: string;
  reason: string;
  priority: number; // Higher = more relevant
  content?: string;
  size: number;
}

export interface SmartContextResult {
  files: RelatedFile[];
  totalSize: number;
  truncated: boolean;
}

// Max context size (characters)
const MAX_CONTEXT_SIZE = 50000;
const MAX_FILES = 15;

/**
 * Read at most `maxBytes` of a file for the context block, or null when it
 * isn't a regular text file or may hold secrets.
 *
 * statSync follows symlinks, so a repo that commits `tsconfig.json ->
 * /dev/zero` (or a FIFO) is refused here: readFileSync on either never
 * returns, and every agent run would freeze while memory climbs. Reading only
 * the budget keeps a multi-MB log out of memory and out of the system prompt.
 * The budget is in characters and a UTF-8 character is at least one byte, so
 * the cut never overshoots it.
 *
 * Nothing here was named by the user as an attachment, and the result goes
 * into the system prompt unseen. So a symlink is judged by what it points at
 * (`.env.example -> .env`), it must stay inside the project (`tsconfig.json
 * -> ~/.zsh_history`), and key material is refused whatever the file is called.
 *
 * That is the rule for a NAMED file (the target, a path named in the task text),
 * which may be a link to somewhere else in the project. An IMPLICIT file never
 * reaches this reader as a link: it was admitted only if
 * `isPlainProjectFile` said so (see the header).
 */
function readContextFile(
  filePath: string,
  maxBytes: number,
  projectRoot: string
): { content: string; size: number; truncated: boolean } | null {
  let fd: number | undefined;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return null;
    if (isSensitiveFile(filePath) || !resolvesWithin(filePath, projectRoot)) return null;
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(stat.size, Math.max(0, maxBytes)));
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n === 0) break;
      read += n;
    }
    const data = buf.subarray(0, read);
    // Same binary sniff as @-mentions: a NUL byte in the first 8 KB.
    if (data.subarray(0, 8192).includes(0)) return null;
    // StringDecoder holds back a multi-byte character split by the cut
    // instead of emitting a replacement character.
    const content = new StringDecoder('utf8').write(data);
    if (looksLikeKeyMaterial(content)) return null;
    return {
      content,
      size: stat.size,
      truncated: stat.size > read,
    };
  } catch (err) {
    logger.debug('smartContext: failed to read context file', { path: filePath, err: String(err) });
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
  }
}

const TRUNCATED_MARKER = '\n... (truncated)';

// File extensions we care about
/**
 * Extract imports/requires from file content
 */
function extractImports(content: string, ext: string): string[] {
  const imports: string[] = [];
  
  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
    // ES imports: import X from 'path' or import 'path'
    const esImports = content.matchAll(/import\s+(?:.*?\s+from\s+)?['"]([^'"]+)['"]/g);
    for (const match of esImports) {
      imports.push(match[1]);
    }
    
    // CommonJS: require('path')
    const cjsImports = content.matchAll(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/g);
    for (const match of cjsImports) {
      imports.push(match[1]);
    }
    
    // Dynamic imports: import('path')
    const dynamicImports = content.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g);
    for (const match of dynamicImports) {
      imports.push(match[1]);
    }
  }
  
  if (ext === '.py') {
    // Python: import X, from X import Y
    const pyImports = content.matchAll(/(?:from\s+(\S+)\s+import|import\s+(\S+))/g);
    for (const match of pyImports) {
      imports.push(match[1] || match[2]);
    }
  }
  
  if (ext === '.go') {
    // Go: import "path" or import (...)
    const goImports = content.matchAll(/import\s+(?:\(\s*)?"([^"]+)"/g);
    for (const match of goImports) {
      imports.push(match[1]);
    }
  }
  
  if (ext === '.php') {
    // PHP: use Namespace\Class, require/include
    const phpUse = content.matchAll(/use\s+([^;]+);/g);
    for (const match of phpUse) {
      imports.push(match[1]);
    }
    const phpRequire = content.matchAll(/(?:require|include)(?:_once)?\s*\(?['"]([^'"]+)['"]/g);
    for (const match of phpRequire) {
      imports.push(match[1]);
    }
  }
  
  if (ext === '.rs') {
    // Rust: use crate::path, mod name
    const rustUse = content.matchAll(/use\s+(?:crate::)?([^;{]+)/g);
    for (const match of rustUse) {
      imports.push(match[1].trim());
    }
  }
  
  return imports;
}

// LRU cache for resolveImportPath — bounded to prevent memory growth in long sessions
const IMPORT_CACHE_MAX = 1000;
const importResolutionCache = new Map<string, string | null>();

function importCacheSet(key: string, value: string | null): void {
  if (importResolutionCache.size >= IMPORT_CACHE_MAX) {
    importResolutionCache.delete(importResolutionCache.keys().next().value!);
  }
  importResolutionCache.set(key, value);
}

/**
 * Resolve import path to actual file path.
 * Results are cached by (fromFile, importPath) to avoid O(n²) disk I/O.
 */
function resolveImportPath(
  importPath: string,
  fromFile: string,
  projectRoot: string
): string | null {
  const cacheKey = `${fromFile}|${importPath}`;
  if (importResolutionCache.has(cacheKey)) {
    return importResolutionCache.get(cacheKey)!;
  }

  const fromDir = dirname(fromFile);
  const ext = extname(fromFile);
  let result: string | null;

  // Skip external packages
  if (!importPath.startsWith('.') && !importPath.startsWith('/')) {
    // Could be a local alias like @/components
    if (importPath.startsWith('@/') || importPath.startsWith('~/')) {
      const aliasPath = importPath.replace(/^[@~]\//, 'src/');
      result = resolveWithExtensions(join(projectRoot, aliasPath), ext);
    } else {
      result = null;
    }
  } else {
    // Resolve relative path
    const resolved = join(fromDir, importPath);
    result = resolveWithExtensions(resolved, ext);
  }

  importCacheSet(cacheKey, result);
  return result;
}

/**
 * Clear the import resolution cache (useful between invocations in tests).
 */
export function clearImportResolutionCache(): void {
  importResolutionCache.clear();
}

/**
 * Try to resolve path with various extensions
 */
function resolveWithExtensions(basePath: string, preferredExt: string): string | null {
  // Try exact path first
  if (existsSync(basePath) && statSync(basePath).isFile()) {
    return basePath;
  }
  
  // Try with extensions
  const extensions = [
    preferredExt,
    '.ts', '.tsx', '.js', '.jsx',
    '.py', '.go', '.rs', '.php',
    '/index.ts', '/index.tsx', '/index.js', '/index.jsx',
  ];
  
  for (const ext of extensions) {
    const withExt = basePath + ext;
    if (existsSync(withExt) && statSync(withExt).isFile()) {
      return withExt;
    }
  }
  
  return null;
}

/**
 * Find related files based on naming conventions
 */
function findRelatedByNaming(
  filePath: string,
  projectRoot: string
): RelatedFile[] {
  const related: RelatedFile[] = [];
  const fileName = basename(filePath);
  const fileDir = dirname(filePath);
  const ext = extname(filePath);
  const baseName = fileName.replace(ext, '');
  
  // Common related file patterns
  const patterns = [
    // Test files
    { suffix: '.test', reason: 'test file' },
    { suffix: '.spec', reason: 'spec file' },
    { suffix: '_test', reason: 'test file' },
    // Type definitions
    { suffix: '.d', reason: 'type definitions' },
    { suffix: '.types', reason: 'type definitions' },
    // Related modules
    { suffix: '.model', reason: 'model' },
    { suffix: '.service', reason: 'service' },
    { suffix: '.controller', reason: 'controller' },
    { suffix: '.repository', reason: 'repository' },
    { suffix: '.utils', reason: 'utilities' },
    { suffix: '.helper', reason: 'helper' },
    { suffix: '.interface', reason: 'interface' },
  ];
  
  // Check if current file matches a pattern, find the base
  for (const pattern of patterns) {
    if (baseName.endsWith(pattern.suffix)) {
      const realBase = baseName.replace(pattern.suffix, '');
      const basePath = join(fileDir, realBase + ext);
      // IMPLICIT: the file under test / the main file of a `.test` or `.types`.
      if (isPlainProjectFile(projectRoot, basePath)) {
        try {
          const stat = statSync(basePath);
          related.push({
            path: basePath,
            relativePath: relative(projectRoot, basePath),
            reason: 'main file',
            priority: 8,
            size: stat.size,
          });
        } catch (err) {
          logger.debug('smartContext: statSync failed for main file', { path: basePath, err: String(err) });
        }
      }
    }
  }

  // Find files with same base name
  for (const pattern of patterns) {
    const relatedPath = join(fileDir, baseName + pattern.suffix + ext);
    // IMPLICIT: `foo.test.ts`, `foo.types.ts`, ... next to the target.
    if (relatedPath !== filePath && isPlainProjectFile(projectRoot, relatedPath)) {
      try {
        const stat = statSync(relatedPath);
        related.push({
          path: relatedPath,
          relativePath: relative(projectRoot, relatedPath),
          reason: pattern.reason,
          priority: 5,
          size: stat.size,
        });
      } catch (err) {
        logger.debug('smartContext: statSync failed for related file', { path: relatedPath, err: String(err) });
      }
    }
  }
  
  return related;
}

/**
 * Find type definition files
 */
function findTypeDefinitions(
  projectRoot: string,
  imports: string[]
): RelatedFile[] {
  const related: RelatedFile[] = [];
  
  // Common type definition locations
  const typePaths = [
    'src/types/index.ts',
    'src/types.ts',
    'types/index.ts',
    'types.ts',
    'src/@types/index.d.ts',
    'src/interfaces/index.ts',
  ];
  
  for (const typePath of typePaths) {
    const fullPath = join(projectRoot, typePath);
    // IMPLICIT: fixed names that come with the repository and go into the
    // system prompt unseen. A symlink does not count, inside the project or
    // out of it (a committed `src/types.ts -> config/local.settings.json` is a
    // file the user kept out of git); neither does a directory or a FIFO.
    if (isPlainProjectFile(projectRoot, fullPath)) {
      try {
        const stat = statSync(fullPath);
        related.push({
          path: fullPath,
          relativePath: typePath,
          reason: 'type definitions',
          priority: 7,
          size: stat.size,
        });
      } catch (err) {
        logger.debug('smartContext: statSync failed for type definition', { path: fullPath, err: String(err) });
      }
    }
  }
  
  return related;
}

/**
 * Find config files
 */
function findConfigFiles(projectRoot: string): RelatedFile[] {
  const related: RelatedFile[] = [];
  
  const configFiles = [
    { path: 'tsconfig.json', reason: 'TypeScript config' },
    { path: 'package.json', reason: 'package info' },
    { path: '.env.example', reason: 'environment variables' },
    { path: 'composer.json', reason: 'PHP dependencies' },
    { path: 'Cargo.toml', reason: 'Rust config' },
    { path: 'go.mod', reason: 'Go modules' },
    { path: 'requirements.txt', reason: 'Python dependencies' },
    { path: 'pyproject.toml', reason: 'Python config' },
  ];
  
  for (const config of configFiles) {
    const fullPath = join(projectRoot, config.path);
    // IMPLICIT, as the type definitions above: a link is not "there", whatever
    // it points at (`tsconfig.json -> config/local.settings.json` would be
    // inlined by the resolve-within-the-project check alone).
    if (isPlainProjectFile(projectRoot, fullPath)) {
      try {
        const stat = statSync(fullPath);
        related.push({
          path: fullPath,
          relativePath: config.path,
          reason: config.reason,
          priority: 3,
          size: stat.size,
        });
      } catch (err) {
        logger.debug('smartContext: statSync failed for config file', { path: fullPath, err: String(err) });
      }
    }
  }
  
  return related;
}

/**
 * Gather smart context for a target file or task
 */
export function gatherSmartContext(
  targetFile: string | null,
  projectContext: ProjectContext,
  taskDescription?: string
): SmartContextResult {
  const projectRoot = projectContext.root || process.cwd();
  const ignoreRules = loadIgnoreRules(projectRoot);
  const allRelated: Map<string, RelatedFile> = new Map();
  let targetTruncated = false;
  
  // If we have a target file, analyze it
  if (targetFile) {
    const targetPath = join(projectRoot, targetFile);
    
    // NAMED: the target is a path named in the prompt, so a link to another file in
    // the project is followed (readContextFile judges where it resolves). Its
    // imports and siblings below are IMPLICIT and judged strictly all the same.
    //
    // A secrets file is never pulled in implicitly, not even read for its
    // imports. The target is any path-like word in the prompt, including one
    // left behind after the @-mention guard refused it, so `.env.local` would
    // otherwise reach the provider without the user ever seeing it.
    const target = existsSync(targetPath) && !isRefusedMention(targetPath)
      ? readContextFile(targetPath, MAX_CONTEXT_SIZE, projectRoot)
      : null;
    if (target) {
      try {
        const content = target.truncated ? target.content + TRUNCATED_MARKER : target.content;
        const ext = extname(targetPath);
        targetTruncated = target.truncated;
        
        // Add the target file itself
        allRelated.set(targetPath, {
          path: targetPath,
          relativePath: targetFile,
          reason: 'target file',
          priority: 10,
          content,
          size: target.size,
        });
        
        // Extract and resolve imports
        const imports = extractImports(content, ext);
        for (const imp of imports) {
          const resolved = resolveImportPath(imp, targetPath, projectRoot);
          // IMPLICIT: the code being edited names the import, the user does
          // not. Judged here, after resolveImportPath, and not inside
          // resolveWithExtensions: its answers are cached for the whole
          // session, and a file that became a link since (a branch switch)
          // must not be handed back as a plain one.
          if (resolved && !allRelated.has(resolved) && !isSensitiveFile(resolved) && isPlainProjectFile(projectRoot, resolved)) {
            try {
              const impStat = statSync(resolved);
              allRelated.set(resolved, {
                path: resolved,
                relativePath: relative(projectRoot, resolved),
                reason: 'imported module',
                priority: 8,
                size: impStat.size,
              });
            } catch (err) {
              logger.debug('smartContext: statSync failed for import', { path: resolved, err: String(err) });
            }
          }
        }

        // Find related by naming
        const namedRelated = findRelatedByNaming(targetPath, projectRoot);
        for (const rel of namedRelated) {
          if (!allRelated.has(rel.path)) {
            allRelated.set(rel.path, rel);
          }
        }
      } catch (err) {
        logger.debug('smartContext: failed to process target file', { path: targetPath, err: String(err) });
      }
    }
  }
  
  // Find type definitions
  const typeDefs = findTypeDefinitions(projectRoot, []);
  for (const td of typeDefs) {
    if (!allRelated.has(td.path)) {
      allRelated.set(td.path, td);
    }
  }
  
  // Add config files (lower priority)
  const configs = findConfigFiles(projectRoot);
  for (const cfg of configs) {
    if (!allRelated.has(cfg.path)) {
      allRelated.set(cfg.path, cfg);
    }
  }
  
  // If task mentions specific files, try to find them. NAMED: paths named in
  // the task text, judged by where they resolve like the target.
  if (taskDescription) {
    const mentionedFiles = extractMentionedFiles(taskDescription, projectRoot);
    for (const mf of mentionedFiles) {
      if (!allRelated.has(mf.path)) {
        allRelated.set(mf.path, mf);
      }
    }
  }
  
  // Filter out ignored files (except the target file itself)
  for (const [key, file] of allRelated) {
    if (file.reason !== 'target file' && isIgnored(file.path, ignoreRules)) {
      allRelated.delete(key);
    }
  }

  // Sort by priority and limit
  let files = Array.from(allRelated.values())
    .sort((a, b) => b.priority - a.priority)
    .slice(0, MAX_FILES);
  
  // Load content for files that don't have it
  let totalSize = 0;
  let truncated = targetTruncated;
  const unreadable = new Set<RelatedFile>();
  
  for (const file of files) {
    if (!file.content && totalSize < MAX_CONTEXT_SIZE) {
      const read = readContextFile(file.path, MAX_CONTEXT_SIZE - totalSize, projectRoot);
      if (!read) {
        unreadable.add(file);
      } else if (!read.truncated) {
        file.content = read.content;
        totalSize += read.content.length;
      } else {
        // Truncate this file
        file.content = read.content + TRUNCATED_MARKER;
        totalSize = MAX_CONTEXT_SIZE;
        truncated = true;
      }
    } else if (file.content) {
      totalSize += file.content.length;
    }
  }
  
  // Devices, FIFOs and binaries were never readable context
  if (unreadable.size > 0) {
    files = files.filter(f => !unreadable.has(f));
  }

  // Remove files without content if we're at limit
  if (truncated) {
    files = files.filter(f => f.content);
  }
  
  return {
    files,
    totalSize,
    truncated,
  };
}

/**
 * Extract file paths mentioned in task description
 */
function extractMentionedFiles(
  task: string,
  projectRoot: string
): RelatedFile[] {
  const related: RelatedFile[] = [];
  
  // Match file paths like src/utils/helper.ts or ./config.json
  const pathPattern = /(?:^|[\s'"`])([.\w/-]+\.\w{1,10})(?:[\s'"`]|$)/g;
  const matches = task.matchAll(pathPattern);
  
  for (const match of matches) {
    const filePath = match[1];
    const fullPath = join(projectRoot, filePath);
    
    if (existsSync(fullPath) && !isRefusedMention(fullPath)) {
      try {
        const stat = statSync(fullPath);
        if (stat.isFile()) {
          related.push({
            path: fullPath,
            relativePath: filePath,
            reason: 'mentioned in task',
            priority: 9,
            size: stat.size,
          });
        }
      } catch (err) {
        logger.debug('smartContext: statSync failed for mentioned file', { path: fullPath, err: String(err) });
      }
    }
  }
  
  return related;
}

/**
 * Format smart context for system prompt
 */
export function formatSmartContext(context: SmartContextResult): string {
  if (context.files.length === 0) {
    return '';
  }
  
  const lines: string[] = ['## Related Files (Smart Context)', ''];
  
  for (const file of context.files) {
    if (file.content) {
      lines.push(`### ${file.relativePath}`);
      lines.push(`> Reason: ${file.reason}`);
      lines.push('```');
      lines.push(file.content);
      lines.push('```');
      lines.push('');
    }
  }
  
  if (context.truncated) {
    lines.push('> Note: Some files were truncated due to size limits.');
  }
  
  return lines.join('\n');
}

/**
 * Extract target file from task description
 */
export function extractTargetFile(task: string): string | null {
  // Common patterns for target files
  const patterns = [
    /(?:edit|modify|update|change|fix)\s+(?:the\s+)?(?:file\s+)?['"`]?([.\w/-]+\.\w{1,10})['"`]?/i,
    /(?:in|to)\s+(?:the\s+)?(?:file\s+)?['"`]?([.\w/-]+\.\w{1,10})['"`]?/i,
    /['"`]([.\w/-]+\.\w{1,10})['"`]/,
    /(?:^|\s)([.\w/-]+\.\w{1,10})(?:\s|$)/,
  ];
  
  for (const pattern of patterns) {
    const match = task.match(pattern);
    if (match) {
      return match[1];
    }
  }
  
  return null;
}
