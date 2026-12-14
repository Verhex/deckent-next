pub mod discover;
pub mod service;
mod stream;
use serde_json::{json, Value};
use service::{Answer, Limits, ServiceError};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::Manager;

struct Installation {
    folder: PathBuf,
    endpoint: String,
    limits: Limits,
    language: Option<String>,
    status: Value,
}

fn code(error: ServiceError) -> String {
    error.code().to_owned()
}

#[derive(Default)]
struct Cache(Mutex<Option<Arc<Installation>>>);
impl Cache {
    fn load(
        &self,
        fresh: bool,
        lookup: impl FnOnce() -> Result<Installation, String>,
    ) -> Result<Arc<Installation>, String> {
        let mut lock = self.0.lock().map_err(|_| code(ServiceError::Transport))?;
        if fresh {
            *lock = None;
        }
        if let Some(current) = lock.as_ref() {
            return Ok(current.clone());
        }
        let installation = Arc::new(lookup()?);
        *lock = Some(installation.clone());
        Ok(installation)
    }

    fn get(&self, app: &tauri::AppHandle, fresh: bool) -> Result<Arc<Installation>, String> {
        self.load(fresh, || {
            let preferences = app.path().app_config_dir().ok();
            let last = preferences.as_deref().and_then(discover::read_last);
            let folders = discover::folders(std::env::current_dir().ok(), last);
            let program = std::ffi::OsStr::new("deckent");
            let ask = |path: &str| {
                let endpoint = service::endpoint_from(path)?;
                let response = service::describe_at(&endpoint, Limits::BOOTSTRAP)?;
                Ok((endpoint, response))
            };
            let ((endpoint, response), folder) =
                discover::find(program, &folders, discover::PATHS_TIMEOUT, ask).map_err(code)?;
            let checked = match response {
                Answer::Refused(reason) => return Err(reason),
                Answer::Done(result) => service::describe(&result).map_err(code)?,
            };
            if let Some(dir) = preferences {
                let _ = discover::write_last(&dir, &folder);
            }
            let language = discover::installation_language(program, &folder, discover::PATHS_TIMEOUT);
            let mut status: Value =
                serde_json::from_str(&checked.status()).map_err(|_| code(ServiceError::InvalidAnswer))?;
            status["language"] = json!(language);
            Ok(Installation {
                folder,
                endpoint,
                language,
                status,
                limits: checked.limits,
            })
        })
    }

    fn invalidate(&self, previous: &Arc<Installation>) {
        if let Ok(mut guard) = self.0.lock() {
            if guard.as_ref().is_some_and(|current| Arc::ptr_eq(current, previous)) {
                *guard = None;
            }
        }
    }

    // Rediscover for the next action. Never replay a possibly effective request.
    fn check<T>(
        &self,
        app: &tauri::AppHandle,
        current: &Arc<Installation>,
        answer: Result<T, ServiceError>,
    ) -> Result<T, String> {
        if matches!(
            answer,
            Err(ServiceError::Absent
                | ServiceError::Transport
                | ServiceError::VersionMismatch
                | ServiceError::UnsafeEndpoint
                | ServiceError::Unanswered
                | ServiceError::TurnUnknown)
        ) {
            self.invalidate(current);
            let _ = self.get(app, false);
        }
        answer.map_err(code)
    }
}
impl Installation {
    fn ask(&self, operation: &str, input: Value) -> Result<Answer, ServiceError> {
        let endpoint = service::endpoint_from(&self.endpoint)?;
        service::request(&endpoint, operation, &input.to_string(), self.limits)
    }
}

#[tauri::command(async)]
fn describe_service(app: tauri::AppHandle, cache: tauri::State<'_, Cache>) -> Result<String, String> {
    Ok(cache.get(&app, true)?.status.to_string())
}

/// Use the service's current scope. Project roots stay in Rust.
#[tauri::command(async)]
fn projects(app: tauri::AppHandle, cache: tauri::State<'_, Cache>) -> Result<Value, String> {
    let location = cache.get(&app, false)?;
    let result = match cache.check(&app, &location, location.ask("listProjects", json!({})))? {
        Answer::Done(value) => value,
        Answer::Refused(reason) => return Err(reason),
    };
    let invalid = || code(ServiceError::InvalidAnswer);
    if result["schemaVersion"] != 1 {
        return Err(invalid());
    }
    let mut rows = vec![];
    for row in result["projects"].as_array().ok_or_else(invalid)? {
        let name = row["name"].as_str().ok_or_else(invalid)?;
        let current = row["current"].as_bool().ok_or_else(invalid)?;
        let scope = match row.get("scopeId") {
            Some(Value::Null) => None,
            Some(value) => Some(service::identity(value).ok_or_else(invalid)?),
            None => return Err(invalid()),
        };
        rows.push(json!({"name":name,"current":current,"scopeId":scope}));
    }
    Ok(Value::Array(rows))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn concurrent_misses_share_one_discovery_even_after_a_late_failure() {
        let cache = Cache::default();
        let load = || {
            Ok(Installation {
                endpoint: String::new(),
                folder: PathBuf::new(),
                language: None,
                status: Value::Null,
                limits: Limits::BOOTSTRAP,
            })
        };
        let first = cache.load(false, load).unwrap();
        cache.load(false, || panic!("cache miss")).unwrap();
        cache.invalidate(&first);
        let calls = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    cache.invalidate(&first);
                    cache
                        .load(false, || {
                            calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                            load()
                        })
                        .unwrap();
                });
            }
        });
        assert_eq!(calls.into_inner(), 1);
        cache.load(true, load).unwrap();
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
        .manage(Cache::default())
        .manage(stream::Streams::default())
        .invoke_handler(tauri::generate_handler![
            describe_service,
            projects,
            stream::chat_turn,
            stream::cancel_turn,
            stream::follow,
            stream::acknowledge
        ])
        .run(tauri::generate_context!())
        .expect("deckent Desktop could not start its window");
}
