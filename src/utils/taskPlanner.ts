/**
 * Task Planning - breaks down complex tasks into subtasks
 */

import { config, Message, resolveBaseUrl } from '../config/index';
import { snapshotRequestTarget, requestHeaders, type RequestTarget } from '../api/requestTarget';
import { keyMissing, withRequestBody } from '../config/providerRequest';
import { outputLimitFor, protocolIdOf, resolveFor } from '../config/providerRegistry';
import { anthropicText } from '../api/anthropicContent';
import { trackRun } from '../config/runTracker';

export interface SubTask {
  id: number;
  description: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  dependencies?: number[]; // IDs of tasks that must complete first
}

export interface TaskPlan {
  originalPrompt: string;
  tasks: SubTask[];
  estimatedIterations: number;
}

/** Per-run provider selection. Used by custom bots without mutating config. */
export interface TaskPlannerRuntime {
  providerId?: string;
  model?: string;
  protocol?: 'openai' | 'anthropic';
  /** The run's request target, resolved once when the run began (api/requestTarget.ts). */
  target?: RequestTarget;
}

/** What a JSON plan asks for before the model's floor (and, from step 3.3a A4, the caps) are applied. */
const PLAN_OUTPUT_TOKENS = 2048;

/**
 * Ask AI to break down a complex task into subtasks. A TRACKED run (config/runTracker.ts, step 3.5b1 O5): the source of the providers is not replaced while it is going;
 * inside runAgent this nests (each call counts once).
 */
export function planTasks(
  userPrompt: string,
  projectContext: { name: string; type: string; structure: string },
  runtime: TaskPlannerRuntime = {},
): Promise<TaskPlan> {
  return trackRun(() => planTasksRequest(userPrompt, projectContext, runtime));
}

