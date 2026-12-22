package com.droidbridge.reactnative

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * Registers the DroidBridge legacy module. React Native autolinking
 * picks this up through react-native.config.js in the package root.
 * Hosts that register packages by hand add DroidBridgePackage() to
 * their package list, see the README.
 */
class DroidBridgePackage : ReactPackage {

    override fun createNativeModules(
        reactContext: ReactApplicationContext
    ): List<NativeModule> = listOf(DroidBridgeModule(reactContext))

    override fun createViewManagers(
        reactContext: ReactApplicationContext
    ): List<ViewManager<*, *>> = emptyList()
}
