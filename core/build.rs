fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // The Intel build finds Swift's libraries by @rpath, and no program has one unless it is told: without this it does not start.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") { println!("cargo:rustc-link-arg-bins=-Wl,-rpath,/usr/lib/swift") }
}
