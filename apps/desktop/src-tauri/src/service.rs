//! Client of the installed deckent runtime service over its existing Unix socket (protocol v35, `desktop` label).
//! The socket path and every answer stay in Rust: an answer is parsed and checked here, and the renderer only receives checked values.

use std::io::{Read, Write};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 35;
/// The service's closed `desktop` allow list (`RUNTIME_SERVICE_DESKTOP_OPERATIONS`); the service enforces it again.
pub const DESKTOP_OPERATIONS: [&str; 19] = [
    "describeService", "listProjects", "chatTurn", "cancelChatTurn", "steerChatTurn", "listApprovals", "inspectApproval", "inspectRun",
    "inspectInventory", "inspectRunProposal", "inspectWorkers", "followSurfaceEvents", "inspectTargetQueue", "listTargetQueue",
    "findWorkspaceFiles", "attachWorkspaceFile", "requestRunCancellation", "inspectOperation", "listRuns",
];
/// The socket limits a request is read with: the service's configured `service.responseMaxBytes`, `headerTimeoutMs` (connect and send)
/// and `responseTimeoutMs` (each read), as `describeService` reports them in `limits`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits { pub response_max_bytes: u32, pub header_timeout: Duration, pub response_timeout: Duration }
impl Limits {
    // Bound allocation even if the service permits a larger frame.
    pub const LOCAL_MAX_BYTES: u32 = 1_048_576;
    /// Only the first `describeService` (which reports the real limits) is read with this bound: 64 KiB covers a descriptor many times
    /// over, and 10 s is the service's own default header and response timeout; every other request uses the described limits.
    pub const BOOTSTRAP: Limits = Limits { response_max_bytes: 65_536, header_timeout: Duration::from_millis(10_000), response_timeout: Duration::from_millis(10_000) };
}

/// Typed failures; the renderer maps each code to a catalog line.
#[derive(Debug, PartialEq, Eq)]
pub enum ServiceError {
    ProjectChanged,
    TurnUnknown,
    ResponseLimit,
    /// The service could not confirm a dispatched request. Keep the diagnostic code.
    Unconfirmed(String),
    /// No `deckent` command on PATH: nothing can name this person's service.
    DeckentMissing,
    /// The `deckent` on PATH could not start because its interpreter (`node`) is not on PATH (the command exited 127).
    NodeMissing,
    /// Neither the start folder nor the last project resolves an installation.
    InstallationMissing,
    /// `deckent paths --json` did not give a readable answer.
    DeckentAnswerInvalid,
    /// The `deckent` found, or its service, speaks an older version than this window.
    VersionMismatch,
    /// The service speaks a newer version than this window: the app, not the service, is the one to replace.
    AppOutdated,
    UnsafeEndpoint,
    OperationRefused,
    /// Nothing listens at the endpoint (no socket, or a socket no service holds): the service of that installation is not running.
    Absent,
    /// The service closed the connection before a byte of answer: how a service of an older protocol treats this window's envelope.
    Unanswered,
    /// Any other socket fault: a timeout, a short or trailing frame, a full listener queue.
    Transport,
    /// The answer is not a well-formed v35 response to this request (or not a usable result): never shown as status.
    InvalidAnswer,
}
impl ServiceError {
    pub fn uncertain(&self) -> bool {
        matches!(self, Self::Transport | Self::Unanswered | Self::ResponseLimit | Self::InvalidAnswer | Self::Unconfirmed(_))
    }

    pub fn code(&self) -> &str {
        match self {
            ServiceError::Unconfirmed(code) => code,
            ServiceError::ResponseLimit => "RUNTIME_SERVICE_RESPONSE_LIMIT",
            ServiceError::ProjectChanged => "DESKTOP_PROJECT_CHANGED",
            ServiceError::TurnUnknown => "DESKTOP_TURN_UNKNOWN",
            ServiceError::DeckentMissing => "DESKTOP_DECKENT_NOT_FOUND",
            ServiceError::NodeMissing => "DESKTOP_NODE_NOT_FOUND",
            ServiceError::InstallationMissing => "DESKTOP_INSTALLATION_MISSING",
            ServiceError::DeckentAnswerInvalid => "DESKTOP_DECKENT_ANSWER_INVALID",
            ServiceError::VersionMismatch => "DESKTOP_VERSION_MISMATCH",
            ServiceError::AppOutdated => "DESKTOP_APP_OUTDATED",
            ServiceError::UnsafeEndpoint => "LOCAL_RUNTIME_ENDPOINT_UNSAFE",
            ServiceError::OperationRefused => "RUNTIME_SERVICE_CHANNEL_REFUSED",
            // The person's next step is the same for each: start or reach the service.
            ServiceError::Absent | ServiceError::Unanswered | ServiceError::Transport => "LOCAL_RUNTIME_TRANSPORT",
            ServiceError::InvalidAnswer => "DESKTOP_SERVICE_ANSWER_INVALID",
        }
    }
}

/// The endpoint `deckent paths --json` names must have the service's shape `/tmp/dk-<uid>-<64 hex>/s`, a 0700 parent and a socket,
/// both owned by this user; anything else is refused before connecting. A missing folder or socket is a service that is not running.
pub fn endpoint_from(value: &str) -> Result<String, ServiceError> {
    let uid = std::fs::metadata("/proc/self").map_err(|_| ServiceError::UnsafeEndpoint)?.uid();
    let parent = value.strip_suffix("/s").ok_or(ServiceError::UnsafeEndpoint)?;
    let hash = parent.strip_prefix(&format!("/tmp/dk-{uid}-")).ok_or(ServiceError::UnsafeEndpoint)?;
    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
        return Err(ServiceError::UnsafeEndpoint);
    }
    let absent = |error: std::io::Error| if error.kind() == std::io::ErrorKind::NotFound { ServiceError::Absent } else { ServiceError::UnsafeEndpoint };
    let directory = std::fs::symlink_metadata(parent).map_err(absent)?;
    let socket = std::fs::symlink_metadata(value).map_err(absent)?;
    let safe = directory.is_dir() && directory.uid() == uid && directory.permissions().mode() & 0o777 == 0o700
        && socket.file_type().is_socket() && socket.uid() == uid;
    if safe { Ok(value.to_string()) } else { Err(ServiceError::UnsafeEndpoint) }
}

