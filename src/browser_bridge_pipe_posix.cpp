// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_bridge_pipe.h"

#include "chrome_control_mcp/browser_bridge_security.h"
#include "chrome_control_mcp/error_out.h"
#include "chrome_control_mcp/native_messaging.h"
#include "chrome_control_mcp/posix_poll.h"
#include "chrome_control_mcp/posix_process_identity.h"

#include <QFile>
#include <QFileInfo>
#include <QtEndian>

#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstring>
#include <limits>
#include <mutex>
#include <system_error>
#include <thread>

#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>

#ifdef Q_OS_MACOS
#include <libproc.h>
#endif

namespace chrome_control_mcp {
namespace {

constexpr int kFrameHeaderBytes = 4;
constexpr int kAcceptRetryBackoffMs = 50;
constexpr int kChromeAncestorMaxDepth = 12;

using ReadEnd = BrowserBridgePipeServer::ReadEnd;
using IdlePeer = BrowserBridgePipeServer::IdlePeer;

void ignoreSigpipeOnce() {
  static std::once_flag once;
  std::call_once(once, [] {
    struct sigaction sa{};
    sa.sa_handler = SIG_IGN;
    sigemptyset(&sa.sa_mask);
    (void)sigaction(SIGPIPE, &sa, nullptr);
  });
}

void setNoSigpipe(int fd) {
#ifdef SO_NOSIGPIPE
  const int one = 1;
  (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#else
  (void)fd;
#endif
}

struct IoDeadline {
  std::chrono::steady_clock::time_point deadline;
  int cancel_fd{-1};
  int abort_fd{-1};
  // Zero leaves this a hard deadline, which is what the handshake and every
  // write want. Set, it makes the budget a SILENCE budget: bytes arriving push
  // the deadline out again, never past absolute_end.
  int refresh_ms{0};
  std::chrono::steady_clock::time_point absolute_end{};
  bool hit_ceiling{false};

  void noteProgress() {
    if (refresh_ms == 0) {
      return;
    }
    const auto next = std::chrono::steady_clock::now() +
                      std::chrono::milliseconds(refresh_ms);
    if (absolute_end.time_since_epoch().count() != 0 && next >= absolute_end) {
      deadline = absolute_end;
      hit_ceiling = true;
    } else {
      deadline = next;
    }
  }

  [[nodiscard]] int remainingMs() const {
    const auto now = std::chrono::steady_clock::now();
    if (now >= deadline) {
      return 0;
    }
    const auto remaining =
        std::chrono::ceil<std::chrono::milliseconds>(deadline - now);
    return static_cast<int>(
        std::min<qint64>(remaining.count(), std::numeric_limits<int>::max()));
  }
};

IoDeadline deadlineAfter(int milliseconds, int cancel_fd) {
  return {.deadline = std::chrono::steady_clock::now() +
                      std::chrono::milliseconds(std::max(0, milliseconds)),
          .cancel_fd = cancel_fd};
}

QString systemError(const QString &operation) {
  const std::error_code code(errno, std::generic_category());
  return QStringLiteral("%1 failed: %2")
      .arg(operation, QString::fromStdString(code.message()));
}

#ifndef __linux__
void setCloseOnExec(int fd) {
  // NOLINTNEXTLINE(cppcoreguidelines-pro-type-vararg) -- POSIX API is variadic.
  const int flags = fcntl(fd, F_GETFD);
  if (flags >= 0) {
    // POSIX fcntl is variadic.
    // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg)
    (void)fcntl(fd, F_SETFD,
                static_cast<int>(static_cast<unsigned int>(flags) |
                                 static_cast<unsigned int>(FD_CLOEXEC)));
    // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  }
}
#endif

#ifndef __linux__
void setNonBlocking(int fd) {
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg) -- POSIX fcntl is variadic.
  const int flags = fcntl(fd, F_GETFL);
  if (flags >= 0) {
    (void)fcntl(fd, F_SETFL,
                static_cast<int>(static_cast<unsigned int>(flags) |
                                 static_cast<unsigned int>(O_NONBLOCK)));
  }
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
}
#endif

ReadEnd awaitIo(int fd, short events, const IoDeadline &deadline) {
  while (true) {
    std::array<pollfd, 3> descriptors{pollfd{fd, events, 0}, pollfd{-1, 0, 0},
                                      pollfd{-1, 0, 0}};
    nfds_t count = 1;
    nfds_t cancel_index = 0;
    nfds_t abort_index = 0;
    if (deadline.cancel_fd >= 0) {
      cancel_index = count;
      descriptors.at(count++) = pollfd{deadline.cancel_fd, POLLIN, 0};
    }
    if (deadline.abort_fd >= 0) {
      abort_index = count;
      descriptors.at(count++) = pollfd{deadline.abort_fd, POLLIN, 0};
    }
    const int result = poll(descriptors.data(), count, deadline.remainingMs());
    if (result < 0 && errno == EINTR) {
      continue;
    }
    if (result == 0) {
      return ReadEnd::Silent;
    }
    if (result < 0) {
      return ReadEnd::Closed;
    }
    if (cancel_index > 0 &&
        pollReported(descriptors.at(cancel_index).revents, POLLIN)) {
      return ReadEnd::Cancelled;
    }
    if (abort_index > 0 &&
        pollReported(descriptors.at(abort_index).revents, POLLIN)) {
      return ReadEnd::Aborted;
    }
    if (pollReported(descriptors.at(0).revents, events)) {
      return ReadEnd::Complete;
    }
    if (pollReportedEnd(descriptors.at(0).revents)) {
      return ReadEnd::Closed;
    }
  }
}

bool waitForIo(int fd, short events, const IoDeadline &deadline) {
  return awaitIo(fd, events, deadline) == ReadEnd::Complete;
}

// Reads exactly @p size bytes, or says why it could not in @p end.
bool socketReadExact(int socket_fd, char *buffer, qsizetype size,
                     IoDeadline *deadline, ReadEnd *end = nullptr) {
  qsizetype offset = 0;
  const auto stop = [end](ReadEnd why) {
    if (end != nullptr) {
      *end = why;
    }
    return false;
  };
  while (offset < size) {
    const ReadEnd waited = awaitIo(socket_fd, POLLIN, *deadline);
    if (waited != ReadEnd::Complete) {
      return stop(waited);
    }
    // Analyzer loses track of the explicit unlock in serveConnected(); socket
    // I/O runs without mutex_ held.
    // NOLINTBEGIN(clang-analyzer-unix.BlockInCriticalSection)
    const ssize_t received =
        ::read(socket_fd, buffer + offset, static_cast<size_t>(size - offset));
    // NOLINTEND(clang-analyzer-unix.BlockInCriticalSection)
    if (received < 0 && errno == EINTR) {
      continue;
    }
    if (received <= 0) {
      return stop(ReadEnd::Closed); // end of stream, or the socket failed
    }
    offset += received;
    deadline->noteProgress(); // bytes arriving is not a peer gone quiet
  }
  return true;
}

bool socketWriteAll(int socket_fd, const char *buffer, qsizetype size,
                    const IoDeadline &deadline) {
  qsizetype offset = 0;
  while (offset < size) {
    if (!waitForIo(socket_fd, POLLOUT, deadline)) {
      return false;
    }
#ifdef MSG_NOSIGNAL
    constexpr int flags = MSG_NOSIGNAL;
#else
    constexpr int flags = 0;
#endif
    const ssize_t sent = ::send(socket_fd, buffer + offset,
                                static_cast<size_t>(size - offset), flags);
    if (sent < 0 && errno == EINTR) {
      continue;
    }
    if (sent <= 0) {
      return false;
    }
    offset += sent;
  }
  return true;
}

bool readFrame(
    int socket_fd, IoDeadline *deadline, QJsonObject *out,
    ReadEnd *end = nullptr,
    quint32 max_bytes = static_cast<quint32>(kMaxNativeMessageBytes)) {
  const auto malformed = [end]() {
    if (end != nullptr) {
      *end = ReadEnd::Malformed;
    }
    return false;
  };
  char header[kFrameHeaderBytes];
  if (!socketReadExact(socket_fd, header, kFrameHeaderBytes, deadline, end)) {
    return false;
  }
  const quint32 length =
      qFromLittleEndian<quint32>(reinterpret_cast<const uchar *>(header));
  if (length == 0 || length > max_bytes) {
    return malformed();
  }
  QByteArray body(static_cast<qsizetype>(length), Qt::Uninitialized);
  if (!socketReadExact(socket_fd, body.data(), body.size(), deadline, end)) {
    return false;
  }
  if (!parseFrameBody(body, out)) {
    return malformed();
  }
  return true;
}

bool writeFrame(int socket_fd, const QJsonObject &message,
                const IoDeadline &deadline) {
  const QByteArray frame = encodeFrame(message);
  if (frame.isEmpty()) {
    return false;
  }
  return socketWriteAll(socket_fd, frame.constData(), frame.size(), deadline);
}

// Whether a failed non-blocking peek only means "nothing there after all".
bool peekWouldBlock(int error) {
#if EAGAIN == EWOULDBLOCK
  return error == EAGAIN;
#else
  return error == EAGAIN || error == EWOULDBLOCK;
#endif
}

// Look at an idle connection without reading from it.
IdlePeer checkIdleSocket(int socket_fd) {
  pollfd watched{socket_fd, POLLIN, 0};
  int ready = ::poll(&watched, 1, 0);
  while (ready < 0 && errno == EINTR) {
    ready = ::poll(&watched, 1, 0);
  }
  if (ready <= 0) {
    // Nothing to report -- or poll itself failed, which says nothing about the
    // peer. The next check asks again.
    return IdlePeer::Present;
  }
  if (pollReportedEnd(watched.revents)) {
    return IdlePeer::Gone;
  }
  if (!pollReported(watched.revents, POLLIN)) {
    return IdlePeer::Present;
  }
  // Readable is either bytes or end-of-stream, and the platforms disagree on
  // which they flag: Linux raises POLLHUP for a stream socket whose peer has
  // closed, macOS may only mark it readable. A one-byte peek tells them apart.
  char probe = 0;
  // Runs with mutex_ released (see serveConnected); the analyzer loses track
  // of the explicit unlock there, as it does for the reads above.
  // NOLINTBEGIN(clang-analyzer-unix.BlockInCriticalSection)
  ssize_t peeked = ::recv(socket_fd, &probe, 1, MSG_PEEK | MSG_DONTWAIT);
  while (peeked < 0 && errno == EINTR) {
    peeked = ::recv(socket_fd, &probe, 1, MSG_PEEK | MSG_DONTWAIT);
  }
  // NOLINTEND(clang-analyzer-unix.BlockInCriticalSection)
  if (peeked > 0) {
    return IdlePeer::Talking;
  }
  if (peeked == 0) {
    return IdlePeer::Gone; // orderly end-of-stream: the relay closed its end
  }
  return peekWouldBlock(errno) ? IdlePeer::Present : IdlePeer::Gone;
}

enum class ConnectResult : std::uint8_t { Connected, Shutdown, Error };

struct AcceptedConnection {
  ConnectResult result{ConnectResult::Error};
  int fd{-1};
};

AcceptedConnection acceptConnection(int listener_fd, int shutdown_fd) {
  while (true) {
    pollfd descriptors[2]{{listener_fd, POLLIN, 0}, {shutdown_fd, POLLIN, 0}};
    const int ready = poll(descriptors, 2, -1);
    if (ready < 0 && errno == EINTR) {
      continue;
    }
    if (ready <= 0) {
      return {};
    }
    if (pollReported(descriptors[1].revents, POLLIN)) {
      return {.result = ConnectResult::Shutdown};
    }
    if (!pollReported(descriptors[0].revents, POLLIN)) {
      return {};
    }
#ifdef __linux__
    const int client = accept4(listener_fd, nullptr, nullptr, SOCK_CLOEXEC);
#else
    const int client = accept(listener_fd, nullptr, nullptr);
#endif
    if (client < 0 && errno == EINTR) {
      continue;
    }
    if (client < 0) {
      return {};
    }
#ifndef __linux__
    setCloseOnExec(client);
#endif
    setNoSigpipe(client);
    return {.result = ConnectResult::Connected, .fd = client};
  }
}

pid_t parentPid(pid_t pid) {
#ifdef Q_OS_LINUX
  QFile statFile(QStringLiteral("/proc/%1/stat").arg(pid));
  if (!statFile.open(QIODevice::ReadOnly)) {
    return -1;
  }
  const QByteArray stat = statFile.readAll();
  const qsizetype closeParen = stat.lastIndexOf(')');
  if (closeParen < 0) {
    return -1;
  }
  const QList<QByteArray> fields = stat.mid(closeParen + 2).split(' ');
  bool ok = false;
  const qlonglong parent =
      fields.size() > 1 ? fields.at(1).toLongLong(&ok) : -1;
  return ok ? static_cast<pid_t>(parent) : -1;
#elif defined(Q_OS_MACOS)
  proc_bsdinfo info{};
  const int bytes = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info));
  return bytes == sizeof(info) ? static_cast<pid_t>(info.pbi_ppid) : -1;
#else
  (void)pid;
  return -1;
#endif
}

bool chromeProcessName(const QString &path) {
  QString cleaned = path;
#ifdef Q_OS_LINUX
  if (cleaned.endsWith(QLatin1String(" (deleted)"))) {
    cleaned.chop(10);
  }
#endif
  const QString name = QFileInfo(cleaned).fileName().toLower();
  return name == QLatin1String("chrome") ||
         name == QLatin1String("chrome-wrapper") ||
         name == QLatin1String("google-chrome") ||
         name == QLatin1String("google-chrome-stable") ||
         name == QLatin1String("google-chrome-beta") ||
         name == QLatin1String("google-chrome-unstable") ||
         name == QLatin1String("chromium") ||
         name == QLatin1String("chromium-browser") ||
         name == QLatin1String("google chrome") ||
         name == QLatin1String("google chrome beta") ||
         name == QLatin1String("google chrome dev") ||
         name == QLatin1String("google chrome canary") ||
         name == QLatin1String("google chrome for testing") ||
         name == QLatin1String("msedge") ||
         name == QLatin1String("microsoft-edge") ||
         name == QLatin1String("microsoft-edge-stable") ||
         name == QLatin1String("microsoft-edge-beta") ||
         name == QLatin1String("microsoft-edge-dev") ||
         name == QLatin1String("microsoft edge") ||
         name == QLatin1String("microsoft edge beta") ||
         name == QLatin1String("microsoft edge dev") ||
         name == QLatin1String("brave") ||
         name == QLatin1String("brave-browser") ||
         name == QLatin1String("brave-browser-stable") ||
         name == QLatin1String("brave browser") ||
         name == QLatin1String("brave browser beta");
}

// The nearest Chrome process above @p pid -- for a relay, the browser that
// started it -- or 0.
pid_t chromeAncestor(pid_t pid) {
  pid_t current = pid;
  for (int depth = 0; depth < kChromeAncestorMaxDepth && current > 1; ++depth) {
    current = parentPid(current);
    // cppcheck does not expand Qt's Q_OS_LINUX macro, so it only sees the
    // fallback branch of parentPid() returning -1.
    // cppcheck-suppress knownConditionTrueFalse
    if (current <= 1) {
      return 0;
    }
    if (chromeProcessName(processImage(current))) {
      return current;
    }
  }
  return 0;
}

} // namespace

