import java.util.zip.ZipFile

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.droidbridge.minimal"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.droidbridge.minimal"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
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
    // The one line. Debug builds only, so the release APK of this app
    // contains no SDK code at all. Pin the exact alpha version.
    debugImplementation("com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.7")
}

// Setup check. Fails the build if any SDK class leaked into the
// release APK, for example if someone changed debugImplementation to
// implementation. Run it before shipping:
//   ./gradlew :app:verifyReleaseHasNoDebugSdk
tasks.register("verifyReleaseHasNoDebugSdk") {
    description = "Fails if the DroidBridge debug SDK is inside the release APK."
    group = "verification"
    dependsOn("assembleRelease")
    doLast {
        val apk = layout.buildDirectory
            .file("outputs/apk/release/app-release-unsigned.apk").get().asFile
        check(apk.exists()) { "Release APK not found at $apk" }
        val markers = listOf("com/droidbridge/debug", "DebugInitProvider")
        var found: String? = null
        ZipFile(apk).use { zip ->
            val entries = zip.entries()
            while (entries.hasMoreElements() && found == null) {
                val entry = entries.nextElement()
                if (!entry.name.endsWith(".dex")) continue
                val text = String(zip.getInputStream(entry).readBytes(), Charsets.ISO_8859_1)
                found = markers.firstOrNull { text.contains(it) }
            }
        }
        check(found == null) {
            "DroidBridge debug SDK found in release APK (marker: $found). " +
                "Keep it on debugImplementation only."
        }
        println("Release APK is clean, no DroidBridge debug SDK inside.")
    }
}
