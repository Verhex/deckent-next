pub mod discover;
pub mod service;
mod stream;
mod cards;
mod files;
mod work;
mod run_list;
mod observation;
mod operation;
use serde_json::{json, Value};
use service::{Answer, Limits, ServiceError};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::Manager;

struct Installation {
    folder: PathBuf,
    endpoint: String,
    /// The global folder the CLI named for this window, sent as it came; the service judges it.
    global_folder: Value,
    socket: service::SocketId,
    limits: Limits,
    language: Option<String>,
    status: Value,
}

fn code(error: ServiceError) -> String {
    error.code().to_owned()
}

// The renderer echoes an opaque handle, never a socket path or a routing
// instruction. Only an explicit projects lookup can bind a new instance.
struct Selection {
    location: Arc<Installation>,
    project: Value,
    handle: String,
}

fn changed() -> String {
    code(ServiceError::ProjectChanged)
}

impl Installation {
    fn same_project(&self, other: &Self) -> bool {
        self.folder == other.folder && self.endpoint == other.endpoint
    }

    fn same_service(&self, other: &Self) -> bool {
        self.same_project(other) && self.socket == other.socket
            && self.status["instanceId"] == other.status["instanceId"]
    }
}

#[derive(Default)]
struct Cache {
    discovered: Mutex<Option<Arc<Installation>>>,
    selected: Mutex<Option<Selection>>,
}
impl Cache {
    fn load(
        &self,
        fresh: bool,
        lookup: impl FnOnce() -> Result<Installation, String>,
    ) -> Result<Arc<Installation>, String> {
        let mut lock = self.discovered.lock().map_err(|_| code(ServiceError::Transport))?;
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
            // An explicit reconnect asks for the project named on the button.
            // Only initial / background discovery considers other folders.
            let selected = if fresh {
                self.selected.lock().map_err(|_| code(ServiceError::Transport))?
                    .as_ref().map(|shown| shown.location.folder.clone())
            } else { None };
            let folders = match selected {
                Some(folder) => vec![folder],
                None => discover::folders(std::env::current_dir().ok(), last),
            };
            let program = std::ffi::OsStr::new("deckent");
            let ask = |path: &str| {
                let endpoint = service::endpoint_from(path)?;
                let socket = service::socket_id(&endpoint)?;
                let response = service::describe_at(&endpoint, Limits::BOOTSTRAP)?;
                if socket != service::socket_id(&endpoint)? { return Err(ServiceError::Transport); }
                Ok((endpoint, socket, response))
            };
            let ((endpoint, socket, response), folder, global_folder) =
                discover::find(program, &folders, discover::PATHS_TIMEOUT, ask).map_err(code)?;
            let checked = match response {
                Answer::Refused(reason) => return Err(reason),
                Answer::Done(result) => service::describe(&result).map_err(code)?,
            };
            let language = discover::installation_language(program, &folder, discover::PATHS_TIMEOUT);
            let mut status: Value =
                serde_json::from_str(&checked.status()).map_err(|_| code(ServiceError::InvalidAnswer))?;
            status["discovery"] = json!(service::request_id());
            status["language"] = json!(language);
            Ok(Installation {
                folder,
                endpoint,
                global_folder,
                socket,
                language,
                status,
                limits: checked.limits,
            })
        })
    }

    fn select(&self, location: &Arc<Installation>, project: &Value, active: Option<&str>) -> Result<String, String> {
        let mut selected = self.selected.lock().map_err(|_| code(ServiceError::Transport))?;
        if selected.as_ref().is_some_and(|old| {
            !old.location.same_project(location) || old.project["root"] != project["root"]
                || old.project["projectId"] != project["projectId"]
                || (!old.project["scopeId"].is_null() && old.project["scopeId"] != project["scopeId"])
        }) {
            return Err(changed());
        }
        // A model check must not start a second follow while the first holds the subscription.
        if let Some(old) = selected.as_ref() {
            if !old.handle.is_empty() && active == Some(old.handle.as_str())
                && old.location.same_service(location) && old.project == *project {
                return Ok(old.handle.clone());
            }
        }
        let handle = service::request_id();
        *selected = Some(Selection { location: location.clone(), project: project.clone(), handle: handle.clone() });
        Ok(handle)
    }

    fn verify(&self, location: &Installation, binding: &str, scope: &str) -> Result<(), String> {
        let mut selected = self.selected.lock().map_err(|_| code(ServiceError::Transport))?;
        let shown = selected.as_mut().ok_or_else(changed)?;
        if binding.is_empty() || shown.handle != binding || shown.project["scopeId"] != scope {
            return Err(changed());
        }
        if !shown.location.same_service(location) {
            // Once a different service is seen, even a return to the same
            // endpoint requires the person to confirm the project again.
            shown.handle.clear();
            return Err(changed());
        }
        Ok(())
    }

    fn scoped(&self, app: &tauri::AppHandle, binding: &str, scope: &str) -> Result<Arc<Installation>, String> {
        let location = self.get(app, false)?;
        self.verify(&location, binding, scope)?;
        Ok(location)
    }

    fn invalidate(&self, previous: &Arc<Installation>) {
        if let Ok(mut guard) = self.discovered.lock() {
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
                | ServiceError::AppOutdated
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
        let input = service::with_global_folder(operation, input, &self.global_folder);
        service::request(&endpoint, operation, &input.to_string(), self.limits, Some(self.socket))
    }
}

