import java.util.Properties

plugins {
    id("com.android.application")      // Kotlin is built into the Android plugin from 9.0
    id("org.jetbrains.kotlin.plugin.compose")
}

// Version follows the PC app; the build number comes from GitHub Actions.
val pcVersion: String = Regex("\"version\"\\s*:\\s*\"([^\"]+)\"")
    .find(rootDir.resolve("../pc/package.json").readText())?.groupValues?.get(1) ?: "0.0.0"
val buildNumber = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

// Release signing: a keystore from the environment (GitHub secret), else the debug key.
val keystoreFile = System.getenv("BEAMLINE_KEYSTORE")?.let { file(it) }
val keystorePassword = System.getenv("BEAMLINE_KEYSTORE_PASSWORD")

android {
    namespace = "app.beamline.android"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.beamline.android"
        minSdk = 26
        targetSdk = 35
        versionCode = buildNumber
        versionName = pcVersion
    }

    signingConfigs {
        if (keystoreFile != null && keystoreFile.exists() && keystorePassword != null) {
            create("release") {
                storeFile = keystoreFile
                storePassword = keystorePassword
                keyAlias = "beamline"
                keyPassword = keystorePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    // GeckoView ships native code for every CPU; build the phone-sized one.
    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a")
            isUniversalApk = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
        // Compress the Firefox engine inside the APK: about half the download.
        jniLibs.useLegacyPackaging = true
    }
}

dependencies {
    implementation("org.mozilla.geckoview:geckoview:+")

    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.15.0")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.wireguard.android:tunnel:1.0.20230706")
    implementation("com.google.android.gms:play-services-cast-framework:22.0.0")
    implementation("androidx.mediarouter:mediarouter:1.7.0")
}
