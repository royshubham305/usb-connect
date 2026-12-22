import 'dart:async';

import 'package:droidbridge_debug/droidbridge_debug.dart';
import 'package:flutter/material.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  DroidBridgeDebug.installErrorHandlers();
  await DroidBridgeDebug.setBuildLabel('flutter example');
  await DroidBridgeDebug.log(
    DroidBridgeLogLevel.info,
    'Example',
    'Example app started',
  );
  runApp(const ExampleApp());
}

class ExampleApp extends StatelessWidget {
  const ExampleApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'DroidBridge Flutter example',
      home: const ExampleHome(),
    );
  }
}

class ExampleHome extends StatefulWidget {
  const ExampleHome({super.key});

  @override
  State<ExampleHome> createState() => _ExampleHomeState();
}

class _ExampleHomeState extends State<ExampleHome> {
  String _status = 'Nothing sent yet.';
  bool _performanceEnabled = true;

  void _show(String label, Future<Object?> action) {
    unawaited(
      action.then((Object? result) {
        if (!mounted) {
          return;
        }
        setState(() {
          _status = '$label: $result';
        });
      }),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('DroidBridge Flutter example')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          Text(_status),
          const SizedBox(height: 16),
          ElevatedButton(
            onPressed: () => _show(
              'available',
              DroidBridgeDebug.isAvailable(),
            ),
            child: const Text('Check SDK present'),
          ),
          ElevatedButton(
            onPressed: () => _show(
              'log',
              DroidBridgeDebug.log(
                DroidBridgeLogLevel.info,
                'Example',
                'Button pressed',
              ),
            ),
            child: const Text('Send a log line'),
          ),
          ElevatedButton(
            onPressed: () {
              try {
                throw StateError('Example handled error');
              } on StateError catch (error, stack) {
                _show(
                  'captureError',
                  DroidBridgeDebug.captureError(error, stack),
                );
              }
            },
            child: const Text('Capture a handled error'),
          ),
          ElevatedButton(
            onPressed: () => _show(
              'relayState',
              DroidBridgeDebug.relayState(),
            ),
            child: const Text('Read relay state'),
          ),
          ElevatedButton(
            onPressed: () => _show('sendNow', DroidBridgeDebug.sendNow()),
            child: const Text('Send waiting events now'),
          ),
          SwitchListTile(
            title: const Text('Performance capture'),
            value: _performanceEnabled,
            onChanged: (bool value) {
              setState(() {
                _performanceEnabled = value;
              });
              _show(
                'setPerformanceEnabled',
                DroidBridgeDebug.setPerformanceEnabled(value),
              );
            },
          ),
          ElevatedButton(
            onPressed: () => _show(
              'recordNetwork',
              DroidBridgeDebug.recordNetwork(
                method: 'GET',
                url: 'https://example.com/items',
                statusCode: 200,
                durationMs: 120,
                responseBytes: 512,
              ),
            ),
            child: const Text('Record a network call'),
          ),
          const SizedBox(height: 24),
          ElevatedButton(
            onPressed: () => _show(
              'triggerNativeCrash',
              DroidBridgeDebug.triggerNativeCrash(),
            ),
            child: const Text('Trigger a test crash'),
          ),
          const Text(
            'The test crash only fires in a debug build that carries '
            'the SDK. In a release build it answers false and the app '
            'keeps running.',
          ),
        ],
      ),
    );
  }
}