bool liveBridgeOwnerExists(const QString &rendezvous_path) {
  RendezvousRecord record;
  if (!readRendezvousRecord(rendezvous_path, &record, nullptr)) {
    return false;
  }
  if (record.app_pid == currentProcessId()) {
    return false;
  }
  return isOwnExecutable(static_cast<pid_t>(record.app_pid));
}

bool BrowserBridgePipeServer::browserProcessAlive(quint64 pid) {
  if (pid == 0 ||
      pid > static_cast<quint64>(std::numeric_limits<pid_t>::max())) {
    return false;
  }
  // Signal 0 checks for existence without sending anything; EPERM is a
  // process that exists but belongs to someone else.
  return ::kill(static_cast<pid_t>(pid), 0) == 0 || errno == EPERM;
}

bool BrowserBridgePipeServer::createPipeResources(QString *error) {
  ignoreSigpipeOnce();
  if (rendezvous_path_.isEmpty()) {
    if (error != nullptr) {
      *error = rendezvous_error_;
    }
    return false;
  }
  // Records a departed server left behind are nobody's, and a relay searching
  // them wastes a connection attempt on each. Clear them before deciding
  // whether anyone is actually here.
  (void)sweepStaleRendezvousRecords(rendezvous_path_);
  pipe_name_ = browserBridgePipeName(error);
  if (pipe_name_.isEmpty()) {
    return false;
  }
  const QByteArray endpoint = QFile::encodeName(pipe_name_);
  if (endpoint.size() >=
      static_cast<qsizetype>(sizeof(sockaddr_un::sun_path))) {
    setError(
        error,
        QStringLiteral("Bridge socket path is too long: %1").arg(pipe_name_));
    return false;
  }

#ifdef __linux__
  listener_fd_ = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
#else
  listener_fd_ = socket(AF_UNIX, SOCK_STREAM, 0);
#endif
  if (listener_fd_ < 0) {
    setError(error, systemError(QStringLiteral("socket")));
    return false;
  }
#ifndef __linux__
  setCloseOnExec(listener_fd_);
#endif

  sockaddr_un address{};
  address.sun_family = AF_UNIX;
  std::memcpy(address.sun_path, endpoint.constData(),
              static_cast<size_t>(endpoint.size() + 1));
  // A backlog for every profile's relay arriving at once, with room for one
  // more being turned away. Only unlink pipe_name_ on failure if bind() itself
  // created it so an EADDRINUSE collision never deletes another owner's socket.
  const bool bound = bind(listener_fd_, reinterpret_cast<sockaddr *>(&address),
                          sizeof(address)) == 0;
  if (!bound || chmod(endpoint.constData(), S_IRUSR | S_IWUSR) != 0 ||
      listen(listener_fd_, kMaxBridgeConnections + 2) != 0) {
    setError(error, systemError(QStringLiteral("bind/listen")));
    close(listener_fd_);
    listener_fd_ = -1;
    if (bound) {
      QFile::remove(pipe_name_);
    }
    return false;
  }

#ifdef __linux__
  const int pipe_res = pipe2(shutdown_pipe_, O_CLOEXEC);
#else
  const int pipe_res = pipe(shutdown_pipe_);
#endif
  if (pipe_res != 0) {
    setError(error, systemError(QStringLiteral("pipe")));
    close(listener_fd_);
    listener_fd_ = -1;
    QFile::remove(pipe_name_);
    return false;
  }
#ifndef __linux__
  setCloseOnExec(shutdown_pipe_[0]);
  setCloseOnExec(shutdown_pipe_[1]);
#endif

  token_ = generateBridgeToken();
  const RendezvousRecord record{pipe_name_, token_, options_.protocol,
                                static_cast<qint64>(getpid())};
  if (!writeRendezvousRecord(rendezvous_path_, record, error)) {
    close(listener_fd_);
    listener_fd_ = -1;
    close(shutdown_pipe_[0]);
    close(shutdown_pipe_[1]);
    shutdown_pipe_[0] = -1;
    shutdown_pipe_[1] = -1;
    QFile::remove(pipe_name_);
    return false;
  }
  return true;
}

