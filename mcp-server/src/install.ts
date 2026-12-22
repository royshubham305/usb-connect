export interface ApkInstallStatus {
  status?: string;
  message?: string | null;
}

const WAITING = new Set(['started', 'pending_user_action']);

/**
 * Wait until Android reports the result of an install. The person confirms
 * it on the phone, so launching earlier would open the old build.
 */
export async function waitForInstall(
  readStatus: () => Promise<ApkInstallStatus>,
  { timeoutMs = 45_000, pollMs = 1_500 } = {}
): Promise<ApkInstallStatus> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = await readStatus();
    if (current.status === 'success') return current;
    if (!WAITING.has(current.status ?? '')) {
      throw new Error('Android reported ' + (current.status || 'no install status') +
        (current.message ? ': ' + current.message : ''));
    }
    if (Date.now() + pollMs > deadline) {
      throw new Error('still waiting for confirmation on the phone, so the app was not launched. ' +
        'Confirm the install there, then call launch_app');
    }
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}
