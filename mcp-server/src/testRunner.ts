import {
  assertValidPackageName,
  getDebugSnapshot,
  waitForDebugEvent,
  type AgentLoopChannel,
} from './agentLoop.js';

export type DebugTestStep =
  | { kind: 'launch'; packageName: string }
  | { kind: 'waitForEvent'; types: string[]; packageName?: string; timeoutSeconds?: number; messageContains?: string }
  | { kind: 'assertNoEvent'; types: string[]; packageName?: string; timeoutSeconds?: number }
  | { kind: 'snapshot'; packageName?: string }
  | { kind: 'assertCount'; field: string; equals?: number; atLeast?: number; atMost?: number };

export interface DebugTestPlan {
  name: string;
  packageName?: string;
  steps: DebugTestStep[];
}

export interface DebugTestStepResult {
  index: number;
  kind: DebugTestStep['kind'];
  passed: boolean;
  message: string;
  evidence?: unknown;
}

export interface DebugTestReport {
  name: string;
  passed: boolean;
  startedAt: string;
  finishedAt: string;
  marker: number | null;
  newestReceiveSequence: number | null;
  steps: DebugTestStepResult[];
  note: string;
}

export interface DebugTestRunnerDeps {
  channel: AgentLoopChannel;
  launch: (packageName: string) => Promise<{ newestReceiveSequence?: number | null }>;
  now?: () => Date;
}

const COUNT_FIELDS = new Set([
  'storedEventCount', 'droppedEventCount', 'crashCount', 'freezeCount',
  'networkFailureCount', 'approvedAppCount', 'pendingAppCount',
]);

function eventMessage(evidence: any): string {
  return String(evidence?.event?.payload?.message ?? evidence?.event?.message ?? '');
}

export async function runDebugTestPlan(
  plan: DebugTestPlan,
  deps: DebugTestRunnerDeps,
): Promise<DebugTestReport> {
  if (!plan || typeof plan.name !== 'string' || !plan.name.trim()) {
    throw new Error('plan.name is required.');
  }
  if (!Array.isArray(plan.steps) || plan.steps.length === 0 || plan.steps.length > 50) {
    throw new Error('plan.steps must contain 1 to 50 steps.');
  }
  const defaultPackage = plan.packageName ? assertValidPackageName(plan.packageName) : undefined;
  const now = deps.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const status = await deps.channel.getStatus();
  let marker: number | null = status.newestReceiveSequence ?? 0;
  let newest: number | null = marker;
  const results: DebugTestStepResult[] = [];

  for (let index = 0; index < plan.steps.length; index++) {
    const step = plan.steps[index];
    try {
      if (step.kind === 'launch') {
        const pkg = assertValidPackageName(step.packageName);
        const reply = await deps.launch(pkg);
        if (typeof reply.newestReceiveSequence === 'number') marker = reply.newestReceiveSequence;
        newest = marker;
        results.push({ index, kind: step.kind, passed: true,
          message: `Launched ${pkg}; marker ${marker}.`, evidence: reply });
      } else if (step.kind === 'waitForEvent' || step.kind === 'assertNoEvent') {
        const pkg = step.packageName ? assertValidPackageName(step.packageName) : defaultPackage;
        const wait = await waitForDebugEvent(deps.channel, {
          types: step.types,
          packageName: pkg,
          afterSequence: marker ?? 0,
          timeoutSeconds: step.timeoutSeconds ?? (step.kind === 'assertNoEvent' ? 10 : 60),
        });
        newest = wait.newestReceiveSequence ?? newest;
        let passed = step.kind === 'waitForEvent' ? wait.found : !wait.found;
        let message = wait.found
          ? `Found ${wait.event?.event.type} at receive ${wait.event?.receiveSequence}.`
          : `No ${step.types.join('/')} event after marker ${marker} in ${wait.timeoutSeconds}s.`;
        if (passed && step.kind === 'waitForEvent' && step.messageContains) {
          passed = eventMessage(wait.event).includes(step.messageContains);
          message += passed
            ? ` Message contains ${JSON.stringify(step.messageContains)}.`
            : ` Message does not contain ${JSON.stringify(step.messageContains)}.`;
        }
        results.push({ index, kind: step.kind, passed, message, evidence: wait });
        if (wait.event) marker = Math.max(marker ?? 0, wait.event.receiveSequence);
      } else if (step.kind === 'snapshot') {
        const pkg = step.packageName ? assertValidPackageName(step.packageName) : defaultPackage;
        const snapshot = await getDebugSnapshot(deps.channel, { packageName: pkg });
        newest = snapshot.newestReceiveSequence ?? newest;
        results.push({ index, kind: step.kind, passed: true,
          message: 'Snapshot captured.', evidence: snapshot });
      } else if (step.kind === 'assertCount') {
        if (!COUNT_FIELDS.has(step.field)) throw new Error(`Unsupported count field ${step.field}.`);
        const fresh = await deps.channel.getStatus();
        newest = fresh.newestReceiveSequence ?? newest;
        const value = (fresh as any)[step.field] as number | null;
        let passed = typeof value === 'number';
        if (step.equals !== undefined) passed = passed && value === step.equals;
        if (step.atLeast !== undefined) passed = passed && (value ?? -1) >= step.atLeast;
        if (step.atMost !== undefined) passed = passed && (value ?? Infinity) <= step.atMost;
        results.push({ index, kind: step.kind, passed,
          message: `${step.field} is ${value}.`, evidence: { field: step.field, value } });
      } else {
        throw new Error(`Unsupported step kind ${(step as any).kind}.`);
      }
    } catch (error: any) {
      results.push({ index, kind: step.kind, passed: false,
        message: error?.message || String(error) });
    }
    if (!results[results.length - 1].passed) break;
  }

  return {
    name: plan.name,
    passed: results.length === plan.steps.length && results.every(r => r.passed),
    startedAt,
    finishedAt: now().toISOString(),
    marker,
    newestReceiveSequence: newest,
    steps: results,
    note: 'No event in a wait window is evidence for that window only, never proof a bug is fixed for good.',
  };
}
