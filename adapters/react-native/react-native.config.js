// Autolinking config for the legacy Android module.
// There is no codegenConfig on purpose: this is a legacy
// ReactContextBaseJavaModule, not a TurboModule spec, so React
// Native codegen has nothing to generate. On new architecture
// hosts the module is reached through the legacy interop layer.
module.exports = {
  dependency: {
    platforms: {
      android: {
        sourceDir: "./android",
        packageImportPath:
          "import com.droidbridge.reactnative.DroidBridgePackage;",
        packageInstance: "new DroidBridgePackage()",
      },
      ios: null,
    },
  },
};
