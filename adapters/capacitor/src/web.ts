/**
 * Web fallback and shared payload logic for the DroidBridge Capacitor
 * adapter. This file has no Capacitor import on purpose, so the payload
 * rules can be unit tested with plain node:test and reused by the
 * friendly facade in index.js.
 *
 * Build with npm run build. Tests import the built dist output.
 */
import type {
  CaptureErrorOptions,
  CaptureMessageOptions,
  DroidBridgePlugin,
  InstallErrorHandlersOptions,
  LogOptions,
  RecordNetworkOptions,
  RelayState,
} from './definitions.js';

const LEVELS = new Set(['VERBOSE', 'DEBUG', 'INFO', 'WARN', 'ERROR']);
const MAX_MESSAGE = 4000;
const MAX_STACK = 24000;
const MAX_TAG = 64;

function text(value: unknown, max: number): string {
  if (value === null || value === undefined) return '';
  return String(value).slice(0, max);
}

/** Normalise the three log call shapes into one options object. */
export function normalizeLogOptions(args: unknown[]): LogOptions {
  let options: LogOptions;
  if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null) {
    options = args[0] as LogOptions;
  } else if (args.length >= 3) {
    options = {
      level: args[0] as LogOptions['level'],
      tag: args[1] as string,
      message: args[2] as string,
    };
  } else {
    options = { message: args[0] as string };
  }
  const level = text(options.level, 16).toUpperCase();
  return {
    level: (LEVELS.has(level) ? level : 'INFO') as LogOptions['level'],
    tag: text(options.tag, MAX_TAG) || 'Capacitor',
    message: text(options.message, MAX_MESSAGE),
  };
}

/**
 * Turn anything thrown in JavaScript into a flat capture payload.
 * Handles Error objects, strings, plain objects with message or stack
 * fields, and rejection reasons of any other type. A cause chain is
 * appended to the stack text when present.
 */
export function errorToPayload(
  error: unknown,
  options: CaptureErrorOptions = {},
): CaptureMessageOptions {
  const source = text(options.source, MAX_TAG) || 'capacitor';
  const context = text(options.message, 1000);
  let message = '';
  let stackTrace = '';

  if (error instanceof Error) {
    message = error.message || error.name || 'Error';
    stackTrace = error.stack || '';
    let cause: unknown = (error as { cause?: unknown }).cause;
    let depth = 0;
    while (cause !== undefined && cause !== null && depth < 5) {
      const causePayload = errorToPayload(cause, { source });
      stackTrace += '\nCaused by: ' + causePayload.message;
      if (causePayload.stackTrace) {
        stackTrace += '\n' + causePayload.stackTrace;
      }
      cause =
        cause instanceof Error
          ? (cause as { cause?: unknown }).cause
          : undefined;
      depth += 1;
    }
  } else if (typeof error === 'string') {
    message = error;
  } else if (error && typeof error === 'object') {
    message =
      text((error as { message?: unknown }).message, 1000) ||
      safeStringify(error);
    stackTrace = text((error as { stack?: unknown }).stack, MAX_STACK);
  } else if (error !== null && error !== undefined) {
    message = String(error);
  }

  if (!message) message = 'Unknown error';
  if (context) message = context + ': ' + message;
  return {
    message: text(message, 1000),
    stackTrace: text(stackTrace, MAX_STACK),
    source,
  };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) || 'Unknown error';
  } catch (_) {
    return 'Unknown error';
  }
}

/** Payload for a window error event. */
export function windowErrorToPayload(
  event: any,
  source?: string,
): CaptureMessageOptions {
  const label = source || 'window.onerror';
  if (event && event.error !== undefined && event.error !== null) {
    return errorToPayload(event.error, { source: label });
  }
  const parts = [];
  if (event && event.message) parts.push(String(event.message));
  if (event && event.filename) {
    let place = String(event.filename);
    if (event.lineno !== undefined) place += ':' + event.lineno;
    if (event.colno !== undefined) place += ':' + event.colno;
    parts.push('at ' + place);
  }
  return errorToPayload(parts.join(' ') || 'Unknown window error', {
    source: label,
  });
}

/** Payload for an unhandledrejection event. */
export function rejectionToPayload(
  event: any,
  source?: string,
): CaptureMessageOptions {
  const label = source || 'unhandledrejection';
  const reason = event ? event.reason : undefined;
  return errorToPayload(
    reason === undefined ? 'Unhandled promise rejection' : reason,
    { source: label },
  );
}

const installedTargets = new WeakSet();

/**
 * Install window error and unhandledrejection listeners that forward
 * to the given capture function. Installing twice on the same target
 * does nothing the second time. Returns an uninstall function. When
 * no target is available the returned function does nothing.
 */
export function installErrorHandlers(
  capture: (payload: CaptureMessageOptions) => void,
  options: InstallErrorHandlersOptions = {},
): () => void {
  const target =
    options.target ||
    (typeof window !== 'undefined' ? window : undefined);
  if (!target || typeof target.addEventListener !== 'function') {
    return function uninstall() {};
  }
  if (installedTargets.has(target)) {
    return function uninstall() {};
  }
  installedTargets.add(target);

  const onError = (event: any) => {
    try {
      capture(windowErrorToPayload(event, options.source));
    } catch (_) {
      // Error reporting must never break the host app.
    }
  };
  const onRejection = (event: any) => {
    try {
      capture(rejectionToPayload(event, options.source));
    } catch (_) {
      // Error reporting must never break the host app.
    }
  };

  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);

  let removed = false;
  return function uninstall() {
    if (removed) return;
    removed = true;
    installedTargets.delete(target);
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

/**
 * Web fallback plugin. Logs go to the console, everything else is a
 * quiet no operation, relayState reports unavailable, and
 * triggerNativeCrash rejects because there is no native side on web.
 */
export class DroidBridgeWeb implements DroidBridgePlugin {
  async log(options: LogOptions): Promise<void> {
    const entry = normalizeLogOptions([options]);
    const line = '[DroidBridge] ' + entry.tag + ' ' + entry.message;
    if (entry.level === 'ERROR') console.error(line);
    else if (entry.level === 'WARN') console.warn(line);
    else console.log(line);
  }

  async captureMessage(options: CaptureMessageOptions): Promise<void> {
    const payload = errorToPayload(options && options.message, {
      source: options && options.source,
    });
    const stack = (options && options.stackTrace) || payload.stackTrace;
    console.error(
      '[DroidBridge] ' + payload.source + ' ' + payload.message +
        (stack ? '\n' + stack : ''),
    );
  }

  async setBuildLabel(_options: { label: string }): Promise<void> {}

  async relayState(): Promise<RelayState> {
    return {
      state: 'unavailable',
      deliveredCount: 0,
      waitingCount: 0,
      available: false,
    };
  }

  async sendNow(): Promise<void> {}

  async setPerformanceEnabled(_options: {
    enabled: boolean;
  }): Promise<void> {}

  async recordNetwork(_options: RecordNetworkOptions): Promise<void> {}

  async triggerNativeCrash(_options?: {
    message?: string;
  }): Promise<void> {
    throw new Error(
      'DroidBridge triggerNativeCrash is only available in an Android debug build with the debug SDK present.',
    );
  }
}