bool BrowserBridgePipeServer::start(QString *error) {
  const std::lock_guard<std::mutex> lifecycle(lifecycle_mutex_);
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    if (running_) {
      setError(error, QStringLiteral("Bridge IPC server is already running"));
      return false;
    }
  }
  if (thread_.joinable()) {
    thread_.join();
  }
  if (!createPipeResources(error)) {
    return false;
  }
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    running_ = true;
  }
  stop_done_ = false;
  try {
    thread_ = std::thread([this] { run(); });
  } catch (const std::system_error &ex) {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      running_ = false;
    }
    stop_done_ = true;
    close(listener_fd_);
    listener_fd_ = -1;
    for (int &fd : shutdown_pipe_) {
      if (fd >= 0) {
        close(fd);
        fd = -1;
      }
    }
    QFile::remove(rendezvous_path_);
    QFile::remove(pipe_name_);
    setError(error, QStringLiteral("Cannot start bridge accept thread: %1")
                        .arg(QString::fromLocal8Bit(ex.what())));
    return false;
  }
  return true;
}

void BrowserBridgePipeServer::stop() {
  const std::lock_guard<std::mutex> lifecycle(lifecycle_mutex_);
  if (stop_done_) {
    return;
  }
  stop_done_ = true;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    running_ = false;
  }
  if (shutdown_pipe_[1] >= 0) {
    const char wake = 1;
    ssize_t wake_result = ::write(shutdown_pipe_[1], &wake, 1);
    while (wake_result < 0 && errno == EINTR) {
      wake_result = ::write(shutdown_pipe_[1], &wake, 1);
    }
    // The pipe is only a best-effort wakeup, and it stays readable: every
    // thread polling it wakes. stop() closes it after joining, so a full or
    // already-closed descriptor requires no recovery here.
    (void)wake_result;
  }
  cv_.notify_all();
  if (thread_.joinable()) {
    thread_.join();
  }
  // Every connection thread sees running_ false or its I/O woken by the
  // shutdown pipe, closes its own socket, and ends.
  std::vector<ConnectionPtr> remaining;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    remaining.swap(connections_);
  }
  for (const ConnectionPtr &connection : remaining) {
    if (connection->thread.joinable()) {
      connection->thread.join();
    }
  }
  if (listener_fd_ >= 0) {
    close(listener_fd_);
    listener_fd_ = -1;
  }
  for (int &fd : shutdown_pipe_) {
    if (fd >= 0) {
      close(fd);
      fd = -1;
    }
  }
  // Only remove the rendezvous record if it still advertises THIS process. A
  // second instance that stood down never owned it, and a peer server may have
  // (re)claimed it; deleting another instance's record would orphan the socket
  // the relay is bound to. Our own listener socket (pipe_name_, empty when we
  // stood down) is always ours to clean up.
  RendezvousRecord current;
  if (readRendezvousRecord(rendezvous_path_, &current, nullptr) &&
      current.app_pid == static_cast<qint64>(getpid())) {
    QFile::remove(rendezvous_path_);
  }
  QFile::remove(pipe_name_);
}

