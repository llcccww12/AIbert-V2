fn main() {
    if cfg!(feature = "aibert") {
        let base: serde_json::Value =
            serde_json::from_str(include_str!("tauri.conf.json")).expect("valid updater config");
        let mut overlay: serde_json::Value =
            serde_json::from_str(include_str!("tauri.aibert.conf.json"))
                .expect("valid AIbert updater config");
        let mut windows = base["app"]["windows"].clone();
        windows[0]["title"] = serde_json::json!("AIbert");
        windows[0]["url"] = serde_json::json!("index.html?brand=aibert");
        overlay["app"] = serde_json::json!({ "windows": windows });

        // tauri-build reads this for executable metadata, and generate_context!
        // reads it again during compilation for the application and WebView.
        let overlay = overlay.to_string();
        std::env::set_var("TAURI_CONFIG", &overlay);
        println!("cargo:rustc-env=TAURI_CONFIG={overlay}");
        println!("cargo:rerun-if-changed=tauri.aibert.conf.json");
        println!("cargo:rerun-if-changed=../../resources/icon-albert.ico");
    }
    tauri_build::build()
}
