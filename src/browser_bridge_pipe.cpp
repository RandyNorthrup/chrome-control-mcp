// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_bridge_pipe.h"

#include "chrome_control_mcp/browser_bridge_security.h"
#include "chrome_control_mcp/native_messaging.h"
#include "chrome_control_mcp/windows_process_identity.h"

#include <QFile>
#include <QHash>
#include <QtEndian>

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <limits>
#include <system_error>

#include <tlhelp32.h>

namespace chrome_control_mcp {

namespace {

// Cap on an unauthenticated handshake linger read.
constexpr quint32 kMaxHandshakeFrameBytes = 16 * 1024;

// How long a refused relay is given to read the refusal before its instance is
// disconnected.
constexpr DWORD kRefusalLingerMs = 1000;

// Native-messaging framing: a fixed 4-byte little-endian length prefix precedes
// every body.
constexpr int kFrameHeaderBytes = 4;

// In/out buffer advisory for the named pipe (64 KiB each).
constexpr DWORD kPipeBufferBytes = 64 * 1024;

// Backoff after a transient accept failure so a persistent error cannot
// hot-spin the loop.
constexpr DWORD kAcceptRetryBackoffMs = 50;

// Best-effort ancestor-image walk depth when confirming a Chrome-launched
// client.
constexpr int kChromeAncestorMaxDepth = 12;

using ReadEnd = BrowserBridgePipeServer::ReadEnd;
using IdlePeer = BrowserBridgePipeServer::IdlePeer;

// An ABSOLUTE deadline (a steady_clock time_point by which the whole logical
// operation must finish) plus the shutdown cancel event and a reusable
// per-connection OVERLAPPED event handle (avoiding CreateEventW/CloseHandle per
// 64 KiB chunk).
struct IoDeadline {
  std::chrono::steady_clock::time_point m_deadline;
  HANDLE m_cancel_event;
  HANDLE m_abort_event{nullptr};
  HANDLE m_io_event{nullptr};
  int m_refresh_ms{0};
  std::chrono::steady_clock::time_point m_absolute_end{};
  bool m_hit_ceiling{false};

  void noteProgress() {
    if (m_refresh_ms <= 0) {
      return;
    }
    const auto next = std::chrono::steady_clock::now() +
                      std::chrono::milliseconds(m_refresh_ms);
    if (m_absolute_end.time_since_epoch().count() != 0 &&
        next >= m_absolute_end) {
      m_deadline = m_absolute_end;
      m_hit_ceiling = true;
    } else {
      m_deadline = next;
    }
  }