void BrowserBridgePipeServer::run() {
  while (true) {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      if (!running_) {
        return;
      }
    }
    reapFinished();
    const AcceptedConnection accepted =
        acceptConnection(listener_fd_, shutdown_pipe_[0]);
    if (accepted.result == ConnectResult::Shutdown) {
      return;
    }
    if (accepted.result == ConnectResult::Error) {
      std::this_thread::sleep_for(
          std::chrono::milliseconds(kAcceptRetryBackoffMs));
      continue;
    }
    const auto connection = std::make_shared<Connection>();
    connection->handle = accepted.fd;
    bool spawned = false;
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      if (running_ && connections_.size() <
                          static_cast<size_t>(kMaxBridgeConnections) + 2) {
        connection->id = ++next_connection_id_;
        connections_.push_back(connection);
        try {
          connection->thread =
              std::thread([this, connection] { serveConnection(connection); });
          spawned = true;
        } catch (const std::system_error &) {
          connections_.pop_back();
        }
      }
    }
    if (!spawned) {
      close(connection->handle);
      connection->handle = -1;
      std::this_thread::sleep_for(
          std::chrono::milliseconds(kAcceptRetryBackoffMs));
    }
  }
}

void BrowserBridgePipeServer::initConnectionIo(Connection &connection) {
#ifdef __linux__
  const int res = pipe2(connection.cancel_pipe, O_CLOEXEC | O_NONBLOCK);
#else
  const int res = pipe(connection.cancel_pipe);
#endif
  if (res != 0) {
    connection.cancel_pipe[0] = -1;
    connection.cancel_pipe[1] = -1;
    return;
  }
#ifndef __linux__
  setCloseOnExec(connection.cancel_pipe[0]);
  setCloseOnExec(connection.cancel_pipe[1]);
  setNonBlocking(connection.cancel_pipe[0]);
  setNonBlocking(connection.cancel_pipe[1]);
#endif
}

