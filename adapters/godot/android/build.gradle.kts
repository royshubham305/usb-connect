plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

// DroidBridge Godot adapter, version 0.3.0-alpha.8, Godot 4.4 or newer.
// This module builds the plugin AAR that ships inside
// addons/droidbridge/bin/debug/ and is added to debug exports only by
// export_plugin.gd. It is never part of a release export.

android {
    namespace = "com.droidbridge.godot"
    compileSdk = 35

    defaultConfig {
        // Matches the debug SDK minimum. A game exporting with a lower
        // min SDK will fail manifest merge until it is raised to 26.
        minSdk = 26
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // The Godot Android library, as the official plugin template
    // declares it. Implementation scope, matching the template. The
    // exported game already carries the Godot library, this only puts
    // the plugin API on the compile classpath and records the
    // dependency in the AAR metadata.
    implementation("org.godotengine:godot:4.4.1.stable")

    // The DroidBridge debug SDK, exact alpha pin. A local AAR carries
    // no Maven metadata into a Godot export, so export_plugin.gd also
    // declares this coordinate and the JitPack repository for debug
    // exports. Keep the two in step when the version moves. The
    // bundled AAR alternative is documented in the adapter README.
    implementation("com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8")

    testImplementation("junit:junit:4.13.2")
}

// Copies the built debug AAR to the exact path export_plugin.gd
// returns for debug exports, so packaging the addon is one command:
//   ./gradlew :android:packageGodotAddon
// Run from adapters/godot. The AAR file itself is a build product and
// is not committed by hand.
tasks.register<Copy>("packageGodotAddon") {
    description = "Builds the plugin debug AAR and copies it into addons/droidbridge/bin/debug."
    group = "build"
    dependsOn("assembleDebug")
    from(layout.buildDirectory.dir("outputs/aar"))
    include("*-debug.aar")
    into(layout.projectDirectory.dir("../addons/droidbridge/bin/debug"))
    rename { "droidbridge-godot-debug.aar" }
}
