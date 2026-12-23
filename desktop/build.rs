fn main() {
    // as in core/build.rs: the Intel build does not start without it
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") { println!("cargo:rustc-link-arg-bins=-Wl,-rpath,/usr/lib/swift") }
    tauri_build::build()
}
