/// Debug only Flutter adapter for the DroidBridge debug SDK.
///
/// Android only. On every other platform, and on Android when the host
/// app has not added the debug SDK to its debug build, every call here
/// is a safe no op that returns `false` or an unavailable relay state.
/// Nothing in this package can crash the host app on purpose, except
/// [DroidBridgeDebug.triggerNativeCrash], which only fires when the SDK
/// is present.
///
/// Never pass secrets through this API. No passwords, tokens, headers,
/// request bodies or personal data. Log messages and error text are
/// stored on the phone and copied to the DroidBridge companion after
/// the user approves the app there.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Log levels understood by the debug SDK.
enum DroidBridgeLogLevel {
  verbose('VERBOSE'),
  debug('DEBUG'),
  info('INFO'),
  warn('WARN'),
  error('ERROR');

  const DroidBridgeLogLevel(this.wireName);

  /// Uppercase name sent to the SDK.
  final String wireName;
}

/// Relay state reported by the debug SDK.
@immutable
class DroidBridgeRelayState {
  const DroidBridgeRelayState({
    required this.available,
    required this.state,
    required this.deliveredCount,
    required this.waitingCount,
  });

  /// The SDK is absent, or the platform is not Android.
  static const DroidBridgeRelayState unavailable = DroidBridgeRelayState(
    available: false,
    state: 'unavailable',
    deliveredCount: 0,
    waitingCount: 0,
  );

  factory DroidBridgeRelayState.fromMap(Map<dynamic, dynamic> map) {
    return DroidBridgeRelayState(
      available: map['available'] == true,
      state: map['state']?.toString() ?? 'unavailable',
      deliveredCount: (map['deliveredCount'] as num?)?.toInt() ?? 0,
      waitingCount: (map['waitingCount'] as num?)?.toInt() ?? 0,
    );
  }

  /// True when the debug SDK classes were found in this build.
  final bool available;

  /// One of `companion_missing`, `waiting_for_approval`, `connected`,
  /// `revoked`, `incompatible`, or `unavailable` when the SDK is absent.
  final String state;

  /// Events the companion has accepted so far.
  final int deliveredCount;

  /// Events stored on the phone and still waiting to be sent.
  final int waitingCount;

  @override
  bool operator ==(Object other) =>
      other is DroidBridgeRelayState &&
      other.available == available &&
      other.state == state &&
      other.deliveredCount == deliveredCount &&
      other.waitingCount == waitingCount;

  @override
  int get hashCode =>
      Object.hash(available, state, deliveredCount, waitingCount);

  @override
  String toString() => 'DroidBridgeRelayState(available: $available, '
      'state: $state, deliveredCount: $deliveredCount, '
      'waitingCount: $waitingCount)';
}

/// Static entry point for the adapter. There is nothing to construct.
abstract final class DroidBridgeDebug {
  static const MethodChannel _channel =
      MethodChannel('com.droidbridge.debug/flutter');

  /// Channel used by the adapter, exposed for tests.
  @visibleForTesting
  static MethodChannel get channel => _channel;

  static bool? _supportedOverride;

  /// Forces the platform check in tests, where the host is not Android.
  /// Pass `null` to restore the real check.
  @visibleForTesting
  static void debugSetSupportedForTest(bool? supported) {
    _supportedOverride = supported;
  }

  static bool get _supported =>
      _supportedOverride ??
      (!kIsWeb && defaultTargetPlatform == TargetPlatform.android);

  static FlutterExceptionHandler? _previousFlutterErrorHandler;
  static bool Function(Object error, StackTrace stack)?
      _previousPlatformErrorHandler;
  static bool _errorHandlersInstalled = false;

  /// Whether the debug SDK is present in this build. False on release
  /// builds, on non Android platforms, and when the host app forgot the
  /// `debugImplementation` line.
  static Future<bool> isAvailable() async {
    final Object? reply = await _invoke('isAvailable');
    return reply == true;
  }

  /// Records one log line. [tag] is capped by the SDK, [message] too.
  /// Never put secrets in either.
  static Future<bool> log(
    DroidBridgeLogLevel level,
    String tag,
    String message,
  ) async {
    final Object? reply = await _invoke('log', <String, Object?>{
      'level': level.wireName,
      'tag': tag,
      'message': message,
    });
    return reply == true;
  }

  /// Records a handled Dart error with its stack text. This is a handled
  /// error record, never a native crash record.
  static Future<bool> captureError(
    Object error,
    StackTrace? stackTrace, {
    String? message,
    String source = 'flutter',
  }) async {
    final Object? reply = await _invoke('captureError', <String, Object?>{
      'message': message ?? error.toString(),
      'stackTrace': stackTrace?.toString(),
      'source': source,
    });
    return reply == true;
  }

