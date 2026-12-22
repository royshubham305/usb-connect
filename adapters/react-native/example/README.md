# Example

`App.tsx` in this folder is a single screen that exercises every
adapter call. It is not a runnable app by itself.

To try it:

1. Create or open a React Native app with Android set up.
2. Follow the setup in the package README one folder up, adapter
   install, JitPack repository, and the `debugImplementation`
   line for `0.3.0-alpha.8`.
3. Replace the app entry component with `App.tsx`, or render it
   from your existing entry.
4. Build and install the debug build, approve the app once in the
   DroidBridge companion, and tap the buttons.
5. Read the events on the desktop Debug page or through MCP.

Build the release variant too and confirm the same screen shows
the SDK as absent and the relay as unavailable, then run the
release check from the package README against the release APK.
