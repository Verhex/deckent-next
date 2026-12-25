//! Finding this person's runtime service without a launcher variable: the `deckent` on PATH answers `paths --json` in a folder, and
//! its `runtimeEndpoint` (the CLI's own resolver) is then checked like any endpoint before anything is sent.
//! Folder order: the folder the window was started in, then the last folder whose service answered (a 0600 preference file). A folder
//! whose installation has no service listening is passed over, so `deckent init`'s user-level configuration in the home folder (which
//! makes the home folder an installation too) does not hide the last project's running service.

use std::ffi::OsStr;
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{atomic::{AtomicUsize, Ordering}, Mutex};
use std::time::{Duration, Instant};
use serde_json::{json, Value};
use crate::service::{self, ServiceError};

/// `paths --json` is a few kilobytes; more than this is not that answer.
const ANSWER_MAX: u64 = 1 << 20;
/// The CLI answers `paths` in well under a second; past this the answer is treated as unreadable and the child is stopped.
pub const PATHS_TIMEOUT: Duration = Duration::from_secs(10);
/// Each model costs one CLI read; a longer list is refused rather than cut silently.
const MODELS_MAX: usize = 64;
const PREFERENCE: &str = "last-project";

/// One `<program> paths --json` in `folder`: the endpoint this installation's service uses and the global folder
/// the CLI writes to (its own resolver's answer, passed on unread), `None` when the folder has no installation,
/// or a typed failure. The CLI resolves a layout (and so a socket name) for any folder; an installation exists only when the bootstrap
/// configuration it names is a file. The answer stays in Rust.
pub fn runtime_endpoint(program: &OsStr, folder: &Path, timeout: Duration) -> Result<Option<(String, Value)>, ServiceError> {
    let invalid = ServiceError::DeckentAnswerInvalid;
    let answer = run_json(program, folder, &["paths", "--json"], timeout)?;
    let members = answer.as_object().ok_or(ServiceError::DeckentAnswerInvalid)?;
    let config = members.get("bootstrapConfigPath").and_then(Value::as_str).filter(|path| path.starts_with('/')).ok_or(ServiceError::DeckentAnswerInvalid)?;
    // A layout answer without either field comes from a deckent older than this window.
    let endpoint = match members.get("runtimeEndpoint") {
        None => return Err(ServiceError::VersionMismatch),
        Some(Value::Null) => None,
        Some(Value::String(endpoint)) if !endpoint.is_empty() => Some(endpoint.clone()),
        Some(_) => return Err(invalid),
    };
    let global_folder = members.get("globalFolder").ok_or(ServiceError::VersionMismatch)?.clone();
    match (endpoint, Path::new(config).is_file()) {
        (_, false) => Ok(None),
        (Some(endpoint), true) => Ok(Some((endpoint, global_folder))),
        // An installation whose socket the CLI cannot name: its configuration is not readable, which `deckent init` would not fix.
        (None, true) => Err(invalid),
    }
}

/// The installation's configured language (`deckent config get language --json`, the project layer over the installation's), when it is
/// a two-letter code; anything else (unset, an error, another shape) leaves the window's own language in place.
pub fn installation_language(program: &OsStr, folder: &Path, timeout: Duration) -> Option<String> {
    let answer = run_json(program, folder, &["config", "get", "language", "--json"], timeout).ok()?;
    answer.as_str().filter(|code| code.len() == 2 && code.bytes().all(|byte| byte.is_ascii_lowercase())).map(str::to_string)
}

/// Only a Retry after a model refusal asks for the scoped chat plan. Never send the turn again.
pub fn chat_ready(program: &OsStr, folder: &Path, scope: &str) -> Option<bool> {
    let plan = run_json(program, folder, &["terminal", "chat-plan", "--scope", scope, "--json"], PATHS_TIMEOUT).ok()?;
    if plan["schemaVersion"] != 1 { return None; }
    match plan["status"].as_str()? {
        "ready" if service::identity(&plan["reference"]["modelId"]).is_some()
            && service::identity(&plan["reference"]["providerId"]).is_some() => Some(true),
        "not-configured" | "model-not-declared" => Some(false),
        _ => None,
    }
}