// The path can be reused after a restart. Pin the socket discovered with the descriptor.
pub(crate) type SocketId = (u64, u64, i64, i64);
pub(crate) fn socket_id(endpoint: &str) -> Result<SocketId, ServiceError> {
    let meta = std::fs::symlink_metadata(endpoint).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => ServiceError::Absent,
        _ => ServiceError::Transport,
    })?;
    Ok((meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()))
}

static NEXT: AtomicU64 = AtomicU64::new(0);
pub(crate) fn request_id() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    format!("desktop-{}-{nanos}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Only the intersection of the bounded operations and the desktop allow list.
const BOUNDED: [&str; 14] = ["listProjects", "inspectWorkers", "followSurfaceEvents", "chatTurn", "cancelChatTurn",
    "steerChatTurn", "listApprovals", "inspectApproval", "inspectTargetQueue", "listTargetQueue", "findWorkspaceFiles", "attachWorkspaceFile", "inspectOperation", "listRuns"];

/// v35: the allowed operations that can write global settings or secrets. Their input carries the global folder `deckent paths --json` named
/// for this window, and a service that writes to another one refuses them (`global-folder.ts` classifies every operation).
const GLOBAL_FOLDER: [&str; 2] = ["chatTurn", "steerChatTurn"];
pub(crate) fn with_global_folder(operation: &str, mut input: Value, folder: &Value) -> Value {
    if GLOBAL_FOLDER.contains(&operation) { if let Some(members) = input.as_object_mut() { members.insert("globalFolder".into(), folder.clone()); } }
    input
}

pub fn envelope(operation: &str, input: &str, request_id: &str, max: u32) -> Result<String, ServiceError> {
    if !DESKTOP_OPERATIONS.contains(&operation) { return Err(ServiceError::OperationRefused); }
    if identity(&Value::from(request_id)).is_none() { return Err(ServiceError::OperationRefused); }
    let input: Value = serde_json::from_str(input).map_err(|_| ServiceError::OperationRefused)?;
    let mut frame = serde_json::json!({"schemaVersion":PROTOCOL_VERSION,"requestId":request_id,"operation":operation,"channel":"desktop","input":input});
    if BOUNDED.contains(&operation) {
        // The limit covers the complete UTF-8 response, including the escaped correlation id.
        let empty = serde_json::json!({"schemaVersion":PROTOCOL_VERSION,"requestId":request_id,"ok":true,"result":null});
        let overhead = empty.to_string().len() - "null".len();
        let capacity = (max as usize).checked_sub(overhead).filter(|n| *n > 0).ok_or(ServiceError::ResponseLimit)?;
        frame["delivery"] = serde_json::json!({"maxResultBytes":capacity});
    }
    Ok(frame.to_string())
}

/// A checked answer: the result of a successful request, or the service's typed refusal code.
#[derive(Debug, PartialEq)]
pub enum Answer { Done(Value), Refused(String) }

/// A non-negative JSON integer that a JavaScript number carries exactly.
pub(crate) fn count(value: &Value) -> Option<u64> { value.as_u64().filter(|value| *value <= 9_007_199_254_740_991) }

/// The answer frame must be one v35 response object naming this request: `ok: true` with a `result`, or `ok: false` with a code.
pub fn answer(text: &str, request_id: &str) -> Result<Answer, ServiceError> {
    operation_answer(text, request_id, false)
}
fn operation_answer(text: &str, request_id: &str, array: bool) -> Result<Answer, ServiceError> {
    let invalid = ServiceError::InvalidAnswer;
    // serde_json reads exactly one value (trailing content is an error), with its default nesting limit.
    let frame: Value = serde_json::from_str(text).map_err(|_| ServiceError::InvalidAnswer)?;
    if !frame.is_object() || frame.get("schemaVersion").and_then(count) != Some(u64::from(PROTOCOL_VERSION))
        || frame.get("requestId").and_then(Value::as_str) != Some(request_id) {
        return Err(invalid);
    }
    let success = frame.get("ok").and_then(Value::as_bool).ok_or(ServiceError::InvalidAnswer)?;
    let field = if success { "result" } else { "error" };
    strict(&frame, &["schemaVersion","requestId","ok",field]).ok_or(ServiceError::InvalidAnswer)?;
    let result = &frame[field];
    if success {
        return if (array && result.is_array()) || (!array && result.is_object()) {
            Ok(Answer::Done(result.clone()))
        } else { Err(invalid) };
    }
    let code = result["code"].as_str().ok_or(ServiceError::InvalidAnswer)?;
    if !matches!(result["category"].as_str(), Some("error" | "usage" | "config"))
        || code.is_empty() || code.len() > 128 || !code.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
        || strict(result, if result.get("params").is_some() { &["code","category","params"] } else { &["code","category"] }).is_none()
    { return Err(invalid); }
    if let Some(params) = result.get("params") {
        let entries = params.as_object().ok_or(ServiceError::InvalidAnswer)?;
        if entries.len() > 8 || entries.iter().any(|(k,v)| k.encode_utf16().count() > 64
            || !(v.is_number() || v.as_str().is_some_and(|s| s.encode_utf16().count() <= 512))) { return Err(invalid); }
    }
    if code == "RUNTIME_SERVICE_VERSION_UNSUPPORTED" {
        let params = &result["params"];
        if result["category"] != "error" || params["client"] != PROTOCOL_VERSION
            || !count(&params["service"]).is_some_and(|n| n > 0 && n != u64::from(PROTOCOL_VERSION)) { return Err(invalid); }
        // D8 F4: the direction names the step (restart the older service, or replace the older app).
        return Err(if count(&params["service"]) > Some(u64::from(PROTOCOL_VERSION)) { ServiceError::AppOutdated } else { ServiceError::VersionMismatch });
    }
    // The socket can replace a completed result with an error after the effect was recorded.
    let unconfirmed: Vec<&str> = serde_json::from_str(include_str!(
        "../../../../src/platform/core/errors/internal/unconfirmed.json"
    )).map_err(|_| ServiceError::InvalidAnswer)?;
    if !unconfirmed.contains(&code) { return Ok(Answer::Refused(code.into())); }
    if code == "RUNTIME_SERVICE_RESPONSE_LIMIT" { return Err(ServiceError::ResponseLimit); }
    Err(ServiceError::Unconfirmed(code.into()))
}

/// A `describeService` result checked against the service's descriptor contract (`runtimeServiceDescriptorSchema`, v1): strict members,
/// required `schemaVersion`, `instanceId`, `shutdownAvailable` and its matching `identity`, and every optional member well formed when present.
/// `startedAt` and `limits` are optional in that contract only for builds before v33; a v33 service always sends them, so this client needs them.
#[derive(Debug, PartialEq, Eq)]
pub struct Described { pub instance_id: String, pub started_at: u64, pub source_commit: Option<String>, pub limits: Limits }
impl Described {
    /// The status the window shows, as JSON text built from checked values; a null commit shows no build line.
    pub fn status(&self) -> String {
        serde_json::json!({ "instanceId": self.instance_id, "startedAt": self.started_at, "sourceCommit": self.source_commit }).to_string()
    }
}
const DESCRIPTOR_MEMBERS: [&str; 11] = ["schemaVersion", "instanceId", "shutdownAvailable", "identity", "build", "processId", "configDigest",
    "autoStarted", "idleStopMs", "startedAt", "limits"];
/// What ECMAScript `String.prototype.trim` removes (WhiteSpace and LineTerminator); not Rust's `char::is_whitespace`, which also has U+0085.
fn js_space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}'
        | '\u{3000}' | '\u{feff}')
}
/// The domain `identitySchema` exactly: 1 to 256 UTF-16 units, `value.trim() === value`, no code below 32 and no 127.
pub(crate) fn identity(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    let units = text.encode_utf16().count();
    let trimmed = text.trim_matches(js_space) == text;
    (units >= 1 && units <= 256 && trimmed && !text.chars().any(|c| (c as u32) < 32 || c as u32 == 127)).then_some(text)
}
/// Lowercase hex of `min..=max` characters.
pub(super) fn hex(value: &Value, min: usize, max: usize) -> Option<&str> {
    let text = value.as_str()?;
    (text.len() >= min && text.len() <= max && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))).then_some(text)
}
/// Exactly the named members, nothing else.
pub(crate) fn strict<'a>(value: &'a Value, names: &[&str]) -> Option<&'a serde_json::Map<String, Value>> {
    let members = value.as_object()?;
    (members.keys().all(|key| names.contains(&key.as_str())) && names.iter().all(|name| members.contains_key(*name))).then_some(members)
}
pub fn describe(result: &Value) -> Result<Described, ServiceError> {
    check_described(result).ok_or(ServiceError::InvalidAnswer)
}
fn check_described(result: &Value) -> Option<Described> {
    let (instance_id, source_commit) = descriptor_identity(result)?;
    let present = |name: &str| result.get(name);
    let positive = |value: &Value| count(value).filter(|value| *value > 0);
    let started_at = count(present("startedAt")?)?;
    let limits = strict(present("limits")?, &["responseMaxBytes", "headerTimeoutMs", "responseTimeoutMs"])?;
    // The service's own config bounds (`service.*`): responseMaxBytes up to 4294967295 bytes, each timeout up to 2147483647 ms.
    let timeout = |name: &str| positive(&limits[name]).filter(|value| *value <= 2_147_483_647).map(Duration::from_millis);
    let limits = Limits { response_max_bytes: u32::try_from(positive(&limits["responseMaxBytes"])?).ok()?,
        header_timeout: timeout("headerTimeoutMs")?, response_timeout: timeout("responseTimeoutMs")? };
    let limits = Limits {
        response_max_bytes: limits.response_max_bytes.min(Limits::LOCAL_MAX_BYTES),
        header_timeout: limits.header_timeout.min(Limits::BOOTSTRAP.header_timeout),
        response_timeout: limits.response_timeout.min(Limits::BOOTSTRAP.response_timeout),
    };
    Some(Described { instance_id, started_at, source_commit, limits })
}

