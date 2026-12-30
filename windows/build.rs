use std::{env, fs};
use winresource::{VersionInfo, WindowsResource};

fn main() {
    // A tag ships the same version across the phone, watch, host and desktop UI.
    println!("cargo:rerun-if-changed=../app/build.gradle.kts");
    let gradle = fs::read_to_string("../app/build.gradle.kts").expect("Android build file");
    let version = gradle
        .lines()
        .find_map(|l| l.trim().strip_prefix("versionName = \"")?.split('"').next())
        .expect("Android versionName");
    println!("cargo:rustc-env=II_VERSION={version}");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    println!("cargo:rerun-if-changed=assets/ii-tools.ico");
    println!("cargo:rerun-if-changed=assets/app.manifest");
    let number = version
        .split('.')
        .take(3)
        .zip([48, 32, 16])
        .map(|(part, shift)| (part.parse::<u16>().expect("numeric version") as u64) << shift)
        .sum();
    WindowsResource::new()
        .set_icon("assets/ii-tools.ico")
        .set_manifest_file("assets/app.manifest")
        .set("ProductName", "ii tools")
        .set("FileDescription", "ii tools")
        .set("OriginalFilename", "ii-tools-windows.exe")
        .set("FileVersion", version)
        .set("ProductVersion", version)
        .set_version_info(VersionInfo::FILEVERSION, number)
        .set_version_info(VersionInfo::PRODUCTVERSION, number)
        .compile()
        .expect("compile Windows resources");
}