  [[nodiscard]] DWORD remainingMs() const {
    const auto now = std::chrono::steady_clock::now();
    if (now >= m_deadline) {
      return 0;
    }
    const auto left =
        std::chrono::ceil<std::chrono::milliseconds>(m_deadline - now).count();
    return left > static_cast<qint64>(MAXDWORD) ? MAXDWORD
                                                : static_cast<DWORD>(left);
  }
};

// One overlapped read or write bounded by the absolute deadline and abortable
// via its cancel event. Reuses deadline.m_io_event when supplied, avoiding
// kernel event creation/destruction on every 64 KiB pipe chunk.
int overlappedIo(HANDLE pipe, char *read_buffer, const char *write_buffer,
                 DWORD size, const IoDeadline &deadline,
                 ReadEnd *end = nullptr) {
  if (size == 0) {
    return 0;
  }
  if (deadline.m_cancel_event != nullptr &&
      WaitForSingleObject(deadline.m_cancel_event, 0) == WAIT_OBJECT_0) {
    if (end != nullptr) {
      *end = ReadEnd::Cancelled;
    }
    return -1;
  }
  if (deadline.m_abort_event != nullptr &&
      WaitForSingleObject(deadline.m_abort_event, 0) == WAIT_OBJECT_0) {
    if (end != nullptr) {
      *end = ReadEnd::Aborted;
    }
    return -1;
  }
  const DWORD remaining = deadline.remainingMs();
  if (remaining == 0) {
    if (end != nullptr) {
      *end = ReadEnd::Silent;
    }
    return -1;
  }
  ReadEnd why = ReadEnd::Closed;
  OVERLAPPED overlapped{};
  bool owns_event = false;
  if (deadline.m_io_event != nullptr) {
    if (ResetEvent(deadline.m_io_event) == FALSE) {
      if (end != nullptr) {
        *end = why;
      }
      return -1;
    }
    overlapped.hEvent = deadline.m_io_event;
  } else {
    overlapped.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    owns_event = true;
  }
  if (overlapped.hEvent == nullptr) {
    if (end != nullptr) {
      *end = why;
    }
    return -1;
  }
  DWORD moved = 0;
  const BOOL immediate =
      write_buffer != nullptr
          ? WriteFile(pipe, write_buffer, size, nullptr, &overlapped)
          : ReadFile(pipe, read_buffer, size, nullptr, &overlapped);
  int result = -1;
  if (immediate != FALSE) {
    if (GetOverlappedResult(pipe, &overlapped, &moved, FALSE) != FALSE) {
      result = static_cast<int>(moved);
    }
  } else if (GetLastError() == ERROR_IO_PENDING) {
    std::array<HANDLE, 3> waits{overlapped.hEvent, nullptr, nullptr};
    DWORD count = 1;
    DWORD cancel_index = 0;
    DWORD abort_index = 0;
    if (deadline.m_cancel_event != nullptr) {
      cancel_index = count;
      waits.at(count++) = deadline.m_cancel_event;
    }
    if (deadline.m_abort_event != nullptr) {
      abort_index = count;
      waits.at(count++) = deadline.m_abort_event;
    }
    const DWORD which =
        WaitForMultipleObjects(count, waits.data(), FALSE, remaining);
    if (which == WAIT_OBJECT_0 &&
        GetOverlappedResult(pipe, &overlapped, &moved, FALSE) != FALSE) {
      result = static_cast<int>(moved);
    } else {
      if (which == WAIT_TIMEOUT) {
        why = ReadEnd::Silent;
      } else if (cancel_index > 0 && which == WAIT_OBJECT_0 + cancel_index) {
        why = ReadEnd::Cancelled;
      } else if (abort_index > 0 && which == WAIT_OBJECT_0 + abort_index) {
        why = ReadEnd::Aborted;
      }
      CancelIoEx(pipe, &overlapped);
      WaitForSingleObject(overlapped.hEvent,
                          INFINITE); // drain before the OVERLAPPED dies
    }
  }
  if (owns_event) {
    CloseHandle(overlapped.hEvent);
  }
  if (result <= 0 && end != nullptr) {
    *end = why; // a zero-byte read is the peer's end of the pipe
  }
  return result;
}

// Reads exactly @p size bytes, or says why it could not in @p end.
bool pipeReadExact(HANDLE pipe, char *buffer, DWORD size, IoDeadline *deadline,
                   ReadEnd *end = nullptr) {
  DWORD offset = 0;
  while (offset < size) {
    const int got = overlappedIo(pipe, buffer + offset, nullptr, size - offset,
                                 *deadline, end);
    if (got <= 0) {
      return false;
    }
    offset += static_cast<DWORD>(got);
    deadline->noteProgress();
  }
  return true;
}

bool pipeWriteAll(HANDLE pipe, const char *buffer, DWORD size,
                  const IoDeadline &deadline) {
  DWORD offset = 0;
  while (offset < size) {
    const int put =
        overlappedIo(pipe, nullptr, buffer + offset, size - offset, deadline);
    if (put <= 0) {
      return false;
    }
    offset += static_cast<DWORD>(put);
  }
  return true;
}

bool readFrame(
    HANDLE pipe, IoDeadline *deadline, QJsonObject *out, ReadEnd *end = nullptr,
    quint32 max_bytes = static_cast<quint32>(kMaxNativeMessageBytes)) {
  const auto malformed = [end]() {
    if (end != nullptr) {
      *end = ReadEnd::Malformed;
    }
    return false;
  };
  char header[kFrameHeaderBytes];
  if (!pipeReadExact(pipe, header, kFrameHeaderBytes, deadline, end)) {
    return false;
  }
  const quint32 length =
      qFromLittleEndian<quint32>(reinterpret_cast<const uchar *>(header));
  if (length == 0 || length > max_bytes) {
    return malformed(); // zero / over-cap length prefix
  }
  QByteArray body(static_cast<qsizetype>(length), Qt::Uninitialized);
  if (!pipeReadExact(pipe, body.data(), static_cast<DWORD>(length), deadline,
                     end)) {
    return false;
  }
  if (!parseFrameBody(body, out)) {
    return malformed();
  }
  return true;
}

bool writeFrame(HANDLE pipe, const QJsonObject &message,
                const IoDeadline &deadline) {
  const QByteArray frame = encodeFrame(message);
  if (frame.isEmpty()) {
    return false;
  }
  return pipeWriteAll(pipe, frame.constData(), static_cast<DWORD>(frame.size()),
                      deadline);
}

enum class ConnectResult : std::uint8_t { Connected, Shutdown, Error };

// Overlapped ConnectNamedPipe that also wakes on the shutdown event, reusing
// @p accept_event across accept iterations.
ConnectResult waitForConnection(HANDLE pipe, HANDLE shutdown_event,
                                HANDLE accept_event) {
  OVERLAPPED overlapped{};
  bool owns_event = false;
  if (accept_event != nullptr) {
    if (ResetEvent(accept_event) == FALSE) {
      return ConnectResult::Error;
    }
    overlapped.hEvent = accept_event;
  } else {
    overlapped.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    owns_event = true;
  }
  if (overlapped.hEvent == nullptr) {
    return ConnectResult::Error;
  }
  ConnectResult result = ConnectResult::Error;
  const bool immediate = ConnectNamedPipe(pipe, &overlapped) != FALSE;
  const DWORD err = immediate ? ERROR_SUCCESS : GetLastError();
  if (immediate || err == ERROR_PIPE_CONNECTED) {
    // Immediate completion or a client connected before we armed.
    result = ConnectResult::Connected;
  } else if (err == ERROR_IO_PENDING) {
    const HANDLE waits[2] = {overlapped.hEvent, shutdown_event};
    const DWORD which = WaitForMultipleObjects(2, waits, FALSE, INFINITE);
    if (which == WAIT_OBJECT_0) {
      DWORD ignored = 0;
      if (GetOverlappedResult(pipe, &overlapped, &ignored, FALSE) != FALSE) {
        result = ConnectResult::Connected;
      }
    } else {
      CancelIoEx(pipe, &overlapped);
      WaitForSingleObject(overlapped.hEvent, INFINITE);
      result = which == WAIT_OBJECT_0 + 1 ? ConnectResult::Shutdown
                                          : ConnectResult::Error;
    }
  }
  if (owns_event) {
    CloseHandle(overlapped.hEvent);
  }
  return result;
}

// Look at an idle connection without reading from it. PeekNamedPipe neither
// blocks nor consumes, so this cannot take part of a frame -- and while idle
// there is no frame to take: the relay writes only to answer a command.
IdlePeer checkIdlePipe(HANDLE pipe) {
  DWORD available = 0;
  if (PeekNamedPipe(pipe, nullptr, 0, nullptr, &available, nullptr) == FALSE) {
    return IdlePeer::Gone;
  }
  return available == 0 ? IdlePeer::Present : IdlePeer::Talking;
}

// Best-effort walk up the process tree to the nearest allowed Chromium-family
// browser ancestor (Chrome, Edge, Brave, Chromium), returning its pid or 0.
// Toolhelp parent pids can be stale/reused, so this is defense in depth, not a
// hard boundary (pinned extension ID + same-user + image + nonce are primary).
DWORD ancestorWithAllowedBrowserImage(DWORD pid, int max_depth) {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) {
    return 0;
  }
  QHash<quint64, quint64> parent;
  QHash<quint64, QString> image;
  PROCESSENTRY32W entry{};
  entry.dwSize = sizeof(entry);
  for (BOOL has_entry = Process32FirstW(snapshot, &entry); has_entry != FALSE;
       has_entry = Process32NextW(snapshot, &entry)) {
    parent.insert(entry.th32ProcessID, entry.th32ParentProcessID);
    image.insert(entry.th32ProcessID,
                 QString::fromWCharArray(entry.szExeFile).toLower());
  }
  CloseHandle(snapshot);