fn descriptor_identity(result: &Value) -> Option<(String, Option<String>)> {
    let members = result.as_object()?;
    if !members.keys().all(|key| DESCRIPTOR_MEMBERS.contains(&key.as_str())) || count(members.get("schemaVersion")?)? != 1 { return None; }
    let instance_id = identity(members.get("instanceId")?)?.to_string();
    match (members.get("shutdownAvailable")?.as_bool()?, members.get("identity")?) {
        (false, Value::Null) => {}
        (true, owner) => { let owner = strict(owner, &["scopeId", "serviceId"])?; identity(&owner["scopeId"])?; identity(&owner["serviceId"])?; }
        _ => return None,
    }
    let present = |name: &str| members.get(name);
    let positive = |value: &Value| count(value).filter(|value| *value > 0);
    let source_commit = match present("build") {
        None => None,
        Some(build) => {
            let build = strict(build, &["sourceTreeSha256", "sourceCommit"])?;
            hex(&build["sourceTreeSha256"], 64, 64)?;
            match &build["sourceCommit"] { Value::Null => None, commit => Some(hex(commit, 40, 64)?.to_string()) }
        }
    };
    if let Some(value) = present("processId") { positive(value)?; }
    if let Some(value) = present("configDigest") { hex(value, 64, 64)?; }
    if let Some(value) = present("autoStarted") { value.as_bool()?; }
    if let Some(value) = present("idleStopMs") { if !value.is_null() { positive(value)?; } }
    Some((instance_id, source_commit))
}

