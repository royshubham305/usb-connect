plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    id("maven-publish")
    id("signing")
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
val emptyJavadocJar = tasks.register<Jar>("emptyJavadocJar") {
    archiveClassifier.set("javadoc")
}

afterEvaluate {
    publishing {
        publications {
            create<MavenPublication>("release") {
                from(components["release"])
                artifact(emptyJavadocJar)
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
                    developers {
                        developer {
                            id.set("royshubham305")
                            name.set("Shubham Yadav")
                            url.set("https://github.com/royshubham305")
                        }
                    }
                    scm {
                        connection.set("scm:git:git://github.com/royshubham305/usb-connect.git")
                        developerConnection.set("scm:git:ssh://github.com/royshubham305/usb-connect.git")
                        url.set("https://github.com/royshubham305/usb-connect")
                    }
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

// Maven Central preparation only. The repository and signing are added
// only when credentials exist in the environment, so local publish and
// JitPack builds need no secrets and publish nothing to Central.
val centralUsername = System.getenv("MAVEN_CENTRAL_USERNAME")
val centralPassword = System.getenv("MAVEN_CENTRAL_PASSWORD")
if (!centralUsername.isNullOrBlank() && !centralPassword.isNullOrBlank()) {
    publishing {
        repositories {
            maven {
                name = "MavenCentral"
                url = uri(
                    if (sdkVersion.endsWith("SNAPSHOT")) {
                        "https://central.sonatype.com/repository/maven-snapshots/"
                    } else {
                        "https://central.sonatype.com/repository/maven-staging/"
                    }
                )
                credentials {
                    username = centralUsername
                    password = centralPassword
                }
            }
        }
    }
}
val signingKeyId = System.getenv("SIGNING_KEY_ID")
val signingPassword = System.getenv("SIGNING_PASSWORD")
val signingKeyRing = System.getenv("SIGNING_KEY_FILE")
if (!signingKeyId.isNullOrBlank() && !signingPassword.isNullOrBlank() && !signingKeyRing.isNullOrBlank()) {
    signing {
        useInMemoryPgpKeys(
            signingKeyId,
            file(signingKeyRing).readText(),
            signingPassword
        )
        sign(publishing.publications)
    }
}