  static const QStringList kAllowedBrowsers{
      QStringLiteral("chrome.exe"), QStringLiteral("msedge.exe"),
      QStringLiteral("brave.exe"), QStringLiteral("chromium.exe")};
  for (const QString &browser_exe : kAllowedBrowsers) {
    const quint64 found =
        nearestAncestorWithImage(pid, parent, image, browser_exe, max_depth);
    if (found != 0) {
      return static_cast<DWORD>(found);
    }
  }
  return 0;
}

// One more instance of the bridge pipe, for the next relay. The first is
// created with FILE_FLAG_FIRST_PIPE_INSTANCE, which is what refuses a squatter
// that got the name first; the rest join it. Room for every admitted
// connection, one instance listening, and one more being turned away.
HANDLE createPipeInstance(const QString &name, bool first, QString *error) {
  SECURITY_ATTRIBUTES attributes{};
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (!buildBridgePipeSecurity(&attributes, &descriptor, error)) {
    return INVALID_HANDLE_VALUE;
  }
  const std::wstring wide = name.toStdWString();
  HANDLE pipe =
      CreateNamedPipeW(wide.c_str(),
                       PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED |
                           (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
                       PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT |
                           PIPE_REJECT_REMOTE_CLIENTS,
                       kMaxBridgeConnections + 2, kPipeBufferBytes,
                       kPipeBufferBytes, 0, &attributes);
  LocalFree(descriptor);
  if (pipe == INVALID_HANDLE_VALUE && error != nullptr) {
    *error = QStringLiteral(
                 "CreateNamedPipe failed (err=%1); the name may be squatted")
                 .arg(GetLastError());
  }
  return pipe;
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
  return isOwnExecutable(static_cast<quint32>(record.app_pid));
}

bool BrowserBridgePipeServer::browserProcessAlive(quint64 pid) {
  if (pid == 0 ||
      pid > static_cast<quint64>(std::numeric_limits<DWORD>::max())) {
    return false;
  }
  HANDLE process = OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(pid));
  if (process == nullptr) {
    // Gone -- or not ours to open, which a Chrome of this user always is.
    return GetLastError() == ERROR_ACCESS_DENIED;
  }
  // WaitForSingleObject(..., 0) == WAIT_TIMEOUT is immune to a process that
  // exited with status code STILL_ACTIVE (259).
  const bool alive = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
  CloseHandle(process);
  return alive;
}

bool BrowserBridgePipeServer::createPipeResources(QString *error) {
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
  pipe_ = createPipeInstance(pipe_name_, true, error);
  if (pipe_ == INVALID_HANDLE_VALUE) {
    return false;
  }
  shutdown_event_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  const DWORD event_err = shutdown_event_ == nullptr ? GetLastError() : 0;
  if (shutdown_event_ == nullptr) {
    if (error != nullptr) {
      *error = QStringLiteral("CreateEvent failed (err=%1)").arg(event_err);
    }
    CloseHandle(pipe_);
    pipe_ = INVALID_HANDLE_VALUE;
    return false;
  }
  token_ = generateBridgeToken();
  const RendezvousRecord record{pipe_name_, token_, options_.protocol,
                                static_cast<qint64>(GetCurrentProcessId())};
  // Fail closed (and leak nothing) if the rendezvous record could not be
  // written -- the relay must be able to discover the pipe.
  if (!writeRendezvousRecord(rendezvous_path_, record, error)) {
    CloseHandle(pipe_);
    pipe_ = INVALID_HANDLE_VALUE;
    CloseHandle(shutdown_event_);
    shutdown_event_ = nullptr;
    return false;
  }
  return true;
}

bool BrowserBridgePipeServer::start(QString *error) {
  const std::lock_guard<std::mutex> lifecycle(lifecycle_mutex_);
  // Refuse a second start while a session is live: move-assigning a std::thread
  // onto a still joinable thread_ would call std::terminate. A prior stopped
  // cycle left thread_ joined (not joinable); join any leftover defensively
  // before it is reassigned below.
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    if (running_) {
      if (error != nullptr) {
        *error = QStringLiteral("Bridge IPC server is already running");
      }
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
  stop_done_ = false; // arm teardown for this cycle
  try {
    thread_ = std::thread([this] { run(); });
  } catch (const std::system_error &ex) {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      running_ = false;
    }
    stop_done_ = true;
    CloseHandle(pipe_);
    pipe_ = INVALID_HANDLE_VALUE;
    CloseHandle(shutdown_event_);
    shutdown_event_ = nullptr;
    QFile::remove(rendezvous_path_);
    if (error != nullptr) {
      *error = QStringLiteral("Cannot start bridge accept thread: %1")
                   .arg(QString::fromLocal8Bit(ex.what()));
    }
    return false;
  }
  return true;
}

void BrowserBridgePipeServer::stop() {
  // Hold lifecycle_mutex_ for the whole teardown so a concurrent stop() (or the
  // destructor) BLOCKS until this finishes, then sees stop_done_ and returns --
  // no double-join or double-close. Unlike the old std::once_flag, stop_done_
  // is re-armed by start(), so a later start/stop cycle tears down again
  // instead of being permanently disabled.
  const std::lock_guard<std::mutex> lifecycle(lifecycle_mutex_);
  if (stop_done_) {
    return; // already torn down this cycle (or never started)
  }
  stop_done_ = true;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    running_ = false;
  }
  if (shutdown_event_ != nullptr) {
    SetEvent(shutdown_event_);
  }
  cv_.notify_all();
  if (thread_.joinable()) {
    thread_.join();
  }
  // Every connection thread sees running_ false or its I/O aborted by the
  // shutdown event, closes its own instance, and ends.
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
  if (pipe_ != INVALID_HANDLE_VALUE) {
    CloseHandle(pipe_);
    pipe_ = INVALID_HANDLE_VALUE;
  }
  if (shutdown_event_ != nullptr) {
    CloseHandle(shutdown_event_);
    shutdown_event_ = nullptr;
  }
  // Only remove the rendezvous record if it still advertises THIS process. A
  // second instance that stood down never owned it, and a peer server may have
  // (re)claimed it; deleting another instance's record would orphan the pipe
  // the relay is bound to.
  RendezvousRecord current;
  if (readRendezvousRecord(rendezvous_path_, &current, nullptr) &&
      current.app_pid == static_cast<qint64>(GetCurrentProcessId())) {
    QFile::remove(rendezvous_path_);
  }
}

