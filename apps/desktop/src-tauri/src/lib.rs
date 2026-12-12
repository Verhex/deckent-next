pub mod discover;
pub mod service;
use std::sync::Mutex;
use tauri::Manager;

/// The limits the service last described; a later request is read with these, never with the bootstrap bound.
struct Described(Mutex<Option<service::Limits>>);

/// The window's one read in S1: the service status through the Rust client. The renderer gets checked status values as JSON text, or a
/// typed code (this client's own, or the service's refusal code). The service is found through the `deckent` on PATH (start folder,
/// then the last project) each time the window asks (its start and each Retry); the folder whose service answered becomes the last project.
// `async`: runs off the main thread, so the CLI and the socket never stall the window.
#[tauri::command(async)]
fn describe_service(app: tauri::AppHandle, described: tauri::State<'_, Described>) -> Result<String, String> {
    let code = |error: service::ServiceError| error.code().to_string();
    let preferences = app.path().app_config_dir().ok();
    let last = preferences.as_deref().and_then(discover::read_last);
    let folders = discover::folders(std::env::current_dir().ok(), last);
    let (endpoint, folder) = discover::find(std::ffi::OsStr::new("deckent"), &folders, discover::PATHS_TIMEOUT).map_err(code)?;
    let endpoint = service::endpoint_from(&endpoint).map_err(code)?;
    let limits = described.0.lock().map_err(|_| code(service::ServiceError::Transport))?.unwrap_or(service::Limits::BOOTSTRAP);
    let answered = service::request(&endpoint, "describeService", "{}", limits);
    // A closed connection from a service of the previous protocol is a version mismatch, not a service that is down.
    if answered == Err(service::ServiceError::Transport) && service::speaks_older_protocol(&endpoint) { return Err(code(service::ServiceError::VersionMismatch)); }
    match answered.map_err(code)? {
        service::Answer::Refused(refusal) => Err(refusal),
        service::Answer::Done(result) => {
            // The limits are taken only from a descriptor that is valid as a whole; an invalid one leaves the earlier limits in place.
            let checked = service::describe(&result).map_err(code)?;
            if let Ok(mut held) = described.0.lock() { *held = Some(checked.limits); }
            // Best effort: a window that cannot keep its preference still shows the status it read.
            if let Some(preferences) = preferences { let _ = discover::write_last(&preferences, &folder); }
            // The installation's configured language rides along, so the window speaks it from here on.
            let mut status: serde_json::Value = serde_json::from_str(&checked.status()).map_err(|_| code(service::ServiceError::InvalidAnswer))?;
            status["language"] = discover::installation_language(std::ffi::OsStr::new("deckent"), &folder, discover::PATHS_TIMEOUT).map_or(serde_json::Value::Null, serde_json::Value::from);
            Ok(status.to_string())
        }
    }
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
