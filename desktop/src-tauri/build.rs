fn main() {
    // ビルド番号 (tauri.conf.json の bundle.macOS.bundleVersion) を埋め込む。実行時の設定には残らないため (SPEC 9.2)
    println!("cargo:rerun-if-changed=tauri.conf.json");
    let conf = std::fs::read_to_string("tauri.conf.json").unwrap_or_default();
    let build = conf
        .split("\"bundleVersion\"")
        .nth(1)
        .and_then(|r| r.split('"').nth(1))
        .unwrap_or("")
        .to_string();
    println!("cargo:rustc-env=MADO_BUILD={build}");
    // 作る先が Mac のときだけ (build.rs の cfg(target_os) はビルドする PC の OS なので、作る先は環境変数で見る)
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_sysext();
    }
    tauri_build::build()
}

/// Mac のカメラを入れる・外す小さな Swift のライブラリ (sysext/SystemExtension.swift) を静的ライブラリにしてリンクする。
/// Swift のランタイムは macOS 12 以降は OS に入っている (/usr/lib/swift) ので同梱しない
fn build_sysext() {
    use std::path::PathBuf;
    use std::process::Command;

    let src = "sysext/SystemExtension.swift";
    println!("cargo:rerun-if-changed={src}");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        a => a,
    }
    .to_string();
    let xcrun = |args: &[&str]| {
        let o = Command::new("xcrun").args(args).output().expect("xcrun が要ります (Xcode のコマンドラインツール)");
        String::from_utf8(o.stdout).unwrap().trim().to_string()
    };
    let sdk = xcrun(&["--sdk", "macosx", "--show-sdk-path"]);
    let swiftc = xcrun(&["-f", "swiftc"]);
    let lib = out.join("libmado_sysext.a");
    let st = Command::new(&swiftc)
        .args(["-parse-as-library", "-emit-library", "-static", "-O", "-module-name", "MadoSysExt"])
        .args(["-target", &format!("{arch}-apple-macosx12.0"), "-sdk", &sdk])
        .arg("-o")
        .arg(&lib)
        .arg(src)
        .status()
        .expect("swiftc を起動できません");
    assert!(st.success(), "sysext/SystemExtension.swift をコンパイルできません");

    let toolchain_lib = PathBuf::from(&swiftc).parent().unwrap().join("../lib/swift/macosx");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=mado_sysext");
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    println!("cargo:rustc-link-search=native={}", toolchain_lib.display());
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    println!("cargo:rustc-link-lib=framework=SystemExtensions");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=AVFoundation");
}