async function planTasksRequest(
  userPrompt: string,
  projectContext: { name: string; type: string; structure: string },
  runtime: TaskPlannerRuntime,
): Promise<TaskPlan> {
  const systemPrompt = `You are a task planning expert. Break down user requests into clear, sequential subtasks.

RULES:
1. Create 3-10 subtasks maximum (keep it focused)
2. Each subtask should be specific and achievable in 2-5 tool calls
3. Order tasks logically - one file/component per task
4. Use simple, clear descriptions
5. For websites: separate HTML, CSS, JS into different tasks
6. Respond ONLY with a JSON object, no other text

Example for "create a website":
{
  "tasks": [
    {"id": 1, "description": "Create directory structure", "dependencies": []},
    {"id": 2, "description": "Create index.html with page structure", "dependencies": [1]},
    {"id": 3, "description": "Create styles.css with layout and design", "dependencies": [1]},
    {"id": 4, "description": "Create script.js with interactive features", "dependencies": [1]},
    {"id": 5, "description": "Add content and finalize all pages", "dependencies": [2, 3, 4]}
  ]
}

Project Context:
- Name: ${projectContext.name}
- Type: ${projectContext.type}

User Request: ${userPrompt}

Break this down into subtasks. Each task = one file or one logical unit. Respond with JSON only.`;

  try {
    // One snapshot for the request: the run's, or one taken here and now.
    const protocol = runtime.target?.protocol ?? runtime.protocol ?? config.get('protocol') as 'openai' | 'anthropic';
    const provider = runtime.target?.providerId ?? runtime.providerId ?? config.get('provider');
    const model = runtime.model ?? config.get('model');
    let target = runtime.target;
    if (!target) {
      const resolved = resolveBaseUrl(provider, protocol);
      if (!resolved) {
        throw new Error(`No API base URL configured for ${provider}`);
      }
      target = snapshotRequestTarget(provider, protocol, resolved);
    }
    const { apiKey, baseUrl } = target;
    // a key only where the entry asks for one (Ollama and a custom endpoint send none: SCHEMA 21 #12) and no header of the file stands in for it
    if (keyMissing(target, apiKey)) {
      throw new Error('No API key configured');
    }

    const messages: Message[] = [
      { role: 'user', content: systemPrompt }
    ];

    // 2048 is plenty for a JSON plan, but not for a model that thinks by
    // default inside the same limit (Opus 5.5, Sonnet 5.5, Haiku 5.5: the
    // floor of the model). The planner sends no effort, so the model runs at
    // its own default: 'auto'.
    const resolution = resolveFor(provider, model);
    const maxTokens = outputLimitFor(resolution, {
      requested: PLAN_OUTPUT_TOKENS, protocol: protocolIdOf(protocol), tier: 'auto',
    });
    const requestBody = withRequestBody(resolution.provider, protocol === 'anthropic'
      ? {
          model,
          max_tokens: maxTokens,
          messages,
          system: 'You are a task planning assistant. Respond with JSON only.',
        }
      : {
          model,
          messages: [
            { role: 'system', content: 'You are a task planning assistant. Respond with JSON only.' },
            ...messages
          ],
          // As in agentChat: `supports.temperature: false` covers direct OpenAI (the provider's `*` family)
          // and the ids that reach this branch through OpenRouter (anthropic/claude-opus-5.5, openai/gpt-6-*),
          // which 400 on a temperature they do not accept.
          ...(!resolution.model.supports.temperature ? {} : { temperature: 0.3 }),
          max_tokens: maxTokens,
        });

    // The snapshot's headers (E1); a request that would go without the auth header its entry asks for is refused (E7), here as a single-task plan
    const headers = requestHeaders(target);

    const endpoint = protocol === 'anthropic'
      ? `${baseUrl}/v1/messages`
      : `${baseUrl}/chat/completions`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      throw new Error(`API request failed: ${response.statusText}`);
    }

    const data = await response.json();
    // Anthropic by block type: on a model that thinks first, `content[0]` is a
    // thinking block, so a plan that came after one read as "" and fell back to
    // a single task. A decline has no text and falls back the same way.
    const content = protocol === 'anthropic'
      ? anthropicText(data.content)
      : data.choices?.[0]?.message?.content || '';

    // Extract JSON from response (handle markdown code blocks)
    let jsonStr = content.trim();
    if (jsonStr.startsWith('```json')) {
      jsonStr = jsonStr.replace(/```json\n?/g, '').replace(/```\n?/g, '');
    } else if (jsonStr.startsWith('```')) {
      jsonStr = jsonStr.replace(/```\n?/g, '');
    }

    const parsed = JSON.parse(jsonStr);
    
    // Validate and convert to TaskPlan
    const tasks: SubTask[] = parsed.tasks.map((t: any, index: number) => ({
      id: t.id || index + 1,
      description: t.description,
      status: 'pending' as const,
      dependencies: t.dependencies || [],
    }));

    return {
      originalPrompt: userPrompt,
      tasks,
      estimatedIterations: tasks.length * 3, // Rough estimate
    };
  } catch (error) {
    // Fallback: create a single task
    return {
      originalPrompt: userPrompt,
      tasks: [
        {
          id: 1,
          description: userPrompt,
          status: 'pending',
          dependencies: [],
        }
      ],
      estimatedIterations: 10,
    };
  }
}

/**
 * Check if a task's dependencies are completed
 */
export function canStartTask(task: SubTask, allTasks: SubTask[]): boolean {
  if (!task.dependencies || task.dependencies.length === 0) {
    return true;
  }

  return task.dependencies.every(depId => {
    const depTask = allTasks.find(t => t.id === depId);
    return depTask?.status === 'completed';
  });
}

/**
 * Get next task to execute
 */
export function getNextTask(tasks: SubTask[]): SubTask | null {
  return tasks.find(t => 
    t.status === 'pending' && canStartTask(t, tasks)
  ) || null;
}

/**
 * Format task plan for display
 */
export function formatTaskPlan(plan: TaskPlan): string {
  const lines = ['Task Plan:', ''];
  
  plan.tasks.forEach(task => {
    const icon = task.status === 'completed' ? '✓' 
               : task.status === 'in_progress' ? '⏳'
               : task.status === 'failed' ? '✗'
               : '⏸';
    
    const deps = task.dependencies && task.dependencies.length > 0
      ? ` (after: ${task.dependencies.join(', ')})`
      : '';
    
    lines.push(`${icon} ${task.id}. ${task.description}${deps}`);
  });
  
  lines.push('');
  lines.push(`Estimated iterations: ~${plan.estimatedIterations}`);
  
  return lines.join('\n');
}
