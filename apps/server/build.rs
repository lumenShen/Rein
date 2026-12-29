fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    // fastembed 7.8 依赖的预编译 ONNX Runtime（aarch64-apple-darwin）包含 CoreML 对象，
    // 其 `@available` 检查调用 `___isPlatformVersionAtLeast`；ort 2.0.0-rc.15 移除了
    // clang_rt 链接，而 std 中的弱定义在 release thin LTO 下会被裁掉（pykeio/ort#681）。
    // 让 clang 链接自带 compiler-rt（libclang_rt.osx.a），并将部署目标对齐预编译库的 13.4。
    println!("cargo:rustc-link-arg=-fapple-link-rtlib");
    println!("cargo:rustc-link-arg=-mmacosx-version-min=13.4");
}
