import { existsSync } from 'fs';
import { appendProjectFile } from './projectPaths';
import { appendPrivateFile, ensurePrivateDir } from './privateFiles';
import { join } from 'path';
import { homedir } from 'os';

const CODEEP_HOME = join(homedir(), '.codeep');
const GLOBAL_LOG_DIR = join(CODEEP_HOME, 'logs');

// Ensure the global log directory exists — and, being ~/.codeep, is owner-only
// (this runs when the config module loads, so it is also where ~/.codeep is
// made and an older, wider one is tightened). A log holds prompts' worth of
// detail; other accounts on the machine have no business reading it.
try {
  ensurePrivateDir(GLOBAL_LOG_DIR, CODEEP_HOME);
} catch {
  /* an unwritable home: writeLog fails silently below, as it always has */
}

// Current project path for local logging
let currentProjectPath: string | null = null;

/**
 * Set current project path for local logging
 */
export function setLogProjectPath(projectPath: string | null): void {
  currentProjectPath = projectPath;
}

/**
 * Get local log directory for project
 */
function getLocalLogDir(projectPath: string): string {
  return join(projectPath, '.codeep', 'logs');
}

/**
 * Check if path is a project directory
 */
function isProjectDirectory(path: string): boolean {
  return existsSync(join(path, 'package.json'));
}

type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  data?: any;
}

/**
 * Get log file paths for today (global and optionally local)
 */
function getLogFilePaths(): { global: string; local?: string; project?: string } {
  const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const filename = `codeep-${date}.log`;
  
  const paths: { global: string; local?: string; project?: string } = {
    global: join(GLOBAL_LOG_DIR, filename),
  };
  
  // Add local path if in a project
  if (currentProjectPath && isProjectDirectory(currentProjectPath)) {
    const localLogDir = getLocalLogDir(currentProjectPath);
    paths.local = join(localLogDir, filename);
    paths.project = currentProjectPath;
  }
  
  return paths;
}

/**
 * Format log entry as string
 */
export function formatLogEntry(entry: LogEntry): string {
  const dataStr = entry.data ? ` ${JSON.stringify(entry.data)}` : '';
  return `[${entry.timestamp}] [${entry.level.toUpperCase()}] ${entry.message}${dataStr}\n`;
}

/**
 * Write log entry to file(s)
 */
function writeLog(level: LogLevel, message: string, data?: any, localOnly: boolean = false): void {
  try {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      data,
    };
    
    const logLine = formatLogEntry(entry);
    const paths = getLogFilePaths();
    
    // Always write to global log unless localOnly
    if (!localOnly) {
      appendPrivateFile(paths.global, logLine);
    }
    
    // Write to local log if available
    // .codeep/ can come with a cloned repo: never append through a symlink.
    if (paths.local && paths.project) {
      appendProjectFile(paths.project, paths.local, logLine, 'private');
    }
  } catch {
    // Silent fail - don't crash app if logging fails
    // Cannot use logger here as it would cause infinite recursion
  }
}

/**
 * Logger API
 */
export const logger = {
  info: (message: string, data?: any) => writeLog('info', message, data),
  warn: (message: string, data?: any) => writeLog('warn', message, data),
  error: (message: string, data?: any) => writeLog('error', message, data),
  debug: (message: string, data?: any) => writeLog('debug', message, data),
};

/**
 * Log API request (both global and local)
 */
export function logApiRequest(provider: string, model: string, messageCount: number): void {
  writeLog('info', 'API Request', { provider, model, messageCount });
}

/**
 * Log API response (both global and local)
 */
export function logApiResponse(provider: string, success: boolean, responseLength?: number, error?: string): void {
  if (success) {
    writeLog('info', 'API Response', { provider, success, responseLength });
  } else {
    writeLog('error', 'API Error', { provider, error });
  }
}

/**
 * Log session operation (local only - project-specific)
 */
export function logSession(operation: 'save' | 'load' | 'delete' | 'rename', sessionName: string, success: boolean): void {
  writeLog('info', `Session ${operation}`, { sessionName, success }, true);
}

/**
 * Log application startup
 */
export function logStartup(version: string): void {
  logger.info('Application started', { version });
}

/**
 * Log application error
 */
export function logAppError(error: Error, context?: string): void {
  logger.error('Application error', {
    context,
    message: error.message,
    stack: error.stack,
  });
}
