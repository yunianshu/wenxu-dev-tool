fn main() {
    tauri_build::build();

    // Cargo 在缺少 links 字段时不会把 build-script 的 resource.lib 传给 cargo test 测试二进制，
    // 导致 Windows 缺少 Common-Controls v6 manifest（TaskDialogIndirect 加载失败）。直接传库路径给链接器。
    #[cfg(windows)]
    {
        let out_dir = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap_or_default());
        let resource_lib = out_dir.join("resource.lib");
        if resource_lib.is_file() {
            println!("cargo:rustc-link-arg-tests={}", resource_lib.display());
        }
    }
}