void BrowserBridgePipeServer::signalConnectionCancel(Connection &connection) {
  if (connection.cancel_pipe[1] < 0) {
    return;
  }
  const char wake = 'c';
  ssize_t res = ::write(connection.cancel_pipe[1], &wake, 1);
  while (res < 0 && errno == EINTR) {
    res = ::write(connection.cancel_pipe[1], &wake, 1);
  }
  (void)res;
}

void BrowserBridgePipeServer::resetConnectionCancel(Connection &connection) {
  if (connection.cancel_pipe[0] < 0) {
    return;
  }
  std::array<char, 64> sink{};
  while (true) {
    const ssize_t n =
        ::read(connection.cancel_pipe[0], sink.data(), sink.size());
    if (n > 0) {
      continue;
    }
    if (n < 0 && errno == EINTR) {
      continue;
    }
    break;
  }
}

void BrowserBridgePipeServer::closeConnectionCancel(Connection &connection) {
  for (int &fd : connection.cancel_pipe) {
    if (fd >= 0) {
      close(fd);
      fd = -1;
    }
  }
}

void BrowserBridgePipeServer::closeConnectionHandle(Connection &connection) {
  close(connection.handle);
  connection.handle = -1;
}

bool BrowserBridgePipeServer::preHandshakePeerCheck(NativeIpcHandle handle) {
  // Check kernel peer credentials before reading untrusted bytes from the
  // socket so another user cannot allocate memory or stall a worker thread.
  const PeerIdentity initial_peer = peerIdentity(handle);
  return initial_peer.pid > 0 && initial_peer.uid == geteuid();
}

