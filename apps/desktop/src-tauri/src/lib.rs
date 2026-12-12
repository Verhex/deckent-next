pub mod service;
use std::sync::Mutex;

/// The limits the service last described; a later request is read with these, never with the bootstrap bound.
struct Described(Mutex<Option<service::Limits>>);

/// The window's one read in S1: the service status through the Rust client. The renderer gets the answer's JSON text or a typed code.
#[tauri::command]
fn describe_service(described: tauri::State<'_, Described>) -> Result<String, String> {
    let endpoint = service::endpoint_from(std::env::var("DECKENT_RUNTIME_ENDPOINT").ok()).map_err(|error| error.code().to_string())?;
    let limits = described.0.lock().map_err(|_| service::ServiceError::Transport.code().to_string())?.unwrap_or(service::Limits::BOOTSTRAP);
    let answer = service::request(&endpoint, "describeService", "{}", limits).map_err(|error| error.code().to_string())?;
    if let Ok(mut held) = described.0.lock() { *held = service::Limits::described(&answer); }
    Ok(answer)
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
        .manage(Described(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![describe_service])
        .run(tauri::generate_context!())
        .expect("deckent Desktop could not start its window");
}
