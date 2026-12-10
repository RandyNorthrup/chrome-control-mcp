// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_bridge_relay.h"

#include "chrome_control_mcp/browser_bridge_security.h"
#include "chrome_control_mcp/error_out.h"
#include "chrome_control_mcp/native_messaging.h"
#include "chrome_control_mcp/posix_poll.h"
#include "chrome_control_mcp/posix_process_identity.h"

#include <QByteArray>
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>

#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <csignal>
#include <cstring>
#include <memory>
#include <mutex>
#include <system_error>
#include <thread>

#include <fcntl.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>

namespace chrome_control_mcp {
namespace {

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

#ifndef __linux__
void setCloseOnExec(int fd) {
  // NOLINTNEXTLINE(cppcoreguidelines-pro-type-vararg) -- POSIX fcntl is
  // variadic.
  const int flags = fcntl(fd, F_GETFD);
  if (flags >= 0) {
    // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg)
    (void)fcntl(fd, F_SETFD,
                static_cast<int>(static_cast<unsigned int>(flags) |
                                 static_cast<unsigned int>(FD_CLOEXEC)));
    // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  }
}
#endif

QString errnoText(int value) {
  return QString::fromStdString(
      std::error_code(value, std::generic_category()).message());
}

bool socketReadExact(int socket_fd, char *buffer, qsizetype size) {
  qsizetype offset = 0;
  while (offset < size) {
    const ssize_t received =
        ::read(socket_fd, buffer + offset, static_cast<size_t>(size - offset));
    if (received < 0 && errno == EINTR) {
      continue;
    }
    if (received <= 0) {
      return false;
    }
    offset += received;
  }
  return true;
}

bool socketWriteAll(int socket_fd, const char *buffer, qsizetype size) {
  qsizetype offset = 0;
  while (offset < size) {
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

// A pipe the reply's reader writes one byte to once the reply is in, so the
// loop waiting on the bridge socket wakes for it at once. Without it every
// exchange waited out the rest of that loop's 25 ms look at the socket: replies
// measured 26, 51, 76 and 101 ms, whole ticks, however fast the extension was.
// A pipe that cannot be made leaves the loop as it was, on its tick.
class WakePipe {
public:
  WakePipe() {
#ifdef __linux__
    if (::pipe2(ends_.data(), O_CLOEXEC | O_NONBLOCK) != 0) {
      ends_ = {-1, -1};
    }
#else
    if (::pipe(ends_.data()) != 0) {
      ends_ = {-1, -1};
    } else {
      setCloseOnExec(ends_.at(0));
      setCloseOnExec(ends_.at(1));
      for (const int end : ends_) {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-vararg)
        const int flags = fcntl(end, F_GETFL);
        if (flags >= 0) {
          // NOLINTNEXTLINE(cppcoreguidelines-pro-type-vararg)
          (void)fcntl(end, F_SETFL, flags | O_NONBLOCK);
        }
      }
    }
#endif
  }
  WakePipe(const WakePipe &) = delete;
  WakePipe &operator=(const WakePipe &) = delete;
  WakePipe(WakePipe &&) = delete;
  WakePipe &operator=(WakePipe &&) = delete;
  ~WakePipe() {
    for (const int end : ends_) {
      if (end >= 0) {
        ::close(end);
      }
    }
  }
  [[nodiscard]] int readEnd() const { return ends_.at(0); }
  void wake() const {
    if (ends_.at(1) >= 0) {
      const char byte = 1;
      // One byte is all it takes; a pipe full of them still wakes the loop, so
      // a short or failed write changes nothing. ends_[1] is O_NONBLOCK.
      // NOLINTBEGIN(clang-analyzer-unix.BlockInCriticalSection)
      [[maybe_unused]] const ssize_t written = ::write(ends_.at(1), &byte, 1);
      // NOLINTEND(clang-analyzer-unix.BlockInCriticalSection)
    }
  }
  void drain() const {
    if (ends_.at(0) < 0) {
      return;
    }
    std::array<char, 64> scratch{};
    while (true) {
      // WakePipe ends_[0] is O_NONBLOCK and callers hold no mutex.
      // NOLINTBEGIN(clang-analyzer-unix.BlockInCriticalSection)
      const ssize_t got = ::read(ends_.at(0), scratch.data(), scratch.size());
      // NOLINTEND(clang-analyzer-unix.BlockInCriticalSection)
      if (got > 0) {
        continue;
      }
      if (got < 0 && errno == EINTR) {
        continue;
      }
      break;
    }
  }

private:
  std::array<int, 2> ends_{-1, -1};
};

} // namespace

bool awaitBrowserReply(NativeIpcHandle pipe, const BrowserReadFn &browser_read,
                       const BrowserWriteFn &browser_write, QJsonObject *reply,
                       std::chrono::milliseconds cancel_poll) {
  std::atomic<bool> finished{false};
  bool readOk = false;
  RelayProgressQueue progress;
  const WakePipe replied;
  std::thread reader([&] {
    readOk = readBrowserReplyPastProgress(browser_read, &progress, reply);
    finished.store(true, std::memory_order_release);
    replied.wake();
  });

  bool socketOk = true;
  bool cancelSent = false;
  bool browserWriteFailed = false;
  while (!finished.load(std::memory_order_acquire)) {
    // Forwarded from the thread that owns the socket, never from the one that
    // read them; the ownership split is what makes this safe without
    // cancellable I/O.
    if (!drainProgressToPipe(pipe, &progress)) {
      socketOk = false;
      break;
    }
    // The socket for a cancel, and the wake pipe for the reply. The tick still
    // bounds the wait, so progress queued by the reader is forwarded as before.
    std::array<pollfd, 2> descriptors{pollfd{pipe, POLLIN, 0},
                                      pollfd{replied.readEnd(), POLLIN, 0}};
    const nfds_t watched = replied.readEnd() >= 0 ? 2 : 1;
    const int ready = poll(descriptors.data(), watched,
                           static_cast<int>(cancel_poll.count()));
    if (ready < 0 && errno == EINTR) {
      continue;
    }
    if (ready < 0) {
      socketOk = false;
      break;
    }
    if (ready == 0) {
      continue;
    }
    const pollfd &socket = descriptors.at(0);
    // Check POLLIN before POLLHUP/POLLERR: if the server wrote a cancel frame
    // and closed its end immediately, both flags can arrive together and the
    // cancel must still be drained and forwarded.
    if (pollReported(socket.revents, POLLIN)) {
      QJsonObject frame;
      if (!relayReadPipeFrame(pipe, &frame) ||
          frame.value(QStringLiteral("type")).toString() !=
              QLatin1String("cancel")) {
        socketOk = false;
        break;
      }
      if (!browser_write(frame)) {
        browserWriteFailed = true;
        socketOk = false;
        break;
      }
      cancelSent = true;
      continue;
    }
    if (pollReportedEnd(socket.revents)) {
      socketOk = false;
      break;
    }
  }

  if (!socketOk && !cancelSent && !browserWriteFailed &&
      !finished.load(std::memory_order_acquire)) {
    (void)browser_write(
        QJsonObject{{QStringLiteral("type"), QStringLiteral("cancel")}});
  }

  reader.join();
  return socketOk && readOk;
}

bool awaitRawBrowserReply(NativeIpcHandle pipe,
                          const BrowserRawReadFn &browser_read,
                          const BrowserRawWriteFn &browser_write,
                          QByteArray *reply,
                          std::chrono::milliseconds cancel_poll) {
  std::atomic<bool> finished{false};
  bool read_ok = false;
  RelayRawProgressQueue progress;
  const WakePipe replied;
  std::thread reader([&] {
    read_ok = readRawBrowserReplyPastProgress(browser_read, &progress, reply);
    finished.store(true, std::memory_order_release);
    replied.wake();
  });

  bool socket_ok = true;
  bool cancel_sent = false;
  bool browser_write_failed = false;
  while (!finished.load(std::memory_order_acquire)) {
    if (!drainRawProgressToPipe(pipe, &progress)) {
      socket_ok = false;
      break;
    }
    std::array<pollfd, 2> descriptors{pollfd{pipe, POLLIN, 0},
                                      pollfd{replied.readEnd(), POLLIN, 0}};
    const nfds_t watched = replied.readEnd() >= 0 ? 2 : 1;
    const int ready = poll(descriptors.data(), watched,
                           static_cast<int>(cancel_poll.count()));
    if (ready < 0 && errno == EINTR) {
      continue;
    }
    if (ready < 0) {
      socket_ok = false;
      break;
    }
    if (ready == 0) {
      continue;
    }
    const pollfd &socket = descriptors.at(0);
    if (pollReported(socket.revents, POLLIN)) {
      QByteArray raw_frame;
      if (!relayReadRawPipeFrame(
              pipe, &raw_frame, static_cast<quint32>(kMaxHostToBrowserBytes)) ||
          !relayRawFrameIsCancel(raw_frame)) {
        socket_ok = false;
        break;
      }
      if (!browser_write(raw_frame)) {
        browser_write_failed = true;
        socket_ok = false;
        break;
      }
      cancel_sent = true;
      continue;
    }
    if (pollReportedEnd(socket.revents)) {
      socket_ok = false;
      break;
    }
  }

  if (!socket_ok && !cancel_sent && !browser_write_failed &&
      !finished.load(std::memory_order_acquire)) {
    (void)browser_write(encodeFrame(
        QJsonObject{{QStringLiteral("type"), QStringLiteral("cancel")}}));
  }

  reader.join();
  return socket_ok && read_ok;
}

void runRawRelayLoop(NativeIpcHandle pipe, const BrowserRawReadFn &browser_read,
                     const BrowserRawWriteFn &browser_write,
                     std::chrono::milliseconds cancel_poll,
                     std::chrono::milliseconds abandon_timeout,
                     bool *reader_detached) {
  if (reader_detached != nullptr) {
    *reader_detached = false;
  }
  // Heap-own shared worker state so an unresponsive extension cannot deadlock
  // shutdown once the bridge socket closes mid-exchange.
  struct RawRelayState {
    explicit RawRelayState(BrowserRawReadFn read_fn)
        : browser_read(std::move(read_fn)) {}
    BrowserRawReadFn browser_read;
    std::mutex mutex;
    std::condition_variable cv;
    std::atomic<bool> stop{false};
    bool work_ready{false};
    bool read_ok{false};
    std::atomic<bool> finished{true};
    QByteArray raw_reply;
    RelayRawProgressQueue progress;
    WakePipe replied;
  };
  const auto state = std::make_shared<RawRelayState>(browser_read);

  std::thread reader([state] {
    while (true) {
      {
        std::unique_lock<std::mutex> lock(state->mutex);
        state->cv.wait(lock, [&] {
          return state->work_ready ||
                 state->stop.load(std::memory_order_acquire);
        });
        if (state->stop.load(std::memory_order_acquire)) {
          return;
        }
        state->work_ready = false;
      }
      QByteArray local_reply;
      const bool ok = readRawBrowserReplyPastProgress(
          state->browser_read, &state->progress, &local_reply, &state->stop);
      {
        const std::lock_guard<std::mutex> lock(state->mutex);
        if (!state->stop.load(std::memory_order_acquire)) {
          state->raw_reply = std::move(local_reply);
        }
        state->read_ok = ok;
        state->finished.store(true, std::memory_order_release);
        // Signal inside state->mutex (ends_[1] is O_NONBLOCK) so it strictly
        // happens-before the pump acquires state->mutex and drains for the next
        // command.
        state->replied.wake();
      }
      state->cv.notify_one();
    }
  });

  const auto stop_reader = [&] {
    {
      const std::lock_guard<std::mutex> lock(state->mutex);
      state->stop.store(true, std::memory_order_release);
    }
    state->cv.notify_one();
    if (reader.joinable()) {
      reader.join();
    }
  };

  while (true) {
    QByteArray raw_command;
    if (!relayReadRawPipeFrame(pipe, &raw_command,
                               static_cast<quint32>(kMaxHostToBrowserBytes))) {
      break;
    }
    if (!browser_write(raw_command)) {
      break;
    }
    // Reset per-exchange progress and wake the idle worker thread for the
    // matching browser reply.
    {
      const std::lock_guard<std::mutex> progress_lock(state->progress.m_mutex);
      state->progress.m_frames.clear();
      state->progress.m_seen = 0;
    }
    state->replied.drain();
    state->finished.store(false, std::memory_order_release);
    {
      const std::lock_guard<std::mutex> lock(state->mutex);
      state->raw_reply.clear();
      state->read_ok = false;
      state->work_ready = true;
    }
    state->cv.notify_one();

    // Poll the bridge socket for cancel frames and the shared wake pipe for
    // instant reply notification, forwarding any queued progress beats.
    bool socket_ok = true;
    bool cancel_sent = false;
    bool browser_write_failed = false;
    while (!state->finished.load(std::memory_order_acquire)) {
      if (!drainRawProgressToPipe(pipe, &state->progress)) {
        socket_ok = false;
        break;
      }
      std::array<pollfd, 2> descriptors{
          pollfd{pipe, POLLIN, 0}, pollfd{state->replied.readEnd(), POLLIN, 0}};
      const nfds_t watched = state->replied.readEnd() >= 0 ? 2 : 1;
      const int ready = poll(descriptors.data(), watched,
                             static_cast<int>(cancel_poll.count()));
      if (ready < 0 && errno == EINTR) {
        continue;
      }
      if (ready < 0) {
        socket_ok = false;
        break;
      }
      if (ready == 0) {
        continue;
      }
      const pollfd &socket = descriptors.at(0);
      if (pollReported(socket.revents, POLLIN)) {
        QByteArray raw_frame;
        if (!relayReadRawPipeFrame(
                pipe, &raw_frame,
                static_cast<quint32>(kMaxHostToBrowserBytes)) ||
            !relayRawFrameIsCancel(raw_frame)) {
          socket_ok = false;
          break;
        }
        if (!browser_write(raw_frame)) {
          browser_write_failed = true;
          socket_ok = false;
          break;
        }
        cancel_sent = true;
        continue;
      }
      if (pollReportedEnd(socket.revents)) {
        socket_ok = false;
        break;
      }
      // Defense-in-depth: drain a readable wake pipe if the loop has not yet
      // observed finished so poll() can never busy-spin on a stale byte.
      if (watched > 1 && pollReported(descriptors.at(1).revents, POLLIN) &&
          !state->finished.load(std::memory_order_acquire)) {
        state->replied.drain();
      }
    }

    if (!socket_ok && !cancel_sent && !browser_write_failed &&
        !state->finished.load(std::memory_order_acquire)) {
      (void)browser_write(encodeFrame(
          QJsonObject{{QStringLiteral("type"), QStringLiteral("cancel")}}));
    }

    bool exchange_read_ok = false;
    bool timed_out = false;
    QByteArray reply_to_send;
    {
      std::unique_lock<std::mutex> lock(state->mutex);
      const auto done = [&] {
        return state->finished.load(std::memory_order_acquire);
      };
      if (socket_ok) {
        state->cv.wait(lock, done);
      } else if (!state->cv.wait_for(lock, abandon_timeout, done)) {
        state->stop.store(true, std::memory_order_release);
        timed_out = true;
      }
      if (!timed_out) {
        exchange_read_ok = state->read_ok;
        if (socket_ok && exchange_read_ok) {
          reply_to_send = std::move(state->raw_reply);
        }
      }
    }
    if (timed_out) {
      reader.detach();
      if (reader_detached != nullptr) {
        *reader_detached = true;
      }
      return;
    }
    if (!socket_ok || !exchange_read_ok) {
      break;
    }
    if (!relayWriteRawPipeFrame(pipe, reply_to_send)) {
      break;
    }
  }

  stop_reader();
}

NativeIpcHandle browserStdInHandle() { return STDIN_FILENO; }

bool browserInputClosed(NativeIpcHandle input) {
  if (input < 0) {
    return true;
  }
  pollfd watched{};
  watched.fd = input;
  watched.events = POLLIN;
  int ready = ::poll(&watched, 1, 0);
  while (ready < 0 && errno == EINTR) {
    ready = ::poll(&watched, 1, 0);
  }
  if (ready <= 0) {
    return false; // nothing to report: still there, or cannot tell
  }
  if (pollReportedEnd(watched.revents)) {
    return true;
  }
  if (!pollReported(watched.revents, POLLIN)) {
    return false;
  }
  // Readable means either bytes waiting or end-of-file, and the two platforms
  // disagree about which they report: Linux raises POLLHUP for a pipe whose
  // writer has gone, macOS only marks it readable. Telling them apart by
  // reading is not available here -- those bytes belong to the pump, on another
  // thread -- so ask how many are waiting instead. None, on a descriptor poll
  // calls readable, is the writer having closed.
  int available = 0;
  // POSIX ioctl is variadic; there is no non-variadic spelling of FIONREAD.
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg)
  const int asked = ::ioctl(input, FIONREAD, &available);
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  if (asked != 0) {
    return false;
  }
  return available == 0;
}

bool relayReadRawPipeFrame(NativeIpcHandle pipe, QByteArray *out,
                           quint32 max_bytes) {
  return readRawFrame(
      [pipe](char *buffer, qsizetype size) {
        return socketReadExact(pipe, buffer, size);
      },
      out, max_bytes);
}

bool relayWriteRawPipeFrame(NativeIpcHandle pipe, const QByteArray &raw_frame) {
  if (raw_frame.size() <= kNativeFrameHeaderBytes) {
    return false;
  }
  return socketWriteAll(pipe, raw_frame.constData(), raw_frame.size());
}

bool relayReadPipeFrame(NativeIpcHandle pipe, QJsonObject *out) {
  QByteArray raw;
  if (!relayReadRawPipeFrame(pipe, &raw)) {
    return false;
  }
  return parseFrameBody(raw.mid(kNativeFrameHeaderBytes), out);
}

bool relayWritePipeFrame(NativeIpcHandle pipe, const QJsonObject &message) {
  const QByteArray frame = encodeFrame(message);
  if (frame.isEmpty()) {
    return false;
  }
  return relayWriteRawPipeFrame(pipe, frame);
}

NativeIpcHandle relayConnect(const QString &rendezvous_path, QString *token_out,
                             int *protocol_out, QString *error) {
  ignoreSigpipeOnce();
  RendezvousRecord record;
  if (!readRendezvousRecord(rendezvous_path, &record, error)) {
    return kInvalidNativeIpcHandle;
  }
  if (record.pipe_name.isEmpty() || record.app_pid <= 0) {
    setError(error,
             QStringLiteral(
                 "Rendezvous record is missing the endpoint or server pid."));
    return kInvalidNativeIpcHandle;
  }
  if (!isOwnExecutable(static_cast<pid_t>(record.app_pid))) {
    // Name both images: the commonest cause is two copies of this program, not
    // an intruder. Chrome starts whichever executable its native-messaging
    // registration names, and that is not always the one serving MCP.
    setError(error,
             bridgeImageMismatchText(
                 QFileInfo(processImage(static_cast<pid_t>(record.app_pid)))
                     .canonicalFilePath(),
                 record.app_pid,
                 QFileInfo(QCoreApplication::applicationFilePath())
                     .canonicalFilePath()));
    return kInvalidNativeIpcHandle;
  }
  if (QDir::isRelativePath(record.pipe_name)) {
    setError(error, QStringLiteral(
                        "Rendezvous record names an invalid socket endpoint."));
    return kInvalidNativeIpcHandle;
  }

  const QByteArray endpoint = QFile::encodeName(record.pipe_name);
  if (endpoint.size() >=
      static_cast<qsizetype>(sizeof(sockaddr_un::sun_path))) {
    setError(error, QStringLiteral("Bridge socket path is too long."));
    return kInvalidNativeIpcHandle;
  }
#ifdef __linux__
  const int socketFd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
#else
  const int socketFd = socket(AF_UNIX, SOCK_STREAM, 0);
#endif
  if (socketFd < 0) {
    setError(error, QStringLiteral("Could not create bridge socket: %1")
                        .arg(errnoText(errno)));
    return kInvalidNativeIpcHandle;
  }
#ifndef __linux__
  setCloseOnExec(socketFd);
#endif
  setNoSigpipe(socketFd);

  sockaddr_un address{};
  address.sun_family = AF_UNIX;
  std::memcpy(address.sun_path, endpoint.constData(),
              static_cast<size_t>(endpoint.size() + 1));
  int connect_err = 0;
  if (connect(socketFd, reinterpret_cast<sockaddr *>(&address),
              sizeof(address)) != 0) {
    if (errno == EINTR) {
      // Per POSIX, an interrupted connect() continues asynchronously; wait for
      // writability and read SO_ERROR rather than calling connect() again.
      pollfd pfd{socketFd, POLLOUT, 0};
      int waited = ::poll(&pfd, 1, -1);
      while (waited < 0 && errno == EINTR) {
        waited = ::poll(&pfd, 1, -1);
      }
      if (waited <= 0) {
        connect_err = errno != 0 ? errno : EIO;
      } else {
        socklen_t err_len = sizeof(connect_err);
        if (getsockopt(socketFd, SOL_SOCKET, SO_ERROR, &connect_err,
                       &err_len) != 0) {
          connect_err = errno;
        }
      }
    } else {
      connect_err = errno;
    }
  }
  if (connect_err != 0) {
    setError(error, QStringLiteral("Cannot open the bridge socket: %1")
                        .arg(errnoText(connect_err)));
    close(socketFd);
    return kInvalidNativeIpcHandle;
  }

  const PeerIdentity server = peerIdentity(socketFd);
  if (server.uid != geteuid() || server.pid != record.app_pid ||
      !isOwnExecutable(server.pid)) {
    setError(error, bridgeImageMismatchText(
                        QFileInfo(processImage(server.pid)).canonicalFilePath(),
                        server.pid,
                        QFileInfo(QCoreApplication::applicationFilePath())
                            .canonicalFilePath()));
    close(socketFd);
    return kInvalidNativeIpcHandle;
  }
  if (token_out != nullptr) {
    *token_out = record.token;
  }
  if (protocol_out != nullptr) {
    *protocol_out = record.protocol;
  }
  return socketFd;
}

} // namespace chrome_control_mcp