/// The `sockaddr_un` of `endpoint` and its length; `None` when the path and its terminating NUL do not fit `sun_path` (a longer path is
/// refused, never truncated).
fn socket_address(endpoint: &str) -> Option<(libc::sockaddr_un, libc::socklen_t)> {
    let path = endpoint.as_bytes();
    let mut address = libc::sockaddr_un { sun_family: libc::AF_UNIX as libc::sa_family_t, sun_path: [0; 108] };
    if path.is_empty() || path.len() >= address.sun_path.len() || path.contains(&0) { return None; }
    for (slot, byte) in address.sun_path.iter_mut().zip(path) { *slot = *byte as libc::c_char; }
    Some((address, (std::mem::offset_of!(libc::sockaddr_un, sun_path) + path.len() + 1) as libc::socklen_t))
}

/// Connect without waiting: a non-blocking AF_UNIX stream connect completes at once or fails at once (EAGAIN when the listener's queue is
/// full), so no attempt is ever left pending and the next one does not depend on an earlier one. The connected socket is made blocking
/// again, so the existing read and write timeouts apply. The service client's only unsafe code is here.
fn connect(endpoint: &str) -> Result<UnixStream, ServiceError> {
    let transport = ServiceError::Transport;
    let (address, length) = socket_address(endpoint).ok_or(ServiceError::Transport)?;
    // SAFETY: socket(2) takes only integer arguments and returns a new descriptor or -1.
    let raw = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC, 0) };
    if raw < 0 { return Err(transport); }
    // SAFETY: `raw` is a valid descriptor that nothing else owns; `OwnedFd` closes it on every return path below.
    let socket = unsafe { OwnedFd::from_raw_fd(raw) };
    let mut interrupted = 0;
    loop {
        // SAFETY: `address` is an initialized `sockaddr_un` that outlives the call, and `length` does not exceed its size.
        let result = unsafe { libc::connect(socket.as_raw_fd(), (&raw const address).cast::<libc::sockaddr>(), length) };
        if result == 0 { break; }
        match std::io::Error::last_os_error().raw_os_error() {
            Some(libc::EINTR) if interrupted < 3 => interrupted += 1,
            // A retried connect that the interrupted one already completed.
            Some(libc::EISCONN) if interrupted > 0 => break,
            // No socket file, or a socket file no listener holds (a service that stopped without removing it).
            Some(libc::ENOENT | libc::ECONNREFUSED) => return Err(ServiceError::Absent),
            _ => return Err(transport),
        }
    }
    // SAFETY: fcntl(2) on a descriptor this function owns, with integer arguments only.
    let flags = unsafe { libc::fcntl(socket.as_raw_fd(), libc::F_GETFL) };
    // SAFETY: as above; clears O_NONBLOCK and keeps every other status flag.
    if flags < 0 || unsafe { libc::fcntl(socket.as_raw_fd(), libc::F_SETFL, flags & !libc::O_NONBLOCK) } < 0 { return Err(transport); }
    Ok(UnixStream::from(socket))
}

/// One request per connection (the service's rule): one length-prefixed frame out, half-close, one frame back, then EOF. `None` when the
/// service closed the connection without a byte of answer (how a service of an older protocol treats this window's envelope).
pub(crate) fn send(endpoint: &str, body: &str, limits: Limits, pin: Option<SocketId>) -> Result<UnixStream, ServiceError> {
    let transport = |_| ServiceError::Transport;
    if pin.is_some() && pin != Some(socket_id(endpoint)?) { return Err(ServiceError::ProjectChanged); }
    let mut stream = connect(endpoint)?;
    if pin.is_some() && pin != Some(socket_id(endpoint)?) { return Err(ServiceError::ProjectChanged); }
    stream.set_read_timeout(Some(limits.response_timeout)).map_err(transport)?;
    stream.set_write_timeout(Some(limits.header_timeout)).map_err(transport)?;
    let length = u32::try_from(body.len()).map_err(|_| ServiceError::Transport)?;
    stream.write_all(&length.to_be_bytes()).and_then(|()| stream.write_all(body.as_bytes())).map_err(transport)?;
    stream.shutdown(std::net::Shutdown::Write).map_err(transport)?;
    Ok(stream)
}

fn exchange(endpoint: &str, body: &str, limits: Limits, pin: Option<SocketId>) -> Result<Option<String>, ServiceError> {
    let transport = |_| ServiceError::Transport;
    let mut stream = send(endpoint, body, limits, pin)?;
    let mut prefix = [0u8; 4];
    let mut got = 0;
    while got < prefix.len() {
        match stream.read(&mut prefix[got..]) {
            Ok(0) if got == 0 => return Ok(None),
            Ok(0) => return Err(ServiceError::Transport),
            Ok(read) => got += read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return Err(ServiceError::Transport),
        }
    }
    let size = u32::from_be_bytes(prefix);
    if size == 0 { return Err(ServiceError::Transport); }
    if size > limits.response_max_bytes { return Err(ServiceError::ResponseLimit); }
    let mut frame = vec![0u8; size as usize];
    stream.read_exact(&mut frame).map_err(transport)?;
    // Exactly one frame: anything after it is a protocol fault, never a second answer.
    if stream.read(&mut prefix).map_err(transport)? != 0 { return Err(ServiceError::Transport); }
    String::from_utf8(frame).map(Some).map_err(|_| ServiceError::InvalidAnswer)
}

pub(crate) fn request(endpoint: &str, operation: &str, input: &str, limits: Limits, pin: Option<SocketId>) -> Result<Answer, ServiceError> {
    let id = request_id();
    if matches!(operation, "chatTurn" | "followSurfaceEvents") { return Err(ServiceError::OperationRefused); }
    let body = envelope(operation, input, &id, limits.response_max_bytes)?;
    operation_answer(&exchange(endpoint, &body, limits, pin)?.ok_or(ServiceError::Unanswered)?, &id, operation == "listApprovals")
}

/// v33 and newer services return a typed version refusal. Only an unanswered
/// describe warrants a probe for a pre-channel service, never a timeout or broken frame.
pub fn describe_at(endpoint: &str, limits: Limits) -> Result<Answer, ServiceError> {
    match request(endpoint, "describeService", "{}", limits, None) {
        Err(ServiceError::Unanswered) if speaks_older_protocol(endpoint) => Err(ServiceError::VersionMismatch),
        answered => answered,
    }
}

