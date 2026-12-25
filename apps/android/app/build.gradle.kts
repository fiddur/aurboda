import java.io.File
import java.io.FileInputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.Properties
import java.util.TimeZone

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.android)
  alias(libs.plugins.kotlin.compose)
  id("org.jetbrains.kotlin.plugin.serialization") version libs.versions.kotlin.get()
}

fun getLocalProperty(
  key: String,
  projectRootDir: File,
): String {
  val properties = Properties()
  val localPropertiesFile = File(projectRootDir, "local.properties")
  if (localPropertiesFile.exists()) {
    FileInputStream(localPropertiesFile).use { stream -> properties.load(stream) }
  }
  return properties.getProperty(key) ?: ""
}

// VERSION_CODE is set by the CI release job.
val versionCodeFromEnv = System.getenv("VERSION_CODE")?.toIntOrNull() ?: 1

// Update channel: where the app looks for a newer build (see .github/workflows/android.yml).
// CI sets it per branch — main builds follow releases/latest (stable), develop builds follow
// the `beta` pre-release. Local builds default to the beta channel.
val versionJsonUrlFromEnv =
  System.getenv("VERSION_JSON_URL")
    ?: "https://github.com/fiddur/aurboda/releases/download/beta/version.json"

android {
  namespace = "net.aurboda"
  compileSdk = 36

  sourceSets {
    getByName("main") {
      java.srcDir("../../../packages/api-spec/generated/kotlin/src/main/kotlin")
      // The timer sounds are the web app's, not copied: assets/timer/<sound>.mp3 (and its CREDITS.md).
      assets.srcDir("../../web/public/sounds")
    }
  }

  defaultConfig {
    applicationId = "net.aurboda"
    minSdk = 34
    targetSdk = 36
    versionCode = versionCodeFromEnv
    versionName = "1.0.$versionCodeFromEnv"

    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

    buildConfigField("int", "VERSION_CODE_INT", "$versionCodeFromEnv")
    buildConfigField("String", "VERSION_JSON_URL", "\"$versionJsonUrlFromEnv\"")
    val buildTimestamp =
      SimpleDateFormat("yyyyMMddHHmm", Locale.US)
        .apply { timeZone = TimeZone.getTimeZone("UTC") }
        .format(Date())
    buildConfigField("String", "BUILD_TIMESTAMP", "\"$buildTimestamp\"")
  }

  // Distribution channel. Same applicationId everywhere; see docs/android-stores.md.
  // github: the APK on GitHub releases, which updates itself (src/github).
  // play, fdroid: updated by their store, so they share the no-op updater in src/store.
  flavorDimensions += "channel"
  productFlavors {
    create("github") {
      dimension = "channel"
      isDefault = true
      buildConfigField("String", "CHANNEL", "\"github\"")
    }
    create("play") {
      dimension = "channel"
      buildConfigField("String", "CHANNEL", "\"play\"")
    }
    create("fdroid") {
      dimension = "channel"
      buildConfigField("String", "CHANNEL", "\"fdroid\"")
    }
  }

  sourceSets {
    getByName("play") {
      java.srcDir("src/store/java")
    }
    getByName("fdroid") {
      java.srcDir("src/store/java")
    }
  }

  signingConfigs {
    val keystoreFile = getLocalProperty("KEYSTORE_FILE", rootProject.projectDir)
    val keystorePassword = getLocalProperty("KEYSTORE_PASSWORD", rootProject.projectDir)
    val keyAlias = getLocalProperty("KEY_ALIAS", rootProject.projectDir)
    val keyPassword = getLocalProperty("KEY_PASSWORD", rootProject.projectDir)

    if (keystoreFile.isNotEmpty() && keystorePassword.isNotEmpty()) {
      create("release") {
        storeFile = file(keystoreFile)
        storePassword = keystorePassword
        this.keyAlias = keyAlias
        this.keyPassword = keyPassword
      }
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      proguardFiles(
        getDefaultProguardFile("proguard-android-optimize.txt"),
        "proguard-rules.pro",
      )
      signingConfigs.findByName("release")?.let {
        signingConfig = it
      }
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
  }
  // kotlinOptions moved to top-level kotlin {} block (required by Kotlin 2.3+)
  buildFeatures {
    compose = true
    buildConfig = true
  }
  packaging {
    resources {
      excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
  }
  testOptions {
    unitTests {
      isIncludeAndroidResources = true

      // One JVM per test class. Compose UI tests leak state between classes in a
      // shared JVM — a later class's `waitForIdle` then spins until Espresso's
      // 60s timeout, failing tests that pass in isolation and picking a
      // different victim on every run.
      all {
        it.forkEvery = 1
      }
    }
  }
}

kotlin {
  compilerOptions {
    jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_11)
    freeCompilerArgs.addAll("-Wextra", "-Werror")
  }
}

dependencies {
  implementation("org.jetbrains.kotlin:kotlin-stdlib")
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.activity.compose)
  implementation(platform(libs.androidx.compose.bom))
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.ui.graphics)
  implementation(libs.androidx.compose.ui.tooling.preview)
  implementation(libs.androidx.compose.material3)
  implementation("androidx.health.connect:connect-client:1.2.0-alpha01")

  implementation("io.ktor:ktor-client-android:2.3.13")
  implementation("io.ktor:ktor-client-content-negotiation:2.3.13")
  implementation("io.ktor:ktor-serialization-kotlinx-json:2.3.13")

  implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")

  // Encrypted SharedPreferences for secure credential storage
  implementation("androidx.security:security-crypto:1.1.0-alpha06")

  // Credential Manager for passkey (WebAuthn) login. minSdk 34 has the platform provider,
  // so no Play Services bridge (credentials-play-services-auth), which F-Droid would reject.
  implementation("androidx.credentials:credentials:1.3.0")

  implementation("androidx.work:work-runtime-ktx:2.12.0")

  // WebView helpers: origin-scoped document-start script injection for the
  // embedded web screens (EmbeddedWebScreen)
  implementation("androidx.webkit:webkit:1.12.1")

  // Custom Tabs for signing in through an OpenID Connect provider: Google refuses OAuth in a WebView
  implementation("androidx.browser:browser:1.10.0")

  testImplementation(libs.junit)
  testImplementation("io.mockk:mockk:1.14.13")
  testImplementation("androidx.work:work-testing:2.12.0")
  testImplementation("org.robolectric:robolectric:4.18.1")
  testImplementation("androidx.test:core:1.5.0")
  testImplementation(platform(libs.androidx.compose.bom))
  testImplementation(libs.androidx.compose.ui.test.junit4)
  testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
  testImplementation("io.ktor:ktor-client-mock:2.3.13")
  androidTestImplementation(libs.androidx.junit)
  androidTestImplementation(libs.androidx.espresso.core)
  androidTestImplementation(libs.androidx.espresso.web)
  androidTestImplementation(platform(libs.androidx.compose.bom))
  androidTestImplementation(libs.androidx.compose.ui.test.junit4)
  debugImplementation(libs.androidx.compose.ui.tooling)
  debugImplementation(libs.androidx.compose.ui.test.manifest)
}