BrowserBridgePipeServer::IdlePeer
BrowserBridgePipeServer::idlePeerState(NativeIpcHandle handle) {
  return checkIdleSocket(handle);
}

bool BrowserBridgePipeServer::readPipeFrame(const Connection &connection,
                                            ReadBudget *budget,
                                            QJsonObject *out, ReadEnd *end,
                                            quint32 max_bytes,
                                            bool honor_cancel) const {
  IoDeadline deadline = deadlineAfter(budget->timeout_ms, shutdown_pipe_[0]);
  deadline.abort_fd = honor_cancel ? connection.cancel_pipe[0] : -1;
  deadline.refresh_ms = budget->refresh_ms;
  deadline.absolute_end = budget->absolute_end;
  const bool ok = readFrame(connection.handle, &deadline, out, end, max_bytes);
  if (deadline.hit_ceiling) {
    budget->hit_ceiling = true;
  }
  return ok;
}

bool BrowserBridgePipeServer::writePipeFrame(const Connection &connection,
                                             const QJsonObject &message,
                                             int timeout_ms) const {
  const IoDeadline deadline = deadlineAfter(timeout_ms, shutdown_pipe_[0]);
  return writeFrame(connection.handle, message, deadline);
}

bool BrowserBridgePipeServer::verifyPeer(NativeIpcHandle handle,
                                         quint64 *browser_pid,
                                         QString *why) const {
  const PeerIdentity peer = peerIdentity(handle);
  if (peer.pid <= 0 || peer.uid != geteuid()) {
    *why = QStringLiteral("client identity does not match the current user");
    return false;
  }
  if (!isOwnExecutable(peer.pid)) {
    *why = QStringLiteral("client is not the bridge binary");
    return false;
  }
  if (options_.require_chrome_ancestor) {
    const pid_t chrome = chromeAncestor(peer.pid);
    if (chrome <= 0) {
      *why = QStringLiteral("client was not launched by Chrome");
      return false;
    }
    *browser_pid = static_cast<quint64>(chrome);
  }
  return true;
}

} // namespace chrome_control_mcp
