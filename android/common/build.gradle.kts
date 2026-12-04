// Общий код двух приложений: список рекламных доменов (Blocklist + assets/blocklist.txt)
plugins {
    id("com.android.library")
}

android {
    namespace = "com.cleanweb.common"
    compileSdk = 36
    defaultConfig { minSdk = 24 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
