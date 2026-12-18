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
        // The one repository line an outside app needs for the SDK.
        maven { url = uri("https://jitpack.io") }
        // Local testing only. After publishToMavenLocal in the main
        // project, this sample resolves the exact same coordinate from
        // the local Maven repo, so the one line route is exercised
        // without waiting on JitPack. Outside apps can drop this line.
        mavenLocal()
    }
}
rootProject.name = "DroidBridgeMinimalApp"
include(":app")
