// Generates the Kotlin bindings for src/ffi.rs: `cargo run --features uniffi-cli --bin uniffi-bindgen generate ...`
// (scripts/build.mjs runs it before each Android build).
fn main() {
    uniffi::uniffi_bindgen_main()
}
