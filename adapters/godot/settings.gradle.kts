pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // The debug SDK coordinate route, same as the Godot export
        // plugin declares for exported games. mavenLocal lets a local
        // publishToMavenLocal of the SDK satisfy the same coordinate
        // before the alpha tag resolves on JitPack.
        maven { url = uri("https://jitpack.io") }
        mavenLocal()
    }
}

rootProject.name = "DroidBridgeGodotAdapter"
include(":android")
