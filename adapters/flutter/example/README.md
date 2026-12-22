# DroidBridge Flutter example

Dart side of a small host app for the adapter. One button per API
call, plus a test crash button that only fires in a debug build
carrying the SDK.

This folder is a skeleton. It has `pubspec.yaml` and `lib/main.dart`
and no generated Android project, on purpose, generated folders go
stale and hide the two Gradle lines that matter. To run it:

1. Copy this folder somewhere you can build, or work in place.
2. Keep a copy of `lib/main.dart`, then run
   `flutter create --platforms=android .` in the folder to generate
   the Android project. Put the saved `main.dart` back if the tool
   replaced it, and restore the `droidbridge_debug` path dependency in
   `pubspec.yaml` if it was rewritten. The path `../` assumes the
   example still sits inside `adapters/flutter/`. Adjust it if you
   copied the folder out.
3. Add the JitPack repository and the `debugImplementation` SDK line
   exactly as the package README setup section shows.
4. Run a debug build on a phone with the DroidBridge companion
   installed, `flutter run`, then approve this app in the companion
   Debug apps section.
5. Press the buttons. Log, handled error and network records should
   reach the companion and the desktop. The test crash kills the app,
   relaunch it and the crash record follows.
6. Build release, `flutter build apk --release`, and scan the APK
   with the repo release check script. No SDK classes may be inside.
   The check SDK present button in the release build answers false,
   and the test crash button answers false and does not crash.

Not yet run anywhere. The stage build machine had no Flutter tool, so
this example has not been built or proven on a phone.
