mod service;

/// The window's one read in S1: the service status through the Rust client. The renderer gets the answer's JSON text or a typed code.
#[tauri::command]
fn describe_service() -> Result<String, String> {
    let endpoint = service::endpoint_from(std::env::var("DECKENT_RUNTIME_ENDPOINT").ok()).map_err(|error| error.code().to_string())?;
    service::request(&endpoint, "describeService", "{}").map_err(|error| error.code().to_string())
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(feature = "e2e")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init()).setup(|app| {
        use tauri::Manager;
        app.add_capability(include_str!("../e2e/wdio-capability.json"))?;
        Ok(())
    });
    builder
        .invoke_handler(tauri::generate_handler![describe_service])
        .run(tauri::generate_context!())
        .expect("deckent Desktop could not start its window");
}