void BrowserBridgePipeServer::run() {
  struct AcceptEventGuard {
    HANDLE event{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    AcceptEventGuard() = default;
    AcceptEventGuard(const AcceptEventGuard &) = delete;
    AcceptEventGuard &operator=(const AcceptEventGuard &) = delete;
    AcceptEventGuard(AcceptEventGuard &&) = delete;
    AcceptEventGuard &operator=(AcceptEventGuard &&) = delete;
    ~AcceptEventGuard() {
      if (event != nullptr) {
        CloseHandle(event);
      }
    }
  } const accept_event;

  while (true) {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      if (!running_) {
        return;
      }
    }
    reapFinished();
    if (pipe_ == INVALID_HANDLE_VALUE) {
      // Every instance is in use, or creating one failed. One frees up when a
      // connection ends; look again shortly rather than spin.
      pipe_ = createPipeInstance(pipe_name_, false, nullptr);
      if (pipe_ == INVALID_HANDLE_VALUE) {
        if (WaitForSingleObject(shutdown_event_, kAcceptRetryBackoffMs * 4) ==
            WAIT_OBJECT_0) {
          return;
        }
        continue;
      }
    }
    const ConnectResult connect =
        waitForConnection(pipe_, shutdown_event_, accept_event.event);
    if (connect == ConnectResult::Shutdown) {
      return;
    }
    if (connect == ConnectResult::Error) {
      // Transient accept failure: re-arm rather than killing the accept loop
      // for the life of the process. Reset the instance and back off briefly so
      // a persistent error cannot hot-spin.
      DisconnectNamedPipe(pipe_);
      Sleep(kAcceptRetryBackoffMs);
      continue;
    }
    // The connected instance belongs to its connection from here; the next
    // relay gets a fresh one.
    const auto connection = std::make_shared<Connection>();
    connection->handle = pipe_;
    pipe_ = createPipeInstance(pipe_name_, false, nullptr);
    bool spawned = false;
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      if (running_) {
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
      DisconnectNamedPipe(connection->handle);
      CloseHandle(connection->handle);
      connection->handle = INVALID_HANDLE_VALUE;
      Sleep(kAcceptRetryBackoffMs);
    }
  }
}

