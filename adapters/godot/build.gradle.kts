// Plugin versions match the shared DroidBridge Android build, so this
// adapter can also be included as a module there. The android module
// declares its plugins without versions, same convention as the debug
// SDK module.
plugins {
    id("com.android.library") version "8.5.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.20" apply false
}