#[tauri::command(async)]
fn describe_service(app: tauri::AppHandle, cache: tauri::State<'_, Cache>) -> Result<String, String> {
    Ok(cache.get(&app, true)?.status.to_string())
}

/// Readable roots are for display only. The renderer cannot select the endpoint.
#[tauri::command(async)]
fn projects(app: tauri::AppHandle, cache: tauri::State<'_, Cache>, discovery: String,
    check_model: bool, active_binding: Option<String>) -> Result<Value, String> {
    let location = cache.get(&app, false)?;
    if location.status["discovery"] != discovery { return Err(changed()); }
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
        let root = row["root"].as_str().filter(|s| s.starts_with('/') && !s.chars().any(char::is_control)).ok_or_else(invalid)?;
        if !name.is_empty() && std::path::Path::new(root).file_name().and_then(|n| n.to_str()) != Some(name) {
            return Err(invalid());
        }
        let project = match row.get("projectId") {
            Some(Value::Null) => None,
            Some(value) => Some(service::identity(value).ok_or_else(invalid)?),
            None => return Err(invalid()),
        };
        let current = row["current"].as_bool().ok_or_else(invalid)?;
        let scope = match row.get("scopeId") {
            Some(Value::Null) => None,
            Some(value) => Some(service::identity(value).ok_or_else(invalid)?),
            None => return Err(invalid()),
        };
        if !current && (scope.is_none() || project.is_none()) { return Err(invalid()); }
        rows.push(json!({"name":if name.is_empty() {root} else {name},"current":current,
            "scopeId":scope,"root":root,"projectId":project}));
    }
    if rows.iter().filter(|row| row["current"] == true).count() != 1 { return Err(invalid()); }
    let hidden = service::count(&result["hidden"]).ok_or_else(invalid)?;
    let current = rows.iter().find(|row| row["current"] == true).ok_or_else(invalid)?;
    let binding = cache.select(&location, current, active_binding.as_deref())?;
    // Background rediscovery must not replace the person's last project.
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = discover::write_last(&dir, &location.folder);
    }
    let ready = current["scopeId"].as_str().filter(|_| check_model)
        .and_then(|scope| discover::chat_ready(std::ffi::OsStr::new("deckent"), &location.folder, scope));
    Ok(json!({"projects":rows,"hidden":hidden,"binding":binding,"modelReady":ready}))
}

/// The chat models this scope may use now, read through the installed `deckent`: the service's desktop list has no model read.
#[tauri::command(async)]
fn chat_models(app: tauri::AppHandle, cache: tauri::State<'_, Cache>, binding: String, scope_id: String, list: bool) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
    discover::chat_models(std::ffi::OsStr::new("deckent"), &location.folder, &scope_id, list).map_err(code)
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
                global_folder: Value::Null,
                socket: (0,0,0,0),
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

        let site = |folder: &str, endpoint: &str, instance: &str| Arc::new(Installation {
            folder: folder.into(), endpoint: endpoint.into(), status: json!({"instanceId":instance}),
            ..load().unwrap()
        });
        let shown = site("B","b","one");
        let project = json!({"root":"B","scopeId":"s","projectId":"p"});
        let other = site("A","a","two");
        let restarted = site("B","b","two");
        for stale in [&other, &site("A","b","one"), &site("B","a","one"), &restarted] {
            let binding = cache.select(&shown, &project, None).unwrap();
            assert_eq!(cache.verify(stale, &binding, "s"), Err("DESKTOP_PROJECT_CHANGED".into()));
            assert!(cache.verify(&shown, &binding, "s").is_err());
        }
        let binding = cache.select(&shown, &project, None).unwrap();
        assert!(cache.select(&other, &project, Some(&binding)).is_err());
        assert!(cache.select(&shown, &json!({"root":"A","scopeId":"s"}), Some(&binding)).is_err());
        assert!(cache.verify(&shown, &binding, "other").is_err());
        assert!(cache.verify(&shown, "", "s").is_err());
        assert!(cache.verify(&site("B","b","one"), &binding, "s").is_ok());
        assert_eq!(cache.select(&site("B","b","one"), &project, Some(&binding)).unwrap(), binding);
        let renewed = cache.select(&shown, &project, None).unwrap();
        assert_ne!(binding, renewed);
        let fresh = cache.select(&restarted, &project, Some(&renewed)).unwrap();
        assert_ne!(fresh, renewed);
        assert!(cache.verify(&restarted, &binding, "s").is_err());
        assert!(cache.verify(&restarted, &fresh, "s").is_ok());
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
            cards::approval_card,
            cards::approvals,
            work::inventory,
            operation::operation_detail,
            work::run_view,
            work::cancel_run,
            run_list::run_list,
            work::workers,
            stream::chat_turn,
            stream::cancel_turn,
            stream::steer_turn,
            files::find_files,
            files::check_file,
            chat_models,
            stream::follow,
            stream::acknowledge
        ])
        .run(tauri::generate_context!())
        .expect("deckent Desktop could not start its window");
}