void BrowserBridgePipeServer::initConnectionIo(Connection &connection) {
  connection.io_event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  connection.cancel_event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
}

void BrowserBridgePipeServer::signalConnectionCancel(Connection &connection) {
  if (connection.cancel_event != nullptr) {
    SetEvent(connection.cancel_event);
  }
}

void BrowserBridgePipeServer::resetConnectionCancel(Connection &connection) {
  if (connection.cancel_event != nullptr) {
    ResetEvent(connection.cancel_event);
  }
}

void BrowserBridgePipeServer::closeConnectionCancel(Connection &connection) {
  if (connection.cancel_event != nullptr) {
    CloseHandle(connection.cancel_event);
    connection.cancel_event = nullptr;
  }
}

void BrowserBridgePipeServer::closeConnectionHandle(Connection &connection) {
  DisconnectNamedPipe(connection.handle);
  CloseHandle(connection.handle);
  connection.handle = INVALID_HANDLE_VALUE;
  if (connection.io_event != nullptr) {
    CloseHandle(connection.io_event);
    connection.io_event = nullptr;
  }
}

bool BrowserBridgePipeServer::preHandshakePeerCheck(NativeIpcHandle handle) {
  (void)handle;
  // The named pipe DACL already restricts connections to the current user SID.
  return true;
}

