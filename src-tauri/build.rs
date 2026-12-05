fn main() {
    // Built into core/internet.rs with option_env!, so a new address must rebuild it.
    println!("cargo:rerun-if-env-changed=LINK_RENDEZVOUS_URL");
  // Android 15+ devices with 16 KB pages (and Google Play) require native libraries whose LOAD
  // segments are 16 KB aligned; NDK r27's linker defaults to 4 KB.
  if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
    println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
  }
  // The common-controls manifest (the same one tauri-build embeds by default) is linked into every
  // Windows target, not only the app: the unit-test binary needs it too once the tests reach code that
  // imports a common-controls v6 function, or Windows refuses to start it (STATUS_ENTRYPOINT_NOT_FOUND).
  let windows_msvc = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
    && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
  if windows_msvc {
    let manifest = std::env::current_dir().expect("build dir").join("windows-app-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    // A manifest problem fails the build instead of shipping a binary without one.
    println!("cargo:rustc-link-arg=/WX");
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("tauri build");
  } else {
    tauri_build::build()
  }
}
