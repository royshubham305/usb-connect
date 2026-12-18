plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.droidbridge.testlab"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.droidbridge.testlab"
        minSdk = 26
        targetSdk = 35
        versionCode = 8
        versionName = "0.3.0-alpha.7"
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
    debugImplementation(project(":debug"))
    // The debug SDK keeps OkHttp compile only, so the host app provides
    // it. Test Lab provides it in debug builds for the network buttons.
    debugImplementation("com.squareup.okhttp3:okhttp:4.12.0")
}
