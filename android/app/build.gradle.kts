plugins {
    id("com.android.application")
}

android {
    namespace = "com.cleanweb.max"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.cleanweb.max.dns"
        minSdk = 26
        targetSdk = 36
        versionCode = 10
        versionName = "0.6.0"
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

dependencies {
    // ссылки на потоки YouTube (GPL-3.0, как и приложение NewPipe)
    implementation("com.github.TeamNewPipe:NewPipeExtractor:v0.27.1")
    // кодировщик MP3 (Java-порт LAME, LGPL)
    implementation("de.sciss:jump3r:1.0.5")
}
