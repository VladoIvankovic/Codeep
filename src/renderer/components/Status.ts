/**
 * Status screen component
 */

import { Screen } from '../Screen';
import { fg, style } from '../ansi';
import { PRIMARY_COLOR } from './uiConstants';
import { palette } from '../palette';

export interface StatusInfo {
  version: string;
  provider: string;
  model: string;
  agentMode: string;
  /** Thinking-effort tier to show beside the model (e.g. "max") — only set
   *  when non-auto AND the active model supports a graded knob; undefined hides it. */
  reasoningEffort?: string;
  projectPath: string;
  branch?: string;
  hasWriteAccess: boolean;
  hasProjectContext?: boolean;
  sessionId: string;
  messageCount: number;
  tokenStats?: {
    totalTokens: number;
    promptTokens: number;
    completionTokens: number;
    requestCount: number;
    estimatedCost?: number;
    /** `estimatedCost` minus flat-fee entries — the only spend we may show in
     *  dollars (see providers.flatFee). */
    billableCost?: number;
    /** At least one entry came from a flat-fee provider, so the footer says
     *  "in plan" instead of pricing those tokens. */
    hasFlatFeeUsage?: boolean;
  };
}

/**
 * Render status screen
 */
export function renderStatusScreen(screen: Screen, status: StatusInfo): void {
  const { width, height } = screen.getSize();
  
  screen.clear();
  
  // Title
  const title = '═══ Codeep Status ═══';
  const titleX = Math.floor((width - title.length) / 2);
  screen.write(titleX, 0, title, PRIMARY_COLOR + style.bold);
  
  // Status items
  const items = [
    { label: 'Version', value: `v${status.version}` },
    { label: 'Provider', value: status.provider },
    { label: 'Model', value: status.model },
    { label: 'Agent Mode', value: status.agentMode.toUpperCase(), color: status.agentMode === 'on' ? palette.success : status.agentMode === 'manual' ? fg.yellow : fg.gray },
    { label: 'Project', value: truncatePath(status.projectPath, 40) },
    { label: 'Write Access', value: status.hasWriteAccess ? 'Yes' : 'No', color: status.hasWriteAccess ? palette.success : fg.red },
    { label: 'Session', value: status.sessionId || 'New' },
    { label: 'Messages', value: status.messageCount.toString() },
  ];
  
  // Calculate layout
  const labelWidth = Math.max(...items.map(i => i.label.length)) + 2;
  const contentStartY = 3;
  
  // Render items
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const y = contentStartY + i;
    
    // Label
    screen.write(4, y, item.label + ':', fg.gray);
    
    // Value
    const valueColor = item.color || fg.white;
    screen.write(4 + labelWidth, y, item.value, valueColor);
  }
  
  // Token usage
  if (status.tokenStats && status.tokenStats.requestCount > 0) {
    const tokenY = contentStartY + items.length + 2;
    screen.write(4, tokenY, 'Token Usage', fg.yellow + style.bold);
    
    const fmt = (n: number) => n < 1000 ? n.toString() : (n / 1000).toFixed(1) + 'K';
    const tokenItems = [
      { label: 'Requests', value: status.tokenStats.requestCount.toString() },
      { label: 'Prompt', value: fmt(status.tokenStats.promptTokens) },
      { label: 'Completion', value: fmt(status.tokenStats.completionTokens) },
      { label: 'Total', value: fmt(status.tokenStats.totalTokens) },
    ];
    
    for (let i = 0; i < tokenItems.length; i++) {
      const item = tokenItems[i];
      const y = tokenY + 1 + i;
      screen.write(4, y, item.label + ':', fg.gray);
      screen.write(4 + labelWidth, y, item.value, fg.white);
    }
  }

  // System info
  const tokenSectionHeight = (status.tokenStats && status.tokenStats.requestCount > 0) ? 7 : 0;
  const sysInfoY = contentStartY + items.length + 2 + tokenSectionHeight;
  screen.write(4, sysInfoY, 'System', fg.yellow + style.bold);
  
  const sysItems = [
    { label: 'Platform', value: process.platform },
    { label: 'Node', value: process.version },
    { label: 'Terminal', value: `${width}x${height}` },
  ];
  
  for (let i = 0; i < sysItems.length; i++) {
    const item = sysItems[i];
    const y = sysInfoY + 1 + i;
    screen.write(4, y, item.label + ':', fg.gray);
    screen.write(4 + labelWidth, y, item.value, fg.white);
  }
  
  // Footer
  const footerY = height - 1;
  screen.write(2, footerY, 'Press Esc to close', fg.gray);
  
  screen.showCursor(false);
  screen.fullRender();
}

/**
 * Truncate path for display
 */
export function truncatePath(path: string, maxLen: number): string {
  if (path.length <= maxLen) return path;
  
  // Try to keep the end of the path
  const parts = path.split('/');
  let result = parts[parts.length - 1];
  
  for (let i = parts.length - 2; i >= 0; i--) {
    const newResult = parts[i] + '/' + result;
    if (newResult.length + 3 > maxLen) {
      return '.../' + result;
    }
    result = newResult;
  }
  
  return result;
}
