import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    namespace = "in.rodix.link"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "in.rodix.link"
        minSdk = 29
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
        // Instrumented tests (app/src/androidTest), run from Android Studio on a phone or the emulator; see TESTING.md.
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // The rendezvous service for "Connect over the internet" (cloud/rendezvous); empty hides the feature.
        val rendezvous = (System.getenv("LINK_RENDEZVOUS_URL") ?: "").replace("\"", "")
        buildConfigField("String", "RENDEZVOUS_URL", "\"$rendezvous\"")
    }
    signingConfigs {
        create("release") {
            val keystoreProps = Properties().apply {
                val f = rootProject.file("keystore.properties")
                if (f.exists()) f.inputStream().use { load(it) }
            }
            if (keystoreProps.isNotEmpty()) {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            // Coverage of the local tests: createArmDebugUnitTestCoverageReport writes it, and CI checks a floor.
            enableUnitTestCoverage = true
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            // R8 on; reflection-reached code is kept by proguard-rules.pro.
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    // Hand-written native layer (Link protocol, services, resources) lives outside gen/ so the
    // generated skeleton stays disposable.
    sourceSets.getByName("main") {
        java.srcDir("../../../android/java")
        res.srcDir("../../../android/res")
    }
    buildFeatures {
        buildConfig = true
    }
    testOptions {
        // Android framework calls made while a feature is built in a local test (a Handler, a
        // HandlerThread) return defaults instead of throwing; the effects under test go through
        // LinkEffects, which the tests replace.
        unitTests.isReturnDefaultValues = true
        // Robolectric (a simulated Android for local tests) reads the merged resources and manifest.
        unitTests.isIncludeAndroidResources = true
        // Coverage of code run inside Robolectric's sandbox, which loads classes without a source location.
        unitTests.all {
            // Robolectric would otherwise install Conscrypt as the TLS provider for the whole test JVM, and the plain
            // TLS tests (LinkPinningTest) would then run on it whenever a Robolectric test happened to run first.
            it.systemProperty("robolectric.conscryptMode", "OFF")
            it.extensions.configure(org.gradle.testing.jacoco.plugins.JacocoTaskExtension::class.java) {
                isIncludeNoLocationClasses = true
                excludes = listOf("jdk.internal.*")
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    // QR scanning (LinkPlugin.scanQr): Google Play services' scanner, the same reader as the system camera's. The
    // web view has no barcode reader of its own; without Play services the page's camera scanner is used instead.
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    // Generates the self-signed certificate for the TLS identity; Android's java.security has no
    // certificate builder.
    testImplementation("org.bouncycastle:bcpkix-jdk18on:1.79")
    implementation("org.java-websocket:Java-WebSocket:1.5.7")
    // The generated Kotlin bindings (uniffi.app_lib) reach the Rust core through JNA.
    implementation("net.java.dev.jna:jna:5.17.0@aar")
    // Local tests (app/src/test): plain JVM, plus Robolectric where real Android behaviour is needed.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16.1")
    testImplementation("androidx.test:core:1.5.0")
    // The real org.json for local tests: android.jar only has stubs, and the dispatch tests send
    // real packets.
    testImplementation("org.json:json:20240303")
    // Instrumented tests (app/src/androidTest), on a real phone or the emulator.
    androidTestImplementation("androidx.test:runner:1.5.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.5")
    androidTestImplementation("androidx.test:core:1.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