  /// Installs handlers for framework errors and uncaught async errors.
  ///
  /// Both handlers chain to whatever was installed before, so existing
  /// reporting keeps working. The platform handler returns the previous
  /// handler result, or `false` when there was none, which keeps the
  /// default behaviour. Calling this twice does nothing the second time.
  /// Returns true when the handlers are in place after the call.
  static bool installErrorHandlers() {
    if (_errorHandlersInstalled) {
      return true;
    }
    _previousFlutterErrorHandler = FlutterError.onError;
    _previousPlatformErrorHandler = PlatformDispatcher.instance.onError;
    FlutterError.onError = (FlutterErrorDetails details) {
      unawaited(
        captureError(
          details.exception,
          details.stack,
          message: details.exceptionAsString(),
          source: 'FlutterError.onError',
        ),
      );
      final FlutterExceptionHandler? previous = _previousFlutterErrorHandler;
      if (previous != null) {
        previous(details);
      } else {
        FlutterError.presentError(details);
      }
    };
    PlatformDispatcher.instance.onError =
        (Object error, StackTrace stack) {
      unawaited(
        captureError(error, stack, source: 'PlatformDispatcher.onError'),
      );
      final bool Function(Object, StackTrace)? previous =
          _previousPlatformErrorHandler;
      if (previous != null) {
        return previous(error, stack);
      }
      return false;
    };
    _errorHandlersInstalled = true;
    return true;
  }

  /// Restores the handlers saved by [installErrorHandlers]. For tests.
  @visibleForTesting
  static void debugResetErrorHandlers() {
    if (!_errorHandlersInstalled) {
      return;
    }
    FlutterError.onError = _previousFlutterErrorHandler;
    PlatformDispatcher.instance.onError = _previousPlatformErrorHandler;
    _previousFlutterErrorHandler = null;
    _previousPlatformErrorHandler = null;
    _errorHandlersInstalled = false;
  }

  /// Labels events with a build name the developer picks, for example a
  /// branch or a ticket number. Never a secret.
  static Future<bool> setBuildLabel(String label) async {
    final Object? reply = await _invoke('setBuildLabel', <String, Object?>{
      'label': label,
    });
    return reply == true;
  }

  /// Current relay state. [DroidBridgeRelayState.unavailable] when the
  /// SDK is absent.
  static Future<DroidBridgeRelayState> relayState() async {
    final Object? reply = await _invoke('relayState');
    if (reply is Map) {
      return DroidBridgeRelayState.fromMap(reply);
    }
    return DroidBridgeRelayState.unavailable;
  }

  /// Asks the relay to try sending waiting events now. Never blocks.
  static Future<bool> sendNow() async {
    final Object? reply = await _invoke('sendNow');
    return reply == true;
  }

  /// Turns performance samples, the freeze watchdog and frame summaries
  /// on or off in the SDK.
  static Future<bool> setPerformanceEnabled(bool enabled) async {
    final Object? reply =
        await _invoke('setPerformanceEnabled', <String, Object?>{
      'enabled': enabled,
    });
    return reply == true;
  }

  /// Records one network call the app made itself.
  ///
  /// Only method, host and path are kept by the SDK, with query values
  /// stripped. Never pass headers, bodies or tokens, there is no field
  /// for them. [url] may carry a query string, its values are removed
  /// by the SDK before storage, but keeping secrets out of the call in
  /// the first place is still the right habit.
  static Future<bool> recordNetwork({
    required String method,
    required String url,
    int? statusCode,
    required int durationMs,
    int? requestBytes,
    int? responseBytes,
    String? failureType,
  }) async {
    final Object? reply = await _invoke('recordNetwork', <String, Object?>{
      'method': method,
      'url': url,
      'statusCode': statusCode,
      'durationMs': durationMs,
      'requestBytes': requestBytes,
      'responseBytes': responseBytes,
      'failureType': failureType,
    });
    return reply == true;
  }

  /// Crashes the app on purpose so the crash capture path can be tested.
  ///
  /// Only fires when the debug SDK is present, so a release build can
  /// never be crashed through this call. Returns true when the crash was
  /// scheduled. The process dies shortly after, and the crash record is
  /// relayed on the next launch.
  static Future<bool> triggerNativeCrash() async {
    final Object? reply = await _invoke('triggerNativeCrash');
    return reply == true;
  }

  /// One guarded channel call. Every failure mode, wrong platform,
  /// missing plugin, platform error, becomes `null`, which callers turn
  /// into `false` or the unavailable state.
  static Future<Object?> _invoke(
    String method, [
    Map<String, Object?>? arguments,
  ]) async {
    if (!_supported) {
      return null;
    }
    try {
      return await _channel.invokeMethod<Object?>(method, arguments);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    } catch (_) {
      return null;
    }
  }
}
