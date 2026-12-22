
import 'package:droidbridge_debug/droidbridge_debug.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final List<MethodCall> calls = <MethodCall>[];
  Object? Function(MethodCall call)? responder;

  void installMock() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(DroidBridgeDebug.channel,
            (MethodCall call) async {
      calls.add(call);
      final Object? Function(MethodCall)? reply = responder;
      if (reply != null) {
        return reply(call);
      }
      return true;
    });
  }

  setUp(() {
    calls.clear();
    responder = null;
    DroidBridgeDebug.debugSetSupportedForTest(true);
    installMock();
  });

  tearDown(() {
    DroidBridgeDebug.debugResetErrorHandlers();
    FlutterError.onError = FlutterError.presentError;
    PlatformDispatcher.instance.onError = null;
    DroidBridgeDebug.debugSetSupportedForTest(null);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(DroidBridgeDebug.channel, null);
  });

  test('log sends level tag and message', () async {
    final bool ok =
        await DroidBridgeDebug.log(DroidBridgeLogLevel.warn, 'Net', 'slow');
    expect(ok, isTrue);
    expect(calls, hasLength(1));
    expect(calls.single.method, 'log');
    expect(calls.single.arguments, <String, Object?>{
      'level': 'WARN',
      'tag': 'Net',
      'message': 'slow',
    });
  });

  test('captureError sends message stack text and source', () async {
    final StackTrace stack = StackTrace.fromString('frame one\nframe two');
    final bool ok = await DroidBridgeDebug.captureError(
      StateError('boom'),
      stack,
      source: 'test',
    );
    expect(ok, isTrue);
    expect(calls.single.method, 'captureError');
    final Map<dynamic, dynamic> args =
        calls.single.arguments as Map<dynamic, dynamic>;
    expect(args['message'], contains('boom'));
    expect(args['stackTrace'], 'frame one\nframe two');
    expect(args['source'], 'test');
  });

  test('setBuildLabel sendNow and performance toggle payloads', () async {
    await DroidBridgeDebug.setBuildLabel('ticket 42');
    await DroidBridgeDebug.sendNow();
    await DroidBridgeDebug.setPerformanceEnabled(false);
    expect(
      calls.map((MethodCall c) => c.method),
      <String>['setBuildLabel', 'sendNow', 'setPerformanceEnabled'],
    );
    expect((calls[0].arguments as Map<dynamic, dynamic>)['label'],
        'ticket 42');
    expect(
        (calls[2].arguments as Map<dynamic, dynamic>)['enabled'], isFalse);
  });

  test('recordNetwork sends every field and nulls for missing ones',
      () async {
    await DroidBridgeDebug.recordNetwork(
      method: 'GET',
      url: 'https://example.com/items',
      statusCode: 200,
      durationMs: 120,
      responseBytes: 512,
    );
    expect(calls.single.method, 'recordNetwork');
    expect(calls.single.arguments, <String, Object?>{
      'method': 'GET',
      'url': 'https://example.com/items',
      'statusCode': 200,
      'durationMs': 120,
      'requestBytes': null,
      'responseBytes': 512,
      'failureType': null,
    });
  });

  test('relayState parses the native map', () async {
    responder = (MethodCall call) => <String, Object?>{
          'available': true,
          'state': 'waiting_for_approval',
          'deliveredCount': 3,
          'waitingCount': 5,
        };
    final DroidBridgeRelayState state = await DroidBridgeDebug.relayState();
    expect(state.available, isTrue);
    expect(state.state, 'waiting_for_approval');
    expect(state.deliveredCount, 3);
    expect(state.waitingCount, 5);
  });

  test('triggerNativeCrash and isAvailable pass through the reply',
      () async {
    responder = (MethodCall call) => call.method == 'isAvailable';
    expect(await DroidBridgeDebug.isAvailable(), isTrue);
    expect(await DroidBridgeDebug.triggerNativeCrash(), isFalse);
    expect(
      calls.map((MethodCall c) => c.method),
      <String>['isAvailable', 'triggerNativeCrash'],
    );
  });

  test('platform errors become false and unavailable, never a throw',
      () async {
    responder = (MethodCall call) =>
        throw PlatformException(code: 'droidbridge_error');
    expect(
      await DroidBridgeDebug.log(DroidBridgeLogLevel.info, 'T', 'm'),
      isFalse,
    );
    expect(await DroidBridgeDebug.relayState(),
        DroidBridgeRelayState.unavailable);
  });

  test('unsupported platform is a silent no op', () async {
    DroidBridgeDebug.debugSetSupportedForTest(false);
    expect(
      await DroidBridgeDebug.log(DroidBridgeLogLevel.info, 'T', 'm'),
      isFalse,
    );
    expect(await DroidBridgeDebug.isAvailable(), isFalse);
    expect(await DroidBridgeDebug.relayState(),
        DroidBridgeRelayState.unavailable);
    expect(calls, isEmpty);
  });

  test('error handlers capture and chain to the previous handlers',
      () async {
    int flutterPreviousCalls = 0;
    int platformPreviousCalls = 0;
    FlutterError.onError = (FlutterErrorDetails details) {
      flutterPreviousCalls++;
    };
    PlatformDispatcher.instance.onError =
        (Object error, StackTrace stack) {
      platformPreviousCalls++;
      return true;
    };

    expect(DroidBridgeDebug.installErrorHandlers(), isTrue);
    // Second install must not wrap the handlers again.
    expect(DroidBridgeDebug.installErrorHandlers(), isTrue);

    FlutterError.onError!(
      FlutterErrorDetails(
        exception: StateError('framework boom'),
        stack: StackTrace.fromString('frame'),
      ),
    );
    final bool handled = PlatformDispatcher.instance.onError!(
      StateError('async boom'),
      StackTrace.fromString('frame'),
    );
    await Future<void>.delayed(Duration.zero);

    expect(flutterPreviousCalls, 1);
    expect(platformPreviousCalls, 1);
    expect(handled, isTrue);
    expect(calls, hasLength(2));
    expect(
      calls.map((MethodCall c) => c.method),
      everyElement('captureError'),
    );
    final List<Object?> sources = calls
        .map((MethodCall c) =>
            (c.arguments as Map<dynamic, dynamic>)['source'])
        .toList();
    expect(
      sources,
      containsAll(<String>[
        'FlutterError.onError',
        'PlatformDispatcher.onError',
      ]),
    );
  });

  test('platform handler returns false when there was no previous one',
      () async {
    PlatformDispatcher.instance.onError = null;
    DroidBridgeDebug.installErrorHandlers();
    final bool handled = PlatformDispatcher.instance.onError!(
      StateError('async boom'),
      StackTrace.fromString('frame'),
    );
    await Future<void>.delayed(Duration.zero);
    expect(handled, isFalse);
    expect(calls, hasLength(1));
  });
}
