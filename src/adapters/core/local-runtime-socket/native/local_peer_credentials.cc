#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <node_api.h>
#include <uv.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/syscall.h>
#include <sys/prctl.h>
#include <time.h>
#include <string>
#include <unistd.h>
#include <cerrno>
#include <cstring>
#include <cmath>
#include <climits>
#include "socket_publication.h"
#include "filesystem_identity.h"

namespace {
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
thread_local int next_start_fault = 0;
#endif

// One zero-duration kernel observation of a connected descriptor, with `during` as the signal mask while it runs (null: the caller's
// own mask, as poll()).
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
// Test seam: a handled signal (SA_RESTART, as libuv installs SIGCHLD) arrives at the next observations. The signal is made pending while
// blocked, so the kernel itself decides at the observation: under the caller's own mask it is deliverable there (it arrived during the
// call); under `during` it stays pending until the call returns. Nothing is simulated beyond the arrival time.
thread_local unsigned signalled_observations = 0;
volatile sig_atomic_t handled_signals = 0;
void observed_signal(int) { handled_signals = handled_signals + 1; }
int observe(pollfd& descriptor, const sigset_t* during) {
  const timespec now{};
  if (signalled_observations == 0) return ppoll(&descriptor, 1, &now, during);
  --signalled_observations;
  sigset_t probe, ordinary; sigemptyset(&probe); sigaddset(&probe, SIGRTMAX);
  pthread_sigmask(SIG_BLOCK, &probe, &ordinary);
  syscall(SYS_tgkill, getpid(), gettid(), SIGRTMAX);
  const int result = ppoll(&descriptor, 1, &now, during ? during : &ordinary); const int error = errno;
  pthread_sigmask(SIG_SETMASK, &ordinary, nullptr);
  errno = error; return result;
}
#else
int observe(pollfd& descriptor, const sigset_t* during) { const timespec now{}; return ppoll(&descriptor, 1, &now, during); }
#endif

napi_value fail(napi_env env, const char* code) {
  napi_throw_error(env, code, code);
  return nullptr;
}
struct Handoff { int fd; bool active = true; };
void release_handoff(napi_env, void* data, void*) { delete static_cast<Handoff*>(data); }
napi_value take_fd(napi_env env, napi_callback_info info) {
  void* data = nullptr; size_t count = 0;
  napi_get_cb_info(env, info, &count, nullptr, nullptr, &data);
  auto* handoff = static_cast<Handoff*>(data);
  if (!handoff->active || handoff->fd < 0) return fail(env, "LOCAL_PEER_TRANSFERRED");
  napi_value result;
  if (napi_create_int32(env, handoff->fd, &result) != napi_ok) return fail(env, "LOCAL_PEER_TRANSFER");
  handoff->fd = -1;
  return result;
}
struct Listener {
  napi_env env;
  OwnedPath endpoint;
  napi_ref self = nullptr;
  napi_ref callback = nullptr;
  napi_ref lifecycle = nullptr;
  const char* reason = "requested";
  napi_async_cleanup_hook_handle cleanup = nullptr;
  uv_poll_t poll{};
  uv_timer_t retry{};
  int fd = -1;
  int close_pending = 0;
  unsigned transient_attempts = 0;
  uint64_t transient_retry_delay_ms = 0;
  unsigned transient_retry_limit = 0;
  bool closing = false;
  bool closed = false;
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
  int fault = 0;
  int fault_remaining = 0;
#endif
};
void stop(Listener* listener, const char* reason = "requested");
void finalize(napi_env, void* data, void*) {
  auto* listener = static_cast<Listener*>(data);
  if (listener->endpoint.identity_fd >= 0) ::close(listener->endpoint.identity_fd);
  delete listener;
}
void closed(uv_handle_t* handle) {
  auto* listener = static_cast<Listener*>(handle->data);
  if (--listener->close_pending > 0) return;
  if (listener->fd >= 0) { ::close(listener->fd); listener->fd = -1; }
  listener->closed = true;
  if (listener->lifecycle && std::strcmp(listener->reason, "environment-cleanup") != 0) {
    napi_handle_scope scope;
    if (napi_open_handle_scope(listener->env, &scope) == napi_ok) {
      napi_value callback, global, event, state, reason, result;
      napi_get_reference_value(listener->env, listener->lifecycle, &callback);
      napi_get_global(listener->env, &global); napi_create_object(listener->env, &event);
      napi_create_string_utf8(listener->env, "closed", NAPI_AUTO_LENGTH, &state);
      napi_create_string_utf8(listener->env, listener->reason, NAPI_AUTO_LENGTH, &reason);
      napi_set_named_property(listener->env, event, "state", state);
      napi_set_named_property(listener->env, event, "reason", reason);
      napi_object_freeze(listener->env, event);
      if (napi_call_function(listener->env, global, callback, 1, &event, &result) == napi_pending_exception) {
        napi_value ignored; napi_get_and_clear_last_exception(listener->env, &ignored);
      }
      napi_close_handle_scope(listener->env, scope);
    }
  }
  if (listener->lifecycle) { napi_delete_reference(listener->env, listener->lifecycle); listener->lifecycle = nullptr; }
  if (listener->callback) { napi_delete_reference(listener->env, listener->callback); listener->callback = nullptr; }
  if (listener->cleanup) { napi_remove_async_cleanup_hook(listener->cleanup); listener->cleanup = nullptr; }
  // The wrapper owns memory. Release its strong reference only after libuv stops using it.
  if (listener->self) { napi_delete_reference(listener->env, listener->self); listener->self = nullptr; }
}
void stop(Listener* listener, const char* reason) {
  if (listener->closing) return;
  listener->closing = true;
  listener->reason = reason;
  uv_poll_stop(&listener->poll);
  uv_timer_stop(&listener->retry);
  listener->close_pending = 2;
  uv_close(reinterpret_cast<uv_handle_t*>(&listener->poll), closed);
  uv_close(reinterpret_cast<uv_handle_t*>(&listener->retry), closed);
}
void cleanup(napi_async_cleanup_hook_handle, void* data) { stop(static_cast<Listener*>(data), "environment-cleanup"); }
napi_value close_listener(napi_env env, napi_callback_info info) {
  size_t count = 0; napi_value self; Listener* listener = nullptr;
  napi_get_cb_info(env, info, &count, nullptr, &self, nullptr);
  if (napi_unwrap(env, self, reinterpret_cast<void**>(&listener)) != napi_ok || !listener)
    return fail(env, "LOCAL_PEER_RECEIVER");
  stop(listener);
  napi_value result; napi_get_undefined(env, &result); return result;
}
napi_value remove_endpoint(napi_env env, napi_callback_info info) {
  size_t count = 0; napi_value self; Listener* listener = nullptr;
  napi_get_cb_info(env, info, &count, nullptr, &self, nullptr);
  if (napi_unwrap(env, self, reinterpret_cast<void**>(&listener)) != napi_ok || !listener)
    return fail(env, "LOCAL_PEER_RECEIVER");
  if (!listener->closed) return fail(env, "LOCAL_PEER_ACTIVE");
  if (listener->endpoint.identity_fd >= 0) {
    if (remove_owned(listener->endpoint) != 0) return fail(env, "LOCAL_PEER_CUSTODY");
    ::close(listener->endpoint.identity_fd); listener->endpoint.identity_fd = -1;
  }
  napi_value result; napi_get_undefined(env, &result); return result;
}
void deliver(Listener* listener, int fd, const ucred& credential) {
  napi_handle_scope scope;
  if (napi_open_handle_scope(listener->env, &scope) != napi_ok) { ::close(fd); return; }
  napi_env env = listener->env;
  auto* handoff = new Handoff{fd};
  napi_value callback, global, arg, peer, value, take, result;
  napi_get_reference_value(env, listener->callback, &callback);
  napi_get_global(env, &global);
  napi_create_object(env, &arg); napi_create_object(env, &peer);
  napi_create_int32(env, credential.pid, &value); napi_set_named_property(env, peer, "pid", value);
  napi_create_uint32(env, credential.uid, &value); napi_set_named_property(env, peer, "uid", value);
  napi_create_uint32(env, credential.gid, &value); napi_set_named_property(env, peer, "gid", value);
  napi_object_freeze(env, peer); napi_set_named_property(env, arg, "peer", peer);
  napi_create_function(env, "takeFd", NAPI_AUTO_LENGTH, take_fd, handoff, &take);
  // A detached saved takeFd function also retains its heap state, never a stack pointer.
  napi_add_finalizer(env, take, handoff, release_handoff, nullptr, nullptr);
  napi_set_named_property(env, arg, "takeFd", take); napi_object_freeze(env, arg);
  const auto status = napi_call_function(env, global, callback, 1, &arg, &result);
  handoff->active = false;
  if (handoff->fd >= 0) { ::close(handoff->fd); handoff->fd = -1; }
  if (status == napi_pending_exception) { napi_value exception; napi_get_and_clear_last_exception(env, &exception); }
  napi_close_handle_scope(env, scope);
}
void readable(uv_poll_t* poll, int status, int events);
void resume_accept(uv_timer_t* timer) {
  auto* listener = static_cast<Listener*>(timer->data);
  if (listener->closing) return;
  uv_timer_stop(timer);
  if (uv_poll_start(&listener->poll, UV_READABLE, readable) != 0) stop(listener, "poll-failed");
}
bool transient_accept_error(int value) {
  return value == EMFILE || value == ENFILE || value == ENOBUFS || value == ENOMEM;
}
void readable(uv_poll_t* poll, int status, int events) {
  auto* listener = static_cast<Listener*>(poll->data);
  if (listener->closing) return;
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
  const int fault = listener->fault;
  if (listener->fault_remaining > 0 && --listener->fault_remaining == 0) listener->fault = 0;
  else if (listener->fault_remaining == 0) listener->fault = 0;
  if (fault == 1) status = UV_EBADF;
#else
  constexpr int fault = 0;
#endif
  if (status < 0 || !(events & UV_READABLE)) { stop(listener, "poll-failed"); return; }
  // Bound event-loop work per readiness notification; remaining connections stay queued.
  for (int batch = 0; batch < 64 && !listener->closing; ++batch) {
    int fd;
    if (fault >= 2 && fault <= 5) {
      constexpr int errors[] = {EMFILE, ENFILE, ENOBUFS, ENOMEM}; errno = errors[fault - 2]; fd = -1;
    }
    else if (fault == 6) { errno = EINVAL; fd = -1; }
    else fd = accept4(listener->fd, nullptr, nullptr, SOCK_CLOEXEC | SOCK_NONBLOCK);
    if (fd < 0) {
      if (errno == EINTR) continue;
      if (transient_accept_error(errno)) {
        uv_poll_stop(&listener->poll);
        if (++listener->transient_attempts > listener->transient_retry_limit
            || uv_timer_start(&listener->retry, resume_accept, listener->transient_retry_delay_ms, 0) != 0) stop(listener, "accept-failed");
      } else if (errno != EAGAIN && errno != EWOULDBLOCK) stop(listener, "accept-failed");
      break;
    }
    listener->transient_attempts = 0;
    ucred credential{}; socklen_t length = sizeof(credential);
    if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &credential, &length) != 0 || length != sizeof(credential)) {
      ::close(fd); continue;
    }
    deliver(listener, fd, credential);
  }
}
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
napi_value fail_next_readable(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value arg, self; Listener* listener = nullptr; int32_t mode = 0;
  napi_get_cb_info(env, info, &count, &arg, &self, nullptr);
  if (count != 1 || napi_get_value_int32(env, arg, &mode) != napi_ok || mode < 1 || mode > 7
      || napi_unwrap(env, self, reinterpret_cast<void**>(&listener)) != napi_ok || !listener || listener->closing)
    return fail(env, "LOCAL_PEER_TEST_OPTIONS");
  listener->fault = mode == 7 ? 2 : mode; listener->fault_remaining = mode == 7 ? 4 : 1;
  napi_value result; napi_get_undefined(env, &result); return result;
}
napi_value transient_attempts(napi_env env, napi_callback_info info) {
  size_t count = 0; napi_value self, result; Listener* listener = nullptr;
  napi_get_cb_info(env, info, &count, nullptr, &self, nullptr);
  if (napi_unwrap(env, self, reinterpret_cast<void**>(&listener)) != napi_ok || !listener)
    return fail(env, "LOCAL_PEER_TEST_OPTIONS");
  napi_create_uint32(env, listener->transient_attempts, &result); return result;
}
napi_value fail_next_start(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value arg; int32_t mode = 0;
  napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr);
  if (count != 1 || napi_get_value_int32(env, arg, &mode) != napi_ok || mode < 1 || mode > 13)
    return fail(env, "LOCAL_PEER_TEST_OPTIONS");
  next_start_fault = mode; napi_value result; napi_get_undefined(env, &result); return result;
}
napi_value signal_next_observations(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value arg; int32_t observations = 0;
  napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr);
  struct sigaction handler{}; handler.sa_handler = observed_signal; handler.sa_flags = SA_RESTART; sigemptyset(&handler.sa_mask);
  if (count != 1 || napi_get_value_int32(env, arg, &observations) != napi_ok || observations < 0 || observations > 64
      || sigaction(SIGRTMAX, &handler, nullptr) != 0) return fail(env, "LOCAL_PEER_TEST_OPTIONS");
  signalled_observations = static_cast<unsigned>(observations); napi_value result; napi_get_undefined(env, &result); return result;
}
napi_value observed_signals(napi_env env, napi_callback_info) {
  napi_value result; napi_create_uint32(env, static_cast<uint32_t>(handled_signals), &result); return result;
}
#endif
napi_value create_listener(napi_env env, napi_callback_info info) {
  size_t count = 6; napi_value args[6]; napi_valuetype type;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  size_t length = 0; double backlog = 0, retry_delay = 0, retry_limit = 0;
  if (count != 6 || napi_typeof(env, args[2], &type) != napi_ok || type != napi_function
      || napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok
      || napi_typeof(env, args[3], &type) != napi_ok || type != napi_function
      || !length || length >= sizeof(sockaddr_un::sun_path)
      || napi_get_value_double(env, args[1], &backlog) != napi_ok || !std::isfinite(backlog)
      || backlog < 1 || backlog > INT_MAX || backlog != std::floor(backlog)
      || napi_get_value_double(env, args[4], &retry_delay) != napi_ok || !std::isfinite(retry_delay)
      || retry_delay < 1 || retry_delay > INT_MAX || retry_delay != std::floor(retry_delay)
      || napi_get_value_double(env, args[5], &retry_limit) != napi_ok || !std::isfinite(retry_limit)
      || retry_limit < 1 || retry_limit > INT_MAX || retry_limit != std::floor(retry_limit)) return fail(env, "LOCAL_PEER_OPTIONS");
  sockaddr_un address{}; address.sun_family = AF_UNIX;
  napi_get_value_string_utf8(env, args[0], address.sun_path, sizeof(address.sun_path), &length);
  if (address.sun_path[0] != '/' || std::strlen(address.sun_path) != length) return fail(env, "LOCAL_PEER_OPTIONS");
  uv_loop_t* loop = nullptr;
  if (napi_get_uv_event_loop(env, &loop) != napi_ok) return fail(env, "LOCAL_PEER_LOOP");
  const int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
  if (fd < 0) return fail(env, "LOCAL_PEER_SOCKET");
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
  const int start_fault = next_start_fault; next_start_fault = 0;
#else
  constexpr int start_fault = 0;
#endif
  // The TS adapter validates the private parent. Keep the final name absent until 0600 and listening.
  OwnedPath owned;
  if (const char* error = publish_private_socket(fd, address.sun_path, static_cast<int>(backlog), owned, start_fault)) {
    ::close(fd); return fail(env, error);
  }
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
  if (start_fault == 3) {
    unlink(address.sun_path);
    const int replacement = open(address.sun_path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0600);
    if (replacement >= 0) {
      const char bytes[] = "replacement"; const auto written = write(replacement, bytes, sizeof(bytes) - 1);
      ::close(replacement);
      if (written != sizeof(bytes) - 1) { ::close(owned.identity_fd); ::close(fd); return fail(env, "LOCAL_PEER_TEST_SETUP"); }
    }
  }
#endif
  auto* listener = new Listener{env, owned}; listener->fd = fd;
  listener->transient_retry_delay_ms = static_cast<uint64_t>(retry_delay);
  listener->transient_retry_limit = static_cast<unsigned>(retry_limit);
  if (start_fault == 1 || start_fault == 3 || uv_poll_init_socket(loop, &listener->poll, fd) != 0) {
    remove_owned(owned); ::close(owned.identity_fd); ::close(fd); delete listener; return fail(env, "LOCAL_PEER_POLL");
  }
  listener->poll.data = listener;
  if (start_fault == 4 || uv_timer_init(loop, &listener->retry) != 0) {
    remove_owned(owned); ::close(listener->endpoint.identity_fd); listener->endpoint.identity_fd = -1;
    uv_close(reinterpret_cast<uv_handle_t*>(&listener->poll), [](uv_handle_t* handle) {
      auto* failed = static_cast<Listener*>(handle->data); ::close(failed->fd); delete failed;
    });
    return fail(env, "LOCAL_PEER_POLL");
  }
  listener->retry.data = listener;
  napi_value object; napi_create_object(env, &object);
  napi_wrap(env, object, listener, finalize, nullptr, nullptr);
  napi_create_reference(env, object, 1, &listener->self);
  napi_create_reference(env, args[2], 1, &listener->callback);
  napi_create_reference(env, args[3], 1, &listener->lifecycle);
  napi_add_async_cleanup_hook(env, cleanup, listener, &listener->cleanup);
  napi_property_descriptor method = {"close", nullptr, close_listener, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, object, 1, &method);
  napi_property_descriptor removal = {"removeEndpoint", nullptr, remove_endpoint, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, object, 1, &removal);
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
  napi_property_descriptor injection = {"__testFailNextReadable", nullptr, fail_next_readable, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, object, 1, &injection);
  napi_property_descriptor attempts = {"__testTransientAttempts", nullptr, transient_attempts, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, object, 1, &attempts);
#endif
  if (start_fault == 2 || uv_poll_start(&listener->poll, UV_READABLE, readable) != 0) {
    remove_owned(owned);
    // No wrapper is returned on failed startup: release inode custody now, not at a later GC.
    ::close(listener->endpoint.identity_fd); listener->endpoint.identity_fd = -1;
    stop(listener); return fail(env, "LOCAL_PEER_POLL");
  }
  return object;
}
napi_value connection_active(napi_env env, napi_callback_info info) {
  size_t count = 5; napi_value args[5];
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  double values[4]{}; bool valid = count == 4;
  for (size_t i = 0; valid && i < 4; i++) {
    valid = napi_get_value_double(env, args[i], &values[i]) == napi_ok && std::isfinite(values[i])
      && values[i] >= 0 && std::floor(values[i]) == values[i] && values[i] <= (i < 2 ? INT_MAX : UINT_MAX);
  }
  bool active = false;
  if (valid && values[1] > 0) {
    const int fd = static_cast<int>(values[0]); struct ucred peer{}; socklen_t length = sizeof(peer);
    if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &length) == 0 && length == sizeof(peer)
        && peer.pid == static_cast<pid_t>(values[1]) && peer.uid == static_cast<uid_t>(values[2]) && peer.gid == static_cast<gid_t>(values[3])) {
      struct pollfd descriptor{}; descriptor.fd = fd;
      // LIVENESS-EINTR: a handled signal arriving during the observation (SIGCHLD of a shell exit) made poll() fail with EINTR on a
      // healthy socket, which read as a gone peer and cancelled its turn. Catchable signals are blocked atomically for this one
      // zero-duration call and delivered when it returns: no retry, and every remaining failure still refuses.
      sigset_t blocked; sigfillset(&blocked);
      // HUP/ERR/NVAL are reported even with events=0. A normal request half-close is not HUP.
      active = observe(descriptor, &blocked) >= 0 && !(descriptor.revents & (POLLHUP | POLLERR | POLLNVAL));
    }
  }
  napi_value result; napi_get_boolean(env, active, &result); return result;
}
// Ledger custody (LEDGER-SINGLETON): an exclusive flock on a private single-link file. flock belongs to the open file
// description, so it is independent of the endpoint and the network namespace; the kernel frees it when the last descriptor
// closes, and O_CLOEXEC keeps exec'd children from inheriting it. Returns the locked descriptor, or null while another
// description holds the lock; the caller releases by closing the descriptor.
template<int Mode> napi_value lock_file(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value args[1]; napi_valuetype type;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  size_t length = 0;
  if (count != 1 || napi_typeof(env, args[0], &type) != napi_ok || type != napi_string
      || napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok || length == 0 || length >= PATH_MAX)
    return fail(env, "LOCAL_PEER_ARGUMENTS");
  std::string path(length + 1, '\0');
  napi_get_value_string_utf8(env, args[0], path.data(), path.size(), &length); path.resize(length);
  if (path.find('\0') != std::string::npos || path[0] != '/') return fail(env, "LOCAL_PEER_ARGUMENTS");
  const int fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NOCTTY, 0600);
  if (fd < 0) return fail(env, errno == ELOOP ? "LOCAL_PEER_LOCK_UNSAFE" : "LOCAL_PEER_LOCK");
  struct stat opened{};
  if (fstat(fd, &opened) != 0 || !S_ISREG(opened.st_mode) || opened.st_uid != geteuid()
      || (opened.st_mode & 0777) != 0600 || opened.st_nlink != 1) { ::close(fd); return fail(env, "LOCAL_PEER_LOCK_UNSAFE"); }
  int locked;
  do { locked = flock(fd, Mode | LOCK_NB); } while (locked != 0 && errno == EINTR);
  if (locked != 0) {
    const int error = errno; ::close(fd);
    if (error == EWOULDBLOCK) { napi_value busy; napi_get_null(env, &busy); return busy; }
    return fail(env, "LOCAL_PEER_LOCK");
  }
  // The path must still name the locked file: a file swapped in between open and lock is not this custody.
  struct stat linked{};
  if (lstat(path.c_str(), &linked) != 0 || !S_ISREG(linked.st_mode)
      || linked.st_dev != opened.st_dev || linked.st_ino != opened.st_ino) { ::close(fd); return fail(env, "LOCAL_PEER_LOCK_UNSAFE"); }
  napi_value result;
  if (napi_create_int32(env, fd, &result) != napi_ok) { ::close(fd); return fail(env, "LOCAL_PEER_LOCK"); }
  return result;
}
}
// U9-6 (SIWC worker bootstrap): this process becomes non-dumpable, so a same-uid process (a tool child) can no longer open its
// /proc/<pid>/{fd,mem,maps,environ} at all, not only attach to it. True only when the kernel reports the cleared flag.
static napi_value set_non_dumpable(napi_env env, napi_callback_info) {
  napi_value result;
  napi_get_boolean(env, prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) == 0 && prctl(PR_GET_DUMPABLE, 0, 0, 0, 0) == 0, &result);
  return result;
}
NAPI_MODULE_INIT() {
  napi_property_descriptor filesystem = {"filesystemIdentity", nullptr, filesystem_identity, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &filesystem);
  napi_property_descriptor dumpable = {"setNonDumpable", nullptr, set_non_dumpable, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &dumpable);
  napi_property_descriptor witness = {"isConnectionActive", nullptr, connection_active, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &witness);
  napi_property_descriptor method = {"createListener", nullptr, create_listener, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &method);
  napi_property_descriptor lock = {"lockFile", nullptr, lock_file<LOCK_EX>, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &lock);
  napi_property_descriptor shared = {"lockFileShared", nullptr, lock_file<LOCK_SH>, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &shared);
#ifdef DECKENT_LOCAL_PEER_TEST_FAULTS
  napi_property_descriptor injection = {"__testFailNextStart", nullptr, fail_next_start, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &injection);
  napi_property_descriptor signalled = {"__testSignalNextObservations", nullptr, signal_next_observations, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &signalled);
  napi_property_descriptor handled = {"__testHandledSignals", nullptr, observed_signals, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &handled);
#endif
  return exports;
}