/// The declared chat models active in `scope`, with the one a turn uses when none is chosen. Activation is read per model because
/// `deckent models` names only what is declared; without `list` only the current model is named and no activation is read; a model whose activation cannot be read is left out and the list says it is partial.
pub fn chat_models(program: &OsStr, folder: &Path, scope: &str, list: bool) -> Result<Value, ServiceError> {
    let invalid = || ServiceError::DeckentAnswerInvalid;
    let declared = run_json(program, folder, &["models", "--json"], PATHS_TIMEOUT)?;
    let plan = run_json(program, folder, &["terminal", "chat-plan", "--scope", scope, "--json"], PATHS_TIMEOUT)?;
    let current = crate::files::reference(&plan["reference"]);
    let mut models = vec![];
    if declared["status"] == "declared" {
        for provider in declared["catalog"]["providers"].as_array().ok_or_else(invalid)? {
            for model in provider["models"].as_array().ok_or_else(invalid)? {
                let reference = crate::files::reference(&json!({"providerId":provider["id"],"providerVersion":provider["version"],
                    "modelId":model["id"],"modelVersion":model["version"]})).ok_or_else(invalid)?;
                let name = service::identity(&model["nativeId"]).ok_or_else(invalid)?;
                // The CLI's own test for its thinking switch (`reasoningOffSupported`).
                let thinking = model["protocols"].as_array().ok_or_else(invalid)?.iter().any(|protocol| protocol["capabilities"].as_array()
                    .is_some_and(|rows| rows.iter().any(|row| row["id"] == "chat-template-enable-thinking" && row["version"] == 1 && row["state"] == "supported")));
                let row = json!({"reference":reference,"name":name,"provider":provider["id"],"thinking":thinking});
                models.push((reference, row));
            }
        }
    }
    if !list {
        let rows: Vec<Value> = models.into_iter().filter(|(reference, _)| Some(reference) == current.as_ref()).map(|(_, row)| row).collect();
        return Ok(json!({"current":current,"models":rows,"partial":false}));
    }
    if models.len() > MODELS_MAX { return Err(invalid()); }
    let active = |reference: &Value| -> Option<bool> {
        let version = |key: &str| reference[key].as_u64().map(|value| value.to_string());
        let answer = run_json(program, folder, &["models", "activation", "--scope", scope,
            "--provider", reference["providerId"].as_str()?, "--provider-version", &version("providerVersion")?,
            "--model", reference["modelId"].as_str()?, "--model-version", &version("modelVersion")?, "--json"], PATHS_TIMEOUT).ok()?;
        (answer["reference"] == *reference && answer["scopeId"] == scope).then(|| answer["activation"]["state"] == "active")
    };
    let next = AtomicUsize::new(0);
    let states = Mutex::new(vec![None; models.len()]);
    std::thread::scope(|threads| for _ in 0..4.min(models.len()) {
        threads.spawn(|| loop {
            let at = next.fetch_add(1, Ordering::Relaxed);
            let Some((reference, _)) = models.get(at) else { break };
            let state = active(reference);
            if let Ok(mut states) = states.lock() { states[at] = state; }
        });
    });
    let states = states.into_inner().map_err(|_| invalid())?;
    let partial = states.iter().any(Option::is_none);
    let rows: Vec<Value> = models.into_iter().zip(states).filter(|(_, state)| *state == Some(true)).map(|((_, row), _)| row).collect();
    Ok(json!({"current":current,"models":rows,"partial":partial}))
}

/// One `<program> <args>` in `folder`, bounded in time and size; its standard output must be one JSON value and its exit a success.
/// The child leads its own process group: at the deadline the whole group is stopped, so a process it left holding the output open
/// cannot keep the window waiting. Exit 127 is the shell's "command not found": the `deckent` script's interpreter is not on PATH.
fn run_json(program: &OsStr, folder: &Path, args: &[&str], timeout: Duration) -> Result<Value, ServiceError> {
    let mut child = Command::new(program).args(args).current_dir(folder).process_group(0)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
        .map_err(|error| if error.kind() == std::io::ErrorKind::NotFound { ServiceError::DeckentMissing } else { ServiceError::DeckentAnswerInvalid })?;
    let Some(stdout) = child.stdout.take() else { stop(&mut child); return Err(ServiceError::DeckentAnswerInvalid) };
    let (sender, read) = std::sync::mpsc::channel();
    std::thread::spawn(move || { let mut text = Vec::new(); let _ = sender.send(stdout.take(ANSWER_MAX + 1).read_to_end(&mut text).map(|_| text)); });
    let deadline = Instant::now() + timeout;
    let Ok(Ok(text)) = read.recv_timeout(deadline.saturating_duration_since(Instant::now())) else { stop(&mut child); return Err(ServiceError::DeckentAnswerInvalid) };
    // The output is closed; the exit is awaited under the same deadline.
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => { stop(&mut child); return Err(ServiceError::DeckentAnswerInvalid); }
        }
    };
    if status.code() == Some(127) { return Err(ServiceError::NodeMissing); }
    if !status.success() || text.len() as u64 > ANSWER_MAX { return Err(ServiceError::DeckentAnswerInvalid); }
    serde_json::from_slice(&text).map_err(|_| ServiceError::DeckentAnswerInvalid)
}

