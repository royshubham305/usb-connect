# DroidBridge Capacitor example

These are plain web files, not a full Capacitor project. They show
every adapter call from one small page. Drop `index.html` and
`src/main.js` into the web source of your own Capacitor app, build
the web side the way your app already does, then sync and run the
Android debug build.

The page installs the window error handlers, sets a build label,
sends a log, captures a handled error, records one network call,
turns performance capture off and shows the relay state. The crash
button is debug only and crashes the app on purpose so crash capture
can be proven. Remove that button before any real release.

On web the same page runs with the console fallback and the relay
line reports unavailable. That proves the page wiring only. It does
not prove the Android plugin, the SDK relay or crash capture. Those
need a real Android debug build on a phone with the DroidBridge
companion installed and the app approved there.
