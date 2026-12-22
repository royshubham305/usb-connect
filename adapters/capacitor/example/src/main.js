import { DroidBridge } from '@droidbridge/capacitor';

// Copy this file into the web source of a Capacitor app that has the
// adapter installed, then run cap sync. On web every call below falls
// back to the console. In an Android debug build the events reach the
// DroidBridge companion after you approve the app there. In a release
// build the calls resolve quietly and relayState reports unavailable.

DroidBridge.installErrorHandlers();
DroidBridge.setBuildLabel('capacitor example');
DroidBridge.log('INFO', 'Example', 'Capacitor example started');

const status = document.querySelector('#status');

async function refreshStatus() {
  const state = await DroidBridge.relayState();
  status.textContent =
    'Relay ' + state.state +
    ', delivered ' + state.deliveredCount +
    ', waiting ' + state.waitingCount +
    ', SDK available ' + state.available;
}

document.querySelector('#log').addEventListener('click', async () => {
  await DroidBridge.log('INFO', 'Example', 'Log button tapped');
  await DroidBridge.sendNow();
  refreshStatus();
});

document.querySelector('#error').addEventListener('click', async () => {
  try {
    throw new Error('Handled example error');
  } catch (error) {
    await DroidBridge.captureError(error, { source: 'example button' });
  }
  refreshStatus();
});

document.querySelector('#network').addEventListener('click', async () => {
  const started = performance.now();
  try {
    const response = await fetch('https://example.com/');
    await DroidBridge.recordNetwork({
      method: 'GET',
      url: 'https://example.com/',
      statusCode: response.status,
      durationMs: Math.round(performance.now() - started),
    });
  } catch (error) {
    await DroidBridge.recordNetwork({
      method: 'GET',
      url: 'https://example.com/',
      durationMs: Math.round(performance.now() - started),
      failureType: error && error.name ? error.name : 'fetch failed',
    });
  }
  refreshStatus();
});

document.querySelector('#perf').addEventListener('click', async () => {
  await DroidBridge.setPerformanceEnabled(false);
  await DroidBridge.log('INFO', 'Example', 'Performance capture off');
  refreshStatus();
});

// Debug builds only. This crashes the app on purpose so the crash
// capture path can be proven. Reopen the app after tapping it and the
// crash should reach the companion. Never ship this button to users.
document.querySelector('#crash').addEventListener('click', async () => {
  try {
    await DroidBridge.triggerNativeCrash('Example test crash');
  } catch (error) {
    status.textContent = String(error && error.message ? error.message : error);
  }
});

refreshStatus();
