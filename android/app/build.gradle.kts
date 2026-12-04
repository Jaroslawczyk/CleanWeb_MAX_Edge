plugins {
    id("com.android.application")
}

android {
    namespace = "com.cleanweb.max"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.cleanweb.max.dns"
        minSdk = 24
        targetSdk = 36
        versionCode = 2
        versionName = "0.2.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