/// Stops the child's whole process group, then reaps the child. The group is signalled before the child (its leader) is reaped, so its
/// id cannot have been reused.
fn stop(child: &mut Child) {
    if let Ok(group) = libc::pid_t::try_from(child.id()) {
        // SAFETY: kill(2) takes integer arguments only; `-group` names the process group this child leads since its spawn.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    let _ = child.wait();
}

/// The folders to ask, in order, without repeats.
pub fn folders(started_in: Option<PathBuf>, last: Option<PathBuf>) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = started_in.into_iter().collect();
    if let Some(last) = last { if !folders.contains(&last) { folders.push(last); } }
    folders
}

/// The first folder whose service answers `ask` (with a result or a typed failure), that folder and its global folder. A folder without an installation, or
/// whose installation has no service listening (`Absent`), moves on to the next; a folder that no longer exists (a removed last project)
/// is skipped. When no folder answers, the band is that of the first folder with an installation (its service is not running), else
/// `InstallationMissing`. `DeckentMissing`, `NodeMissing`, a version mismatch or an unreadable answer stop the search at once.
pub fn find<T>(program: &OsStr, folders: &[PathBuf], timeout: Duration, mut ask: impl FnMut(&str) -> Result<T, ServiceError>) -> Result<(T, PathBuf, Value), ServiceError> {
    let mut band = ServiceError::InstallationMissing;
    for folder in folders.iter().filter(|folder| folder.is_dir()) {
        let Some((endpoint, global_folder)) = runtime_endpoint(program, folder, timeout)? else { continue };
        match ask(&endpoint) {
            Err(ServiceError::Absent) => band = ServiceError::Absent,
            outcome => return outcome.map(|value| (value, folder.clone(), global_folder)),
        }
    }
    Err(band)
}

/// The preference folder, opened without following a link and only when it is a 0700 folder of this user. Reads and writes go through
/// the opened folder (`/proc/self/fd/<n>/…`), so a folder replaced by a link after this check is never followed.
fn private_folder(directory: &Path) -> std::io::Result<(std::fs::File, PathBuf)> {
    let uid = std::fs::metadata("/proc/self")?.uid();
    let folder = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW).open(directory)?;
    let meta = folder.metadata()?;
    if !(meta.is_dir() && meta.uid() == uid && meta.permissions().mode() & 0o777 == 0o700) { return Err(std::io::ErrorKind::PermissionDenied.into()); }
    let through = PathBuf::from(format!("/proc/self/fd/{}", folder.as_raw_fd()));
    Ok((folder, through))
}

/// The last folder whose service answered, only from a regular 0600 file of this user in a 0700 folder of this user (neither a link);
/// anything else is ignored (never trusted, never repaired).
pub fn read_last(directory: &Path) -> Option<PathBuf> {
    let uid = std::fs::metadata("/proc/self").ok()?.uid();
    let (_folder, through) = private_folder(directory).ok()?;
    // Non-blocking: a FIFO in its place is opened at once (and refused below), never waited on.
    let file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(through.join(PREFERENCE)).ok()?;
    let meta = file.metadata().ok()?;
    if !(meta.is_file() && meta.uid() == uid && meta.permissions().mode() & 0o777 == 0o600) { return None; }
    let mut text = String::new();
    file.take(4096).read_to_string(&mut text).ok()?;
    let folder = PathBuf::from(text.trim_end_matches('\n'));
    (folder.is_absolute() && !text.is_empty()).then_some(folder)
}

