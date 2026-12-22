/**
 * Example screen for the DroidBridge React Native adapter.
 * Copy this into a React Native app that has the adapter and the
 * debug SDK set up as the README describes, then use the buttons
 * and watch the events arrive in the DroidBridge desktop Debug
 * page. In a release build every button is a safe no-op except
 * the plain JS throw, which is there to show ErrorUtils chaining.
 */
import React, { useEffect, useState } from "react";
import { Button, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  captureError,
  installErrorHandler,
  isAvailable,
  isSdkPresent,
  log,
  recordNetwork,
  relayState,
  sendNow,
  setBuildLabel,
  setPerformanceEnabled,
  triggerNativeCrash,
  type RelayState,
} from "droidbridge-react-native";

// Chain into ErrorUtils once, as early as the app allows. The
// previous handler still runs, so the red box keeps working.
installErrorHandler();
setBuildLabel("example build 1");

export default function App(): React.ReactElement {
  const [state, setState] = useState<RelayState | null>(null);

  const refresh = async (): Promise<void> => {
    setState(await relayState());
  };

  useEffect(() => {
    log("INFO", "Example", "Example screen mounted");
    void refresh();
  }, []);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>DroidBridge example</Text>
      <Text style={styles.line}>
        Native module: {isAvailable() ? "registered" : "missing"}
      </Text>
      <Text style={styles.line}>
        Debug SDK: {isSdkPresent() ? "present" : "absent (release or iOS)"}
      </Text>
      <Text style={styles.line}>
        Relay:{" "}
        {state
          ? state.state +
            ", delivered " +
            state.deliveredCount +
            ", waiting " +
            state.waitingCount
          : "not checked yet"}
      </Text>

      <View style={styles.buttons}>
        <Button title="Refresh relay state" onPress={() => void refresh()} />
        <Button
          title="Send a log"
          onPress={() => log("INFO", "Example", "Button tapped")}
        />
        <Button
          title="Capture a handled error"
          onPress={() => {
            try {
              throw new Error("Handled example error");
            } catch (error) {
              captureError(error);
            }
          }}
        />
        <Button
          title="Throw an uncaught JS error"
          onPress={() => {
            throw new Error("Uncaught example error");
          }}
        />
        <Button
          title="Record a network call"
          onPress={() =>
            recordNetwork({
              method: "GET",
              url: "https://example.com/api/items?page=2",
              statusCode: 200,
              durationMs: 140,
            })
          }
        />
        <Button title="Send waiting events now" onPress={() => sendNow()} />
        <Button
          title="Performance capture off"
          onPress={() => setPerformanceEnabled(false)}
        />
        <Button
          title="Performance capture on"
          onPress={() => setPerformanceEnabled(true)}
        />
        <Button
          title="Trigger native crash (debug only)"
          onPress={() => triggerNativeCrash("Example native crash")}
        />
      </View>

      <Text style={styles.note}>
        Approve this app once in the DroidBridge companion, then the
        events above appear on the desktop Debug page. A native
        crash is delivered on the next app launch.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 24, gap: 12 },
  title: { fontSize: 22, fontWeight: "600" },
  line: { fontSize: 15 },
  buttons: { gap: 10, marginTop: 8 },
  note: { fontSize: 13, marginTop: 8 },
});