/// The protocol of the last published release's service (`RUNTIME_SERVICE_LAST_PUBLISHED`), the oldest a person upgrades from. v33 and v34 answer
/// this window's own describe with the typed version refusal, so only this one is asked; no other operation is ever sent in an older version.
const LAST_PUBLISHED_PROTOCOL: u32 = 32;

// v32 rejects the desktop label and lacks startedAt and limits. Use its descriptor
// only to diagnose a mismatch, never as discovery data or for ordinary requests.
// This window's own service answers a v32 describe in the same shape, so one lost
// connection must not name it older: only v32 also answers the protocol before it,
// which every service since v33 refuses by name.
fn speaks_older_protocol(endpoint: &str) -> bool {
    describes_as(endpoint, LAST_PUBLISHED_PROTOCOL) && describes_as(endpoint, LAST_PUBLISHED_PROTOCOL - 1)
}

fn describes_as(endpoint: &str, version: u32) -> bool {
    let id = request_id();
    let body = serde_json::json!({"schemaVersion":version,"requestId":id,"operation":"describeService","input":{}});
    let Ok(Some(text)) = exchange(endpoint, &body.to_string(), Limits::BOOTSTRAP, None) else { return false };
    let Ok(frame) = serde_json::from_str::<Value>(&text) else { return false };
    let result = &frame["result"];
    frame["schemaVersion"] == version && frame["requestId"] == id && frame["ok"] == true
        && strict(&frame, &["schemaVersion","requestId","ok","result"]).is_some()
        && result.get("startedAt").is_none() && result.get("limits").is_none()
        && descriptor_identity(result).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lost_result_is_not_a_refusal() {
        let reply = |code: &str| answer(&serde_json::json!({"schemaVersion":PROTOCOL_VERSION,
            "requestId":"r1","ok":false,"error":{"category":"error","code":code}}).to_string(), "r1");
        for code in ["ATTEMPT_STORE_OUTCOME_UNKNOWN", "DECISION_OUTCOME_UNKNOWN", "RUN_PROPOSAL_OUTCOME_UNKNOWN",
            "MODEL_INVOCATION_OUTCOME_UNKNOWN", "LOCAL_RUNTIME_TRANSPORT", "RUNTIME_SERVICE_RESPONSE_LIMIT", "RUNTIME_SERVICE_TRANSPORT",
            "RUNTIME_SERVICE_CORRELATION", "QUERY_UNEXPECTED_FAILURE", "RUNTIME_CHAT_EVENT_TOO_LARGE"] {
            let error = reply(code).unwrap_err();
            assert_eq!(error.code(), code);
            assert!(error.uncertain());
        }
        for code in ["POLICY_DENIED", "RUN_STORE_CONFLICT", "RUNTIME_SERVICE_BUSY"] {
            assert_eq!(reply(code), Ok(Answer::Refused(code.into())));
        }
    }

    #[test]
    fn allow_list_matches_the_service_list() {
        crate::run_list::check_pages();
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../src/engine/core/runtime/internal/service-protocol.ts")).unwrap();
        let start = source.find("RUNTIME_SERVICE_DESKTOP_OPERATIONS: readonly RuntimeServiceOperation[] = Object.freeze([").unwrap();
        let list = &source[start..start + source[start..].find("]);").unwrap()];
        let names: Vec<&str> = list.split('\'').skip(1).step_by(2).collect();
        assert_eq!(names, DESKTOP_OPERATIONS.to_vec());
        let writes = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../src/engine/core/runtime/internal/global-folder.ts")).unwrap();
        for name in DESKTOP_OPERATIONS {
            assert!(writes.contains(&format!("{name}: '{}'", if GLOBAL_FOLDER.contains(&name) { "global" } else { "project" })), "{name}");
            let sent = with_global_folder(name, serde_json::json!({"a":1}), &serde_json::json!({"path":"/g","file":null}));
            assert_eq!(sent.get("globalFolder").is_some(), GLOBAL_FOLDER.contains(&name), "{name}");
        }
        let body = |function: &str| source.split_once(function).unwrap().1.split_once(';').unwrap().0;
        assert!(source.contains(&format!("RUNTIME_SERVICE_SCHEMA_VERSION = {PROTOCOL_VERSION} as const")));
        assert!(source.contains(&format!("RUNTIME_SERVICE_LAST_PUBLISHED = Object.freeze({{ release: '")) && source.contains(&format!("protocol: {LAST_PUBLISHED_PROTOCOL} }} as const")));
        let bounded = body("const isRuntimeServiceBoundedResultOperation =");
        let families = ["Queue", "WorkspaceFile", "Effect"].map(|family| {
            let name = format!("isRuntimeService{family}Operation(");
            assert!(bounded.contains(&name));
            body(&format!("function {name}")).split_once("return ").unwrap().1
        });
        for operation in names {
            let quoted = format!("'{operation}'");
            let expected = bounded.contains(&quoted) || families.iter().any(|family| family.contains(&quoted));
            let frame: Value = serde_json::from_str(&envelope(operation, "{}", "r", 12345).unwrap()).unwrap();
            assert_eq!(frame.get("delivery").cloned(), expected.then(|| serde_json::json!({"maxResultBytes": 12289})), "{operation}");
        }
    }

    #[test]
    fn refuses_what_the_desktop_may_not_send_endpoints_of_another_shape_and_unchecked_answers() {
        for op in ["shutdownService", "executeOperation", "compensateOperation", "deliverRunCancellation"] {
            assert_eq!(envelope(op, "{}", "r", 12345), Err(ServiceError::OperationRefused));
        }
        let escaped = |max| envelope("inspectOperation", "{}", "ç\"\\", max);
        let path = std::env::temp_dir().join(request_id());
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            stream.read_to_end(&mut request).unwrap();
            stream.write_all(&(Limits::LOCAL_MAX_BYTES + 1).to_be_bytes()).unwrap();
        });
        let limits = Limits { response_max_bytes: Limits::LOCAL_MAX_BYTES, ..Limits::BOOTSTRAP };
        let oversized = request(path.to_str().unwrap(), "inspectRun", "{}", limits, None);
        server.join().unwrap();
        std::fs::remove_file(path).unwrap();
        assert_eq!(oversized, Err(ServiceError::ResponseLimit));
        assert_eq!(escaped(61), Err(ServiceError::ResponseLimit));
        assert_eq!(serde_json::from_str::<Value>(&escaped(62).unwrap()).unwrap()["delivery"]["maxResultBytes"], 1);
        assert_eq!(envelope("setSecret", "{}", "r", 12345), Err(ServiceError::OperationRefused));
        assert_eq!(envelope("decideApproval", "{}", "r", 12345), Err(ServiceError::OperationRefused));
        assert_eq!(serde_json::from_str::<Value>(&envelope("describeService", "{}", "r", 12345).unwrap()).unwrap(),
            serde_json::json!({"schemaVersion":35,"requestId":"r","operation":"describeService","channel":"desktop","input":{}}));
        for path in ["", "/home/user/runtime.sock", "/tmp/dk-0-abc/s", "/tmp/dk-1000-../s"] {
            assert_eq!(endpoint_from(path), Err(ServiceError::UnsafeEndpoint));
        }
        // The right shape with no service behind it (no folder yet) is a service that is not running, not an unsafe path.
        let uid = std::fs::metadata("/proc/self").unwrap().uid();
        assert_eq!(endpoint_from(&format!("/tmp/dk-{uid}-{}/s", "0".repeat(64))), Err(ServiceError::Absent));
        let parse = |text: &str| serde_json::from_str::<Value>(text).unwrap();
        // A real v33 descriptor, as a disposable service answered `describeService` on the desktop channel (no secret in it).
        let real = r#"{"schemaVersion":1,"instanceId":"653f62ff-96b1-43d9-ab84-f6df6c10bb52","shutdownAvailable":true,"identity":{"scopeId":"s","serviceId":"s-runtime"},"build":{"sourceTreeSha256":"7a1d45366e283efdd113fc772ae7eec1665720019c7d79d74d74532ba4f6f5a9","sourceCommit":"407faf6c71e7cb74a2201219d4edb74a14c428d8"},"processId":254335,"configDigest":"a6bf7a703633c870bd0ee0068fa18aca63a43740bce5b7c86dab84168ece178e","autoStarted":false,"idleStopMs":null,"startedAt":1797066743031,"limits":{"responseMaxBytes":1048576,"headerTimeoutMs":10000,"responseTimeoutMs":10000}}"#;
        let frame = |result: &str| format!(r#"{{"schemaVersion":35,"requestId":"r1","ok":true,"result":{result}}}"#);
        for (service, older) in [(34, ServiceError::VersionMismatch), (36, ServiceError::AppOutdated)] {
            let refusal = serde_json::json!({"schemaVersion":35,"requestId":"r1","ok":false,
                "error":{"code":"RUNTIME_SERVICE_VERSION_UNSUPPORTED","category":"error","params":{"client":35,"service":service}}});
            assert_eq!(answer(&refusal.to_string(), "r1"), Err(older));
            assert_eq!(answer(&refusal.to_string(), "other"), Err(ServiceError::InvalidAnswer));
        }
        let ok = frame(real);
        let Ok(Answer::Done(result)) = answer(&ok, "r1") else { panic!("valid answer refused") };
        let described = describe(&result).unwrap();
        assert_eq!(described.limits, Limits { response_max_bytes: 1_048_576, header_timeout: Duration::from_millis(10_000), response_timeout: Duration::from_millis(10_000) });
        assert_eq!(parse(&described.status()), serde_json::json!({ "instanceId": "653f62ff-96b1-43d9-ab84-f6df6c10bb52", "startedAt": 1_797_066_743_031_u64,
            "sourceCommit": "407faf6c71e7cb74a2201219d4edb74a14c428d8" }));
        // A source build without a commit, without build, and an unconfigured installation are valid: running, with no build line.
        let null_commit = real.replace(r#""407faf6c71e7cb74a2201219d4edb74a14c428d8""#, "null");
        assert_eq!(parse(&describe(&parse(&null_commit)).unwrap().status())["sourceCommit"], Value::Null);
        let mut without_build = parse(real); without_build.as_object_mut().unwrap().remove("build");
        assert_eq!(describe(&without_build).unwrap().source_commit, None);
        let unconfigured = real.replace(r#""shutdownAvailable":true,"identity":{"scopeId":"s","serviceId":"s-runtime"}"#, r#""shutdownAvailable":false,"identity":null"#);
        assert!(describe(&parse(&unconfigured)).is_ok());
        // The identity rule is the JavaScript one: U+0085 is not trimmed there (valid), U+FEFF is (invalid); the largest bounds are valid.
        assert!(describe(&parse(&real.replace(r#""serviceId":"s-runtime""#, r#""serviceId":"\u0085s-runtime""#))).is_ok());
        let largest = real.replace(r#""responseMaxBytes":1048576,"headerTimeoutMs":10000,"responseTimeoutMs":10000"#,
            r#""responseMaxBytes":4294967295,"headerTimeoutMs":2147483647,"responseTimeoutMs":2147483647"#);
        assert_eq!(describe(&parse(&largest)).unwrap().limits.response_max_bytes, 1_048_576);
        assert_eq!(describe(&parse(&largest)).unwrap().limits.header_timeout, Limits::BOOTSTRAP.header_timeout);
        assert_eq!(describe(&parse(&largest)).unwrap().limits.response_timeout, Limits::BOOTSTRAP.response_timeout);
        assert_eq!(answer(&format!(" {ok}\n"), "r1"), Ok(Answer::Done(result)));
        assert_eq!(answer(r#"{"schemaVersion":35,"requestId":"r1","ok":false,"error":{"code":"RUNTIME_SERVICE_BUSY","category":"error"}}"#, "r1"), Ok(Answer::Refused("RUNTIME_SERVICE_BUSY".into())));
        assert_eq!(operation_answer(&frame("[]"), "r1", true), Ok(Answer::Done(serde_json::json!([]))));
        assert_eq!(operation_answer(&frame("{}"), "r1", true), Err(ServiceError::InvalidAnswer));
        for bad in [ok.replace("\"r1\"", "\"r2\""), ok.replace(":35,", ":34,"), ok.replace(":35,", ":35.5,"), ok.replace("\"ok\":true", "\"ok\":1"),
            r#"{"schemaVersion":35,"requestId":"r1","ok":true}"#.into(), frame("[]"), frame("null"),
            r#"{"schemaVersion":35,"requestId":"r1","ok":false,"error":{"code":"bad code"}}"#.into(), r#"{"schemaVersion":35,"requestId":"r1","ok":false}"#.into(),
            format!("{ok}{ok}"), format!("{ok}x"), "not json".into(), String::new(), format!("[{ok}]"), format!(r#"{{"x":{}}}"#, serde_json::to_string(&ok).unwrap()),
            // Malformed JSON anywhere in the frame: leading zero, bad escape, lone surrogate, raw control character, trailing comma, nesting
            // past the reader's limit.
            frame(r#"{"a":01}"#), frame(r#"{"a":"\x"}"#), frame(r#"{"a":"\ud800"}"#), frame("{\"a\":\"\u{1}\"}"), frame("{\"a\":[1,]}"),
            frame(&format!(r#"{{"a":{}1{}}}"#, "[".repeat(200), "]".repeat(200)))] {
            assert_eq!(answer(&bad, "r1"), Err(ServiceError::InvalidAnswer), "{bad}");
        }
        // Every member against the contract; each of these is not status, and the limits it carries are never taken.
        let swap = |from: &str, to: &str| { assert!(real.contains(from), "{from}"); real.replace(from, to) };
        let mut missing = Vec::new();
        for name in ["schemaVersion", "instanceId", "shutdownAvailable", "identity", "startedAt", "limits"] {
            let mut value = parse(real); value.as_object_mut().unwrap().remove(name); missing.push(value.to_string());
        }
        for result in missing.into_iter().chain([swap(r#""schemaVersion":1"#, r#""schemaVersion":2"#), swap("653f62ff-96b1-43d9-ab84-f6df6c10bb52", ""),
            swap("653f62ff-96b1-43d9-ab84-f6df6c10bb52", " 653f"), swap("653f62ff-96b1-43d9-ab84-f6df6c10bb52", "a\\u0007b"),
            swap(r#""instanceId":"653f62ff-96b1-43d9-ab84-f6df6c10bb52""#, &format!(r#""instanceId":"{}""#, "i".repeat(257))),
            swap(r#""shutdownAvailable":true"#, r#""shutdownAvailable":false"#), swap(r#""identity":{"scopeId":"s","serviceId":"s-runtime"}"#, r#""identity":null"#),
            swap(r#""serviceId":"s-runtime"}"#, r#""serviceId":"s-runtime","extra":1}"#), swap(r#""scopeId":"s","#, ""),
            swap("407faf6c71e7cb74a2201219d4edb74a14c428d8", "407faf6c"), swap("407faf6c71e7cb74a2201219d4edb74a14c428d8", "407FAF6C71E7CB74A2201219D4EDB74A14C428D8"),
            swap(r#""sourceTreeSha256":"7a1d"#, r#""sourceTreeSha256":"zz1d"#), swap(r#","sourceCommit":"407faf6c71e7cb74a2201219d4edb74a14c428d8""#, ""),
            swap(r#""processId":254335"#, r#""processId":0"#), swap(r#""configDigest":"a6bf"#, r#""configDigest":"A6BF"#),
            swap(r#""autoStarted":false"#, r#""autoStarted":"no""#), swap(r#""idleStopMs":null"#, r#""idleStopMs":0"#), swap(r#""processId":254335"#, r#""processId":null"#),
            swap(r#""startedAt":1797066743031"#, r#""startedAt":-1"#), swap(r#""startedAt":1797066743031"#, r#""startedAt":1.5"#),
            swap(r#""startedAt":1797066743031"#, r#""startedAt":9007199254740992"#), swap(r#""responseMaxBytes":1048576"#, r#""responseMaxBytes":0"#),
            swap(r#""responseMaxBytes":1048576"#, r#""responseMaxBytes":4294967296"#), swap(r#""responseTimeoutMs":10000}"#, r#""responseTimeoutMs":10000,"x":1}"#),
            swap(r#""headerTimeoutMs":10000,"#, ""), swap(r#""headerTimeoutMs":10000"#, r#""headerTimeoutMs":2147483648"#),
            swap(r#""responseTimeoutMs":10000"#, r#""responseTimeoutMs":2147483648"#), swap(r#""serviceId":"s-runtime""#, r#""serviceId":"\ufeffs-runtime""#),
            swap(r#""serviceId":"s-runtime""#, r#""serviceId":"s-runtime\u3000""#), swap(r#""limits":{"#, r#""unknownMember":1,"limits":{"#)]) {
            assert_eq!(describe(&parse(&result)), Err(ServiceError::InvalidAnswer), "{result}");
        }
        // Connecting never waits: nothing listening is an immediate absent service, a path longer than `sun_path` a transport failure.
        assert_eq!(request("/nonexistent/s", "describeService", "{}", Limits::BOOTSTRAP, None).err(), Some(ServiceError::Absent));
        assert_eq!(connect(&format!("/tmp/{}", "p".repeat(120))).err(), Some(ServiceError::Transport));
        // A real listener with backlog 0 that does not accept: once its queue is full the next connect fails at once (EAGAIN → transport)
        // and leaves no attempt behind; after one accept the next connect succeeds, and the stream is blocking again.
        let path = std::env::temp_dir().join(format!("dk-desktop-test-{}-{}.s", std::process::id(), request_id()));
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        // SAFETY: listen(2) on the listener's own descriptor, integer arguments only; it lowers the backlog of the bound socket to 0.
        assert_eq!(unsafe { libc::listen(listener.as_raw_fd(), 0) }, 0);
        let endpoint = path.to_str().unwrap();
        assert_eq!(send(endpoint, "{}", Limits::BOOTSTRAP, Some((0,0,0,0))).err(), Some(ServiceError::ProjectChanged));
        let mut held = Vec::new();
        while let Ok(stream) = connect(endpoint) { held.push(stream); assert!(held.len() < 64, "the listener queue never filled"); }
        assert!(!held.is_empty());
        let started = std::time::Instant::now();
        assert_eq!(connect(endpoint).err(), Some(ServiceError::Transport));
        assert!(started.elapsed() < Duration::from_secs(1));
        let (accepted, _) = listener.accept().unwrap();
        let stream = connect(endpoint).unwrap();
        // SAFETY: fcntl(2) F_GETFL on the stream's own descriptor, integer arguments only.
        assert_eq!(unsafe { libc::fcntl(stream.as_raw_fd(), libc::F_GETFL) } & libc::O_NONBLOCK, 0);
        drop((accepted, stream, held, listener));
        std::fs::remove_file(&path).unwrap();
        assert_eq!(socket_id(endpoint), Err(ServiceError::Absent));
        // The socket file a stopped service left behind: a socket bound at the path that nothing listens on.
        let (address, length) = socket_address(endpoint).unwrap();
        // SAFETY: socket(2) takes integer arguments only.
        let raw = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
        assert!(raw >= 0);
        // SAFETY: `raw` is a new valid descriptor nothing else owns; `OwnedFd` closes it.
        let unheard = unsafe { OwnedFd::from_raw_fd(raw) };
        // SAFETY: bind(2) on that descriptor with an initialized `sockaddr_un` that outlives the call and its own length.
        assert_eq!(unsafe { libc::bind(unheard.as_raw_fd(), (&raw const address).cast::<libc::sockaddr>(), length) }, 0);
        assert_eq!(connect(endpoint).err(), Some(ServiceError::Absent));
        drop(unheard);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn tells_a_service_of_the_previous_protocol_from_one_that_is_down_or_slow() {
        // Only an unanswered describe may probe v32. A timeout must not trigger another request.
        // `current`: today's service, which lost one connection. It answers a v32 describe too, and refuses the protocol before it by name.
        let serve = |hold: bool, current: bool| {
            let path = std::env::temp_dir().join(format!("dk-desktop-older-{}-{}.s", std::process::id(), request_id()));
            let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
            let server = std::thread::spawn(move || {
                let (mut held, mut older) = (Vec::new(), 0);
                loop {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut prefix = [0u8; 4];
                    stream.read_exact(&mut prefix).unwrap();
                    let mut body = vec![0u8; u32::from_be_bytes(prefix) as usize];
                    stream.read_exact(&mut body).unwrap();
                    let request: Value = serde_json::from_slice(&body).unwrap();
                    if request["operation"] == "stop" { return older; }
                    assert_eq!(request["operation"], "describeService");
                    if request["schemaVersion"] == 31 && current {
                        let refusal = serde_json::json!({ "schemaVersion": 31, "requestId": request["requestId"], "ok": false, "error": {
                            "code":"RUNTIME_SERVICE_VERSION_UNSUPPORTED","category":"error","params":{"service":35,"client":31}} }).to_string();
                        stream.write_all(&(refusal.len() as u32).to_be_bytes()).and_then(|()| stream.write_all(refusal.as_bytes())).unwrap();
                        continue;
                    }
                    if request["schemaVersion"] != 32 && request["schemaVersion"] != 31 {
                        assert_eq!(request["channel"], "desktop");
                        if hold { held.push(stream); }
                        continue;
                    }
                    assert!(request.get("channel").is_none());
                    older += 1;
                    let answer = serde_json::json!({ "schemaVersion": request["schemaVersion"], "requestId": request["requestId"], "ok": true, "result": {
                        "schemaVersion":1,"instanceId":"old","shutdownAvailable":false,"identity":null} }).to_string();
                    stream.write_all(&(answer.len() as u32).to_be_bytes()).and_then(|()| stream.write_all(answer.as_bytes())).unwrap();
                }
            });
            (path, server)
        };
        let stop = |endpoint: &str| { let _ = exchange(endpoint, r#"{"operation":"stop"}"#, Limits::BOOTSTRAP, None); };
        let (path, server) = serve(false, false);
        let endpoint = path.to_str().unwrap().to_string();
        assert_eq!(request(&endpoint, "describeService", "{}", Limits::BOOTSTRAP, None), Err(ServiceError::Unanswered));
        assert_eq!(describe_at(&endpoint, Limits::BOOTSTRAP), Err(ServiceError::VersionMismatch));
        stop(&endpoint);
        assert_eq!(server.join().unwrap(), 2);
        // No service there any more: down, not older, and the previous protocol is not asked.
        std::fs::remove_file(&path).unwrap();
        assert_eq!(describe_at(&endpoint, Limits::BOOTSTRAP), Err(ServiceError::Absent));
        let (path, server) = serve(false, true);
        let endpoint = path.to_str().unwrap().to_string();
        assert_eq!(describe_at(&endpoint, Limits::BOOTSTRAP), Err(ServiceError::Unanswered), "a v32 answer alone names no older service");
        stop(&endpoint);
        server.join().unwrap();
        std::fs::remove_file(&path).unwrap();
        let (path, server) = serve(true, false);
        let endpoint = path.to_str().unwrap().to_string();
        let slow = Limits { response_timeout: Duration::from_millis(200), ..Limits::BOOTSTRAP };
        assert_eq!(describe_at(&endpoint, slow), Err(ServiceError::Transport));
        stop(&endpoint);
        assert_eq!(server.join().unwrap(), 0, "a timeout must not ask the previous protocol");
        std::fs::remove_file(&path).unwrap();
    }
}
