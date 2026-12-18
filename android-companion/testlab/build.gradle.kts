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
        versionCode = 4
        versionName = "0.3.0-alpha.3"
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
}