/// Records the folder whose service answered. The preference folder is created 0700 when missing; an existing one must be this user's
/// 0700 folder and not a link, or nothing is written and the preference there stays as it was. The file is written 0600 beside the
/// preference inside the opened folder and renamed into place.
pub fn write_last(directory: &Path, folder: &Path) -> std::io::Result<()> {
    let text = folder.to_str().filter(|text| !text.contains('\n')).ok_or(std::io::ErrorKind::InvalidInput)?;
    if let Some(parent) = directory.parent() { std::fs::create_dir_all(parent)?; }
    if let Err(error) = std::fs::DirBuilder::new().mode(0o700).create(directory) {
        if error.kind() != std::io::ErrorKind::AlreadyExists { return Err(error); }
    }
    let (_folder, through) = private_folder(directory)?;
    let staged = through.join(format!(".{PREFERENCE}.{}", std::process::id()));
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&staged)?;
    file.write_all(format!("{text}\n").as_bytes()).and_then(|()| file.sync_all())
        .and_then(|()| std::fs::rename(&staged, through.join(PREFERENCE)))
        .inspect_err(|_| { let _ = std::fs::remove_file(&staged); })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in `deckent` for one answer: a shell script in its own temporary folder.
    fn program(name: &str, body: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("dk-desktop-discover-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("deckent");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        path
    }

    #[test]
    fn reads_the_endpoint_the_cli_resolves_and_names_every_other_answer() {
        let here = std::env::temp_dir();
        let ask = |name: &str, body: &str| runtime_endpoint(program(name, body).as_os_str(), &here, PATHS_TIMEOUT);
        assert_eq!(ask("ok", r#"echo '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":"/tmp/dk-1-x/s"}'"#), Ok(Some(("/tmp/dk-1-x/s".into(), Value::Null))));
        // An installation (its configuration is a file) whose socket the CLI cannot name is unreadable, not missing.
        assert_eq!(ask("none", r#"echo '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":null}'"#), Err(ServiceError::DeckentAnswerInvalid));
        assert_eq!(ask("none-uninstalled", r#"echo '{"bootstrapConfigPath":"/nonexistent/config.json","globalFolder":null,"runtimeEndpoint":null}'"#), Ok(None));
        let language = |name: &str, body: &str| installation_language(program(name, body).as_os_str(), &here, PATHS_TIMEOUT);
        assert_eq!(language("tr", r#"[ "$*" = "config get language --json" ] && echo '"tr"'"#), Some("tr".into()));
        for (name, body) in [("unset", "echo null"), ("upper", r#"echo '"TR"'"#), ("long", r#"echo '"tr-TR"'"#), ("failed", "exit 1")] {
            assert_eq!(language(name, body), None, "{name}");
        }
        let chat = |body: &str| chat_ready(program("chat", body).as_os_str(), &here, "project");
        assert_eq!(chat(r#"[ "$*" = "terminal chat-plan --scope project --json" ] && echo '{"schemaVersion":1,"status":"ready","reference":{"modelId":"m","providerId":"p"}}'"#), Some(true));
        for status in ["not-configured", "model-not-declared"] {
            assert_eq!(chat(&format!(r#"echo '{{"schemaVersion":1,"status":"{status}"}}'"#)), Some(false));
        }
        for body in ["exit 1", "echo null", r#"echo '{"schemaVersion":1,"status":"ready"}'"#] {
            assert_eq!(chat(body), None);
        }
        let models = |body: &str| chat_models(program("models", body).as_os_str(), &here, "s", true);
        let cli = r#"case "$*" in
            "models --json") echo '{"status":"declared","catalog":{"providers":[{"id":"p","version":1,"models":[
              {"id":"on","version":1,"nativeId":"On","protocols":[{"capabilities":[{"id":"chat-template-enable-thinking","version":1,"state":"supported"}]}]},
              {"id":"off","version":1,"nativeId":"Off","protocols":[]},{"id":"lost","version":1,"nativeId":"Lost","protocols":[]}]}]}}';;
            "terminal chat-plan --scope s --json") echo '{"reference":{"providerId":"p","providerVersion":1,"modelId":"on","modelVersion":1}}';;
            *"--model lost "*) exit 1;;
            *"--model on "*) echo '{"scopeId":"s","reference":{"providerId":"p","providerVersion":1,"modelId":"on","modelVersion":1},"activation":{"state":"active"}}';;
            *) echo '{"scopeId":"s","reference":{"providerId":"p","providerVersion":1,"modelId":"off","modelVersion":1},"activation":null}';; esac"#;
        let list = models(cli).unwrap();
        assert_eq!((list["models"].as_array().unwrap().len(), list["partial"].as_bool()), (1, Some(true)));
        assert_eq!((list["models"][0]["name"].as_str(), list["models"][0]["thinking"].as_bool()), (Some("On"), Some(true)));
        assert_eq!(list["current"], list["models"][0]["reference"]);
        let one = chat_models(program("models-one", cli).as_os_str(), &here, "s", false).unwrap();
        assert_eq!((one["models"].as_array().unwrap().len(), one["partial"].as_bool()), (1, Some(false)));
        assert!(models("exit 1").is_err());
        assert_eq!(ask("old", r#"echo '{"bootstrapConfigPath":"/proc/self/status"}'"#), Err(ServiceError::VersionMismatch));
        assert_eq!(ask("no-global", r#"echo '{"bootstrapConfigPath":"/proc/self/status","runtimeEndpoint":"/tmp/dk-1-x/s"}'"#), Err(ServiceError::VersionMismatch));
        assert_eq!(ask("global", r#"echo '{"bootstrapConfigPath":"/proc/self/status","runtimeEndpoint":"/s","globalFolder":{"path":"/g","file":"1:2"}}'"#),
            Ok(Some(("/s".into(), serde_json::json!({"path":"/g","file":"1:2"})))));
        // A folder the CLI gives a layout but no installation (its bootstrap configuration is not a file): no installation here.
        assert_eq!(ask("uninstalled", r#"echo '{"bootstrapConfigPath":"/nonexistent/.deckent/config.json","globalFolder":null,"runtimeEndpoint":"/tmp/dk-1-x/s"}'"#), Ok(None));
        // The folder is the child's working folder.
        assert_eq!(ask("cwd", r#"printf '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":"%s/s"}' "$PWD""#), Ok(Some((format!("{}/s", here.display()), Value::Null))));
        for (name, body) in [("exit", r#"echo '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":"/s"}'; exit 78"#), ("text", "echo not json"), ("empty", "true"),
            ("number", r#"echo '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":1}'"#), ("blank", r#"echo '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":""}'"#),
            ("array", "echo '[]'"), ("noconfig", r#"echo '{"globalFolder":null,"runtimeEndpoint":"/s"}'"#), ("relative", r#"echo '{"bootstrapConfigPath":"c.json","globalFolder":null,"runtimeEndpoint":"/s"}'"#), ("large", "head -c 1048577 /dev/zero | tr '\\0' ' '")] {
            assert_eq!(ask(name, body), Err(ServiceError::DeckentAnswerInvalid), "{name}");
        }
        let missing = std::env::temp_dir().join(format!("dk-desktop-discover-{}-absent/deckent", std::process::id()));
        assert_eq!(runtime_endpoint(missing.as_os_str(), &here, PATHS_TIMEOUT), Err(ServiceError::DeckentMissing));
        // A child that never answers is stopped at the deadline.
        let started = Instant::now();
        assert_eq!(runtime_endpoint(program("hang", "exec sleep 30").as_os_str(), &here, Duration::from_millis(200)), Err(ServiceError::DeckentAnswerInvalid));
        assert!(started.elapsed() < Duration::from_secs(5));
        // A child that exits but leaves a process holding its output open is stopped with its group at the deadline.
        let started = Instant::now();
        let lingering = program("lingering", r#"sleep 30 & echo '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":"/tmp/dk-1-x/s"}'"#);
        assert_eq!(runtime_endpoint(lingering.as_os_str(), &here, Duration::from_millis(200)), Err(ServiceError::DeckentAnswerInvalid));
        assert!(started.elapsed() < Duration::from_secs(5));
        // A `deckent` whose interpreter is not on PATH (`#!/usr/bin/env node` without node): the shell's exit 127.
        assert_eq!(runtime_endpoint(program("no-node", "exec /usr/bin/env dk-desktop-absent-interpreter").as_os_str(), &here, PATHS_TIMEOUT), Err(ServiceError::NodeMissing));
        // Folder order: the start folder, then the last project. A folder without an installation, or whose service is not listening (the
        // home folder `deckent init` configured), moves on; with none answering, the first installation's band, else no installation.
        let by_folder = program("folders", r#"case "$PWD" in *-[ab]) printf '{"bootstrapConfigPath":"/proc/self/status","globalFolder":null,"runtimeEndpoint":"/tmp/%s/s"}' "${PWD##*-}";; *) echo '{"bootstrapConfigPath":"/nonexistent/config.json","globalFolder":null,"runtimeEndpoint":"/tmp/c/s"}';; esac"#);
        let [a, b, c] = ["a", "b", "c"].map(|name| here.join(format!("dk-desktop-discover-{}-{name}", std::process::id())));
        for folder in [&a, &b, &c] { std::fs::create_dir_all(folder).unwrap(); }
        assert_eq!(folders(Some(a.clone()), Some(a.clone())), vec![a.clone()]);
        let b_answers = |endpoint: &str| if endpoint == "/tmp/b/s" { Ok(endpoint.to_string()) } else { Err(ServiceError::Absent) };
        let none_answers = |_: &str| -> Result<String, ServiceError> { Err(ServiceError::Absent) };
        let find_in = |started: &Path, last: Option<&Path>, ask: &dyn Fn(&str) -> Result<String, ServiceError>| find(by_folder.as_os_str(), &folders(Some(started.into()), last.map(Into::into)), PATHS_TIMEOUT, ask);
        assert_eq!(find_in(&a, Some(&b), &b_answers), Ok(("/tmp/b/s".into(), b.clone(), Value::Null)));
        assert_eq!(find_in(&c, Some(&b), &b_answers), Ok(("/tmp/b/s".into(), b.clone(), Value::Null)));
        assert_eq!(find_in(&a, Some(&b), &none_answers), Err(ServiceError::Absent));
        assert_eq!(find_in(&c, Some(&a), &none_answers), Err(ServiceError::Absent));
        assert_eq!(find_in(&c, None, &none_answers), Err(ServiceError::InstallationMissing));
        // A service that answers with a failure ends the search there: the last project is not asked.
        assert_eq!(find_in(&a, Some(&b), &|_| Err(ServiceError::Unanswered)), Err(ServiceError::Unanswered));
        let gone = here.join(format!("dk-desktop-discover-{}-gone", std::process::id()));
        assert_eq!(find_in(&gone, Some(&b), &b_answers), Ok(("/tmp/b/s".into(), b.clone(), Value::Null)));
        assert_eq!(find_in(&gone, None, &b_answers), Err(ServiceError::InstallationMissing));
        assert_eq!(find(missing.as_os_str(), &folders(Some(a), Some(b)), PATHS_TIMEOUT, b_answers), Err(ServiceError::DeckentMissing));
    }

    #[test]
    fn keeps_the_last_project_only_in_a_private_file() {
        let directory = std::env::temp_dir().join(format!("dk-desktop-preference-{}", std::process::id()));
        assert_eq!(read_last(&directory), None);
        write_last(&directory, Path::new("/home/someone/project")).unwrap();
        assert_eq!(read_last(&directory), Some(PathBuf::from("/home/someone/project")));
        let file = directory.join(PREFERENCE);
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(&directory).unwrap().permissions().mode() & 0o777, 0o700);
        // Readable by others, or a relative folder: ignored.
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(read_last(&directory), None);
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::write(&file, "relative/project\n").unwrap();
        assert_eq!(read_last(&directory), None);
        assert!(write_last(&directory, Path::new("/a\nb")).is_err());
        // A folder that is not this user's private folder (open to others, or a link to another folder) is never written: the preference
        // there keeps its content, the link's target gets nothing, and nothing is left behind.
        std::fs::write(&file, "/kept\n").unwrap();
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(write_last(&directory, Path::new("/p")).is_err());
        assert_eq!(read_last(&directory), None);
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700)).unwrap();
        let linked = std::env::temp_dir().join(format!("dk-desktop-preference-{}-link", std::process::id()));
        std::os::unix::fs::symlink(&directory, &linked).unwrap();
        assert!(write_last(&linked, Path::new("/p")).is_err());
        assert_eq!(read_last(&linked), None);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "/kept\n");
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        assert_eq!(read_last(&directory), Some(PathBuf::from("/kept")));
        std::fs::remove_file(&linked).unwrap();
        std::fs::remove_file(&file).unwrap();
        std::fs::remove_dir(&directory).unwrap();
    }
}