void BrowserBridgePipeServer::lingerOnRefusal(
    const Connection &connection) const {
  // DisconnectNamedPipe discards whatever the relay has not read yet, so
  // tearing down straight after the write loses the refusal reason. Wait
  // briefly for the relay to read it and close its end.
  IoDeadline linger{.m_deadline = std::chrono::steady_clock::now() +
                                  std::chrono::milliseconds(kRefusalLingerMs),
                    .m_cancel_event = shutdown_event_,
                    .m_io_event = connection.io_event};
  QJsonObject discarded;
  (void)readFrame(connection.handle, &linger, &discarded, nullptr,
                  kMaxHandshakeFrameBytes);
}

BrowserBridgePipeServer::IdlePeer
BrowserBridgePipeServer::idlePeerState(NativeIpcHandle handle) {
  return checkIdlePipe(handle);
}

bool BrowserBridgePipeServer::readPipeFrame(const Connection &connection,
                                            ReadBudget *budget,
                                            QJsonObject *out, ReadEnd *end,
                                            quint32 max_bytes,
                                            bool honor_cancel) const {
  IoDeadline deadline{
      .m_deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(std::max(0, budget->timeout_ms)),
      .m_cancel_event = shutdown_event_,
      .m_abort_event = honor_cancel ? connection.cancel_event : nullptr,
      .m_io_event = connection.io_event,
      .m_refresh_ms = budget->refresh_ms,
      .m_absolute_end = budget->absolute_end};
  const bool ok = readFrame(connection.handle, &deadline, out, end, max_bytes);
  if (deadline.m_hit_ceiling) {
    budget->hit_ceiling = true;
  }
  return ok;
}

bool BrowserBridgePipeServer::writePipeFrame(const Connection &connection,
                                             const QJsonObject &message,
                                             int timeout_ms) const {
  const IoDeadline deadline{
      .m_deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(std::max(0, timeout_ms)),
      .m_cancel_event = shutdown_event_,
      .m_io_event = connection.io_event};
  return writeFrame(connection.handle, message, deadline);
}

bool BrowserBridgePipeServer::verifyPeer(NativeIpcHandle handle,
                                         quint64 *browser_pid,
                                         QString *why) const {
  ULONG client_pid = 0;
  if (GetNamedPipeClientProcessId(handle, &client_pid) == FALSE) {
    *why = QStringLiteral("cannot identify client");
    return false;
  }
  if (!isOwnExecutable(static_cast<quint32>(client_pid))) {
    *why = QStringLiteral("client is not the bridge binary");
    return false;
  }
  if (options_.require_chrome_ancestor) {
    const DWORD browser = ancestorWithAllowedBrowserImage(
        static_cast<DWORD>(client_pid), kChromeAncestorMaxDepth);
    if (browser == 0) {
      *why = QStringLiteral(
          "client was not launched by Chrome, Edge, Brave, or Chromium");
      return false;
    }
    *browser_pid = browser;
  }
  return true;
}

} // namespace chrome_control_mcp
