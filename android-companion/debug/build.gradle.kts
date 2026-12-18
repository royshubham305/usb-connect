plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    id("maven-publish")
}

// One shared version value, see gradle.properties. The published Maven
// coordinate and the SDK_VERSION constant in the code both read it, so
// they cannot drift apart.
val sdkVersion: String = providers.gradleProperty("droidbridgeVersion").get()

group = "com.github.royshubham305.usb-connect"
version = sdkVersion

android {
    namespace = "com.droidbridge.debug"
    compileSdk = 35

    defaultConfig {
        minSdk = 26
        consumerProguardFiles("consumer-rules.pro")
        buildConfigField("String", "SDK_VERSION", "\"$sdkVersion\"")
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

    buildFeatures {
        buildConfig = true
    }

    publishing {
        singleVariant("release") {
            withSourcesJar()
        }
    }
}

dependencies {
    // Compile only. The host app provides its own OkHttp version, and the
    // interceptor class is only loaded when the developer adds it.
    compileOnly("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
}

// Published coordinate:
//   com.github.royshubham305.usb-connect:droidbridge-debug:<version>
// JitPack builds this from the GitHub tag and serves it, see
// jitpack.yml at the repo root. The same AAR also ships as a release
// asset for offline use. Consumers add it with debugImplementation
// only, so release builds of their app contain no SDK code.
afterEvaluate {
    publishing {
        publications {
            create<MavenPublication>("release") {
                from(components["release"])
                groupId = "com.github.royshubham305.usb-connect"
                artifactId = "droidbridge-debug"
                version = sdkVersion
                pom {
                    name.set("DroidBridge debug SDK")
                    description.set(
                        "Debug only Android SDK that records logs, crashes, " +
                            "performance, freezes, frames, lifecycle and opt in " +
                            "network events, and relays them to the DroidBridge " +
                            "companion over the phone hotspot."
                    )
                    url.set("https://github.com/royshubham305/usb-connect")
                    licenses {
                        license {
                            name.set("MIT License")
                            url.set("https://github.com/royshubham305/usb-connect/blob/master/LICENSE")
                        }
                    }
                }
            }
        }
    }
}
