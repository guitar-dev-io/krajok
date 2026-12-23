plugins {
    id("com.android.application")
}

android {
    namespace = "dev.kajok.companion"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.kajok.companion"
        minSdk = 29 // Android 10: playback capture and typed foreground services
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }

    // A release key is given by the environment; without one the debug key signs, and the file says so.
    val keystore = System.getenv("KAJOK_KEYSTORE")
    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("KAJOK_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("KAJOK_KEY_ALIAS")
            keyPassword = System.getenv("KAJOK_KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (keystore != null) "release" else "debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

// no libraries: the Android framework has all that is needed
dependencies {
    testImplementation("junit:junit:4.13.2")
}
