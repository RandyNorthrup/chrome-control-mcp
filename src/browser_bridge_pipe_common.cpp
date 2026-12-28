// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// The parts of the bridge pipe server that do not depend on whether the
// endpoint is a Windows named pipe or a POSIX socket: publishing and defending
// the rendezvous record, reporting connection state, the bounded ancestor-chain
// walk, and the connection handshake/serving/reply state machine.
//
// Platform-specific listener setup, peer credential verification, and raw
// deadline-bounded frame I/O stay in browser_bridge_pipe.cpp and
// browser_bridge_pipe_posix.cpp.

#include "chrome_control_mcp/browser_bridge_pipe.h"

#include "chrome_control_mcp/browser_bridge_security.h"
#include "chrome_control_mcp/browser_extension_installer.h"
#include "chrome_control_mcp/error_out.h"
#include "chrome_control_mcp/native_ipc.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QRegularExpression>
#include <QStringList>
#include <QVersionNumber>

#include <algorithm>
#include <chrono>
#include <utility>

namespace chrome_control_mcp {
namespace {

// Budget for the best-effort cancel written after an exchange has already blown
// its deadline. Short on purpose: the connection is being torn down either way.
constexpr int kCancelWriteBudgetMs = 1'000;
// Budget for draining the extension's late reply after a cancel so the relay
// consumes the cancel before the pipe/socket closes.
constexpr int kCancelDrainBudgetMs = 3'000;
constexpr int kMaxCancelDrainFrames = 32;
// Cap on an unauthenticated handshake frame so a peer cannot force a 64 MiB
// allocation before presenting a valid token.
constexpr quint32 kMaxHandshakeFrameBytes = 16 * 1024;

bool constantTimeEquals(const QString &a, const QString &b) {
  if (a.size() != b.size()) {
    return false;
  }
  unsigned int diff = 0;
  for (qsizetype i = 0; i < a.size(); ++i) {
    diff |= static_cast<unsigned int>(a.at(i).unicode() ^ b.at(i).unicode());
  }
  return diff == 0;
}

int remainingMsUntil(std::chrono::steady_clock::time_point end) {
  const auto now = std::chrono::steady_clock::now();
  if (now >= end) {
    return 0;
  }
  return static_cast<int>(
      std::chrono::ceil<std::chrono::milliseconds>(end - now).count());
}

// Windows compares paths case-insensitively; everywhere else "Record.json" and
// "record.json" are different files. Telling our own advertisement from a
// rival's has to follow the platform's own rule.
constexpr Qt::CaseSensitivity kRendezvousPathCase =
#ifdef Q_OS_WIN
    Qt::CaseInsensitive;
#else
    Qt::CaseSensitive;
#endif

} // namespace

quint64 nearestAncestorWithImage(quint64 pid,
                                 const QHash<quint64, quint64> &parent,
                                 const QHash<quint64, QString> &image,
                                 const QString &target_basename_lower,
                                 int max_depth) {
  quint64 current = pid;
  for (int depth = 0; depth < max_depth && current != 0; ++depth) {
    const auto it = parent.constFind(current);
    if (it == parent.constEnd()) {
      break;
    }
    if (image.value(it.value()) == target_basename_lower) {
      return it.value();
    }
    current = it.value();
  }
  return 0;
}

bool ancestorChainContainsImage(quint64 pid,
                                const QHash<quint64, quint64> &parent,
                                const QHash<quint64, QString> &image,
                                const QString &target_basename_lower,
                                int max_depth) {
  return nearestAncestorWithImage(pid, parent, image, target_basename_lower,
                                  max_depth) != 0;
}

BrowserBridgePipeServer::BrowserBridgePipeServer()
    : BrowserBridgePipeServer(Options{}) {}

BrowserBridgePipeServer::BrowserBridgePipeServer(Options options)
    : options_(std::move(options)) {
  options_.io_timeout_ms = std::max(1, options_.io_timeout_ms);
  options_.max_exchange_ms = std::max(1, options_.max_exchange_ms);
  rendezvous_path_ = options_.rendezvous_path.isEmpty()
                         ? browserBridgeRendezvousPath(&rendezvous_error_)
                         : options_.rendezvous_path;
}

BrowserBridgePipeServer::~BrowserBridgePipeServer() { stop(); }

namespace {

// The records sitting beside @p own_path, which is where a server's peers are.
// Looking in the default location instead would make an injected path -- the
// seam every pipe test uses -- see the real per-user directory.
QStringList peerRecords(const QString &own_path) {
  return browserBridgeRendezvousRecordsIn(QFileInfo(own_path).absolutePath());
}

} // namespace

int sweepStaleRendezvousRecords(const QString &own_path) {
  const QString own_clean =
      QDir::cleanPath(QFileInfo(own_path).absoluteFilePath());
  int removed = 0;
  for (const QString &record : peerRecords(own_path)) {
    if (record.compare(own_clean, kRendezvousPathCase) == 0) {
      continue;
    }
    if (liveBridgeOwnerExists(record)) {
      continue; // still somebody's; only its owner may withdraw it
    }
    if (QFile::remove(record)) {
      ++removed;
    }
  }
  return removed;
}

bool BrowserBridgePipeServer::ensurePublished(QString *error) {
  const std::lock_guard<std::mutex> lifecycle(lifecycle_mutex_);
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    if (!running_) {
      setError(error, QStringLiteral("Bridge IPC server is not running"));
      return false;
    }
  }
  const qint64 self = currentProcessId();
  RendezvousRecord current;
  const bool present =
      readRendezvousRecord(rendezvous_path_, &current, nullptr);
  if (present && current.app_pid == self && current.pipe_name == pipe_name_ &&
      current.token == token_ && current.protocol == options_.protocol) {
    return true; // still ours, word for word
  }
  // Missing, ours but rewritten, or left by a server that has exited: publish
  // this server's endpoint so the extension's next relay can find it.
  const RendezvousRecord record{pipe_name_, token_, options_.protocol, self};
  return writeRendezvousRecord(rendezvous_path_, record, error);
}

bool BrowserBridgePipeServer::clientConnected() const {
  const std::lock_guard<std::mutex> lock(mutex_);
  return newestLive() != nullptr;
}

bool BrowserBridgePipeServer::waitForClientConnected(
    std::chrono::milliseconds timeout) const {
  std::unique_lock<std::mutex> lock(mutex_);
  if (newestLive() != nullptr) {
    return true;
  }
  if (!running_ || timeout.count() <= 0) {
    return false;
  }
  return cv_.wait_for(lock, timeout, [this] {
    return newestLive() != nullptr || !running_;
  }) && newestLive() != nullptr;
}

quint64 BrowserBridgePipeServer::connectionGeneration() const {
  const std::lock_guard<std::mutex> lock(mutex_);
  return generation_;
}

BridgePeerVersions BrowserBridgePipeServer::peerVersions() const {
  const std::lock_guard<std::mutex> lock(mutex_);
  const ConnectionPtr newest = newestLive();
  return newest ? newest->versions : BridgePeerVersions{};
}

QList<BridgeConnectionInfo> BrowserBridgePipeServer::connections() const {
  const std::lock_guard<std::mutex> lock(mutex_);
  QList<BridgeConnectionInfo> live;
  for (const ConnectionPtr &connection : connections_) {
    if (connection->live) {
      live.append({.id = connection->id,
                   .versions = connection->versions,
                   .profile = connection->profile,
                   .browser_pid = connection->browser_pid});
    }
  }
  return live;
}

bool BrowserBridgePipeServer::publishIn(const QString &directory,
                                        QString *error) const {
  return writeRendezvousRecord(
      QDir(directory).filePath(QFileInfo(rendezvous_path_).fileName()),
      {.pipe_name = pipe_name_,
       .token = token_,
       .protocol = options_.protocol,
       .app_pid = currentProcessId()},
      error);
}

void BrowserBridgePipeServer::expectBrowser(quint64 browser_pid) {
  const std::lock_guard<std::mutex> lock(mutex_);
  own_browsers_.insert(browser_pid);
}

void BrowserBridgePipeServer::forgetBrowser(quint64 browser_pid) {
  const std::lock_guard<std::mutex> lock(mutex_);
  own_browsers_.remove(browser_pid);
  for (const ConnectionPtr &connection : connections_) {
    if (connection->browser_pid == browser_pid) {
      connection->live = false;
    }
  }
  cv_.notify_all();
}

bool BrowserBridgePipeServer::waitForBrowser(
    quint64 browser_pid, std::chrono::milliseconds timeout) const {
  std::unique_lock<std::mutex> lock(mutex_);
  const auto here = [this, browser_pid] {
    return std::any_of(connections_.cbegin(), connections_.cend(),
                       [browser_pid](const ConnectionPtr &connection) {
                         return connection->live &&
                                connection->browser_pid == browser_pid;
                       });
  };
  (void)cv_.wait_for(lock, timeout,
                     [this, &here] { return here() || !running_; });
  return running_ && here();
}

BrowserBridgePipeServer::ConnectionPtr
BrowserBridgePipeServer::newestLive() const {
  const auto newest = std::find_if(
      connections_.rbegin(), connections_.rend(),
      [](const ConnectionPtr &connection) { return connection->live; });
  return newest != connections_.rend() ? *newest : nullptr;
}

QString BrowserBridgePipeServer::admit(const ConnectionPtr &connection) {
  int live = 0;
  QList<quint64> serving;
  for (const ConnectionPtr &other : connections_) {
    if (other->live) {
      ++live;
      serving.append(other->browser_pid);
    }
  }
  if (live >= kMaxBridgeConnections) {
    return QStringLiteral("too many connections: this server already serves "
                          "%1 Chrome profiles, the most it takes")
        .arg(kMaxBridgeConnections);
  }
  QString other = otherBrowserRefusal(connection->browser_pid, serving,
                                      own_browsers_, &browserProcessAlive);
  if (!other.isEmpty()) {
    return other;
  }
  QString older = olderRelayRefusal(connection->browser_pid,
                                    connection->versions.installed, serving);
  if (!older.isEmpty()) {
    return older;
  }
  connection->live = true;
  ++generation_;
  return {};
}

void BrowserBridgePipeServer::reapFinished() {
  std::vector<ConnectionPtr> done;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    for (auto it = connections_.begin(); it != connections_.end();) {
      if ((*it)->finished) {
        done.push_back(*it);
        it = connections_.erase(it);
      } else {
        ++it;
      }
    }
  }
  for (const ConnectionPtr &connection : done) {
    if (connection->thread.joinable()) {
      connection->thread.join();
    }
  }
}

BrowserBridgePipeServer::Exchange
BrowserBridgePipeServer::sendCommandAwaitReply(const QJsonObject &frame,
                                               ProgressCallback on_progress) {
  quint64 id = 0;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    const ConnectionPtr newest = newestLive();
    if (newest) {
      id = newest->id;
    }
  }
  return sendCommandAwaitReply(id, frame, std::move(on_progress));
}

BrowserBridgePipeServer::Exchange
BrowserBridgePipeServer::sendCommandAwaitReply(quint64 connection_id,
                                               const QJsonObject &frame,
                                               ProgressCallback on_progress) {
  std::unique_lock<std::mutex> lock(mutex_);
  const auto found =
      std::find_if(connections_.cbegin(), connections_.cend(),
                   [connection_id](const ConnectionPtr &candidate) {
                     return candidate->id == connection_id && candidate->live;
                   });
  const ConnectionPtr connection =
      found != connections_.cend() ? *found : nullptr;
  if (!connection || !running_) {
    return {.ok = false,
            .cancelled = false,
            .reply = {},
            .error = QStringLiteral("Browser not connected.")};
  }
  if (connection->has_request || connection->in_flight) {
    return {.ok = false,
            .cancelled = false,
            .reply = {},
            .error =
                QStringLiteral("A browser action is already in progress.")};
  }
  // Ask the extension to report progress while it works. The deadline belongs
  // to this transport, so the request for the beats that hold it open belongs
  // here too. An extension older than this server ignores the flag and is
  // simply held to the plain silence budget, as it always was.
  connection->request_frame = frame;
  connection->request_frame.insert(QStringLiteral("progress"), true);
  connection->progress_callback = std::move(on_progress);
  connection->cancel_requested = false;
  resetConnectionCancel(*connection);
  connection->has_request = true;
  connection->in_flight = true;
  connection->has_response = false;
  cv_.notify_all();
  // Wake on the reply, or on any sign the connection has ended: its thread
  // drops an idle connection whose relay has gone, possibly just after this
  // request was posted. A reconnecting profile is a NEW connection, so a
  // request can never be served by a relay it was not sent to.
  cv_.wait(lock, [this, &connection] {
    return connection->has_response || !running_ || !connection->live;
  });
  // Always clear the slot on the way out: a request left set would be served
  // later by a connection that has moved on.
  const bool got_response = connection->has_response;
  Exchange result{};
  // has_response is set by the connection's own thread in serveConnected();
  // cppcheck's single-threaded flow cannot see that cross-thread write.
  // cppcheck-suppress knownConditionTrueFalse
  if (got_response) {
    result = std::move(connection->response);
  } else {
    result = Exchange{.ok = false,
                      .cancelled = false,
                      .reply = {},
                      .error = QStringLiteral(
                          "Browser connection closed before it replied.")};
  }
  // Drop large screenshot/PDF/snapshot payloads immediately so the idle
  // connection slot does not pin 12-18 MB of JSON in RAM between commands.
  connection->response = {};
  connection->request_frame = {};
  connection->progress_callback = {};
  connection->cancel_requested = false;
  connection->has_request = false;
  connection->in_flight = false;
  connection->has_response = false;
  return result;
}

void BrowserBridgePipeServer::cancelInFlight() {
  const std::lock_guard<std::mutex> lock(mutex_);
  for (const ConnectionPtr &connection : connections_) {
    if (connection->live && connection->in_flight) {
      connection->cancel_requested = true;
      signalConnectionCancel(*connection);
    }
  }
  cv_.notify_all();
}

QString bridgeLabelOrEmpty(const QJsonValue &value, int max_chars) {
  const QString raw = value.toString();
  QString kept;
  kept.reserve(raw.size());
  for (const QChar ch : raw) {
    // As for client names: isPrint refuses control and format characters
    // (bidi overrides that would reorder what an agent reads) and lone
    // surrogates; line and paragraph separators are "printable" and still
    // break a one-line label.
    const QChar::Category category = ch.category();
    if (ch.isPrint() && category != QChar::Separator_Line &&
        category != QChar::Separator_Paragraph) {
      kept.append(ch);
    }
  }
  return kept.simplified().left(max_chars).trimmed();
}

BridgePeerProfile peerProfileFromJson(const QJsonValue &name,
                                      const QJsonValue &email) {
  BridgePeerProfile profile{
      .name = bridgeLabelOrEmpty(name, kMaxProfileNameChars),
      .email = bridgeLabelOrEmpty(email, kMaxProfileEmailChars)};
  // An address, or nothing: one '@' with text either side and no spaces.
  static const QRegularExpression kEmail(
      QRegularExpression::anchoredPattern(QStringLiteral("[^@\\s]+@[^@\\s]+")));
  if (!kEmail.match(profile.email).hasMatch()) {
    profile.email.clear();
  }
  return profile;
}

QString otherBrowserRefusal(quint64 incoming, const QList<quint64> &serving,
                            const QSet<quint64> &own,
                            const std::function<bool(quint64)> &alive) {
  if (incoming == 0 || own.contains(incoming)) {
    return {};
  }
  const auto other =
      std::find_if(serving.cbegin(), serving.cend(), [&](quint64 pid) {
        return pid != 0 && pid != incoming && !own.contains(pid) && alive(pid);
      });
  if (other == serving.cend()) {
    return {};
  }
  return QStringLiteral("another Chrome (process %1) is already being served; "
                        "this server serves the profiles of one Chrome at a "
                        "time")
      .arg(*other);
}

QString olderRelayRefusal(quint64 incoming, const QString &relay_version,
                          const QList<quint64> &serving) {
  // A 1.10.0 relay connects nowhere for a port with no server, so it is
  // never one of these; nor is a relay whose Chrome is not known.
  static const QVersionNumber kRelayKnowsNoWork(1, 10, 0);
  if (incoming == 0 ||
      QVersionNumber::fromString(relay_version) >= kRelayKnowsNoWork ||
      !serving.contains(incoming)) {
    return {};
  }
  return QStringLiteral(
      "this Chrome is already being served, and a relay older than 1.10.0 "
      "serves only one connection per Chrome; update Chrome Control MCP to "
      "serve several Chrome profiles");
}

QString bridgeVersionOrEmpty(const QJsonValue &value) {
  // Three short numbers and nothing else: what every release has been called,
  // and nothing a peer could smuggle text into an agent's reply through.
  // Anchored as a whole: `$` alone would also accept a trailing newline.
  static const QRegularExpression kVersion(QRegularExpression::anchoredPattern(
      QStringLiteral("[0-9]{1,5}\\.[0-9]{1,5}\\.[0-9]{1,5}")));
  const QString text = value.toString();
  return kVersion.match(text).hasMatch() ? text : QString();
}

BridgePeerVersions peerVersionsFromHello(const QJsonObject &hello) {
  return {.extension = bridgeVersionOrEmpty(
              hello.value(QStringLiteral("extension_version"))),
          .installed = bridgeVersionOrEmpty(
              hello.value(QStringLiteral("relay_version")))};
}

namespace {

QString endedText(BrowserBridgePipeServer::ReadEnd end, const QString &cmd,
                  qint64 elapsed_ms, int io_timeout_ms) {
  using ReadEnd = BrowserBridgePipeServer::ReadEnd;
  switch (end) {
  case ReadEnd::Closed:
    return QStringLiteral("the browser's relay closed the connection %1 ms "
                          "into %2, before replying (connection reset)")
        .arg(elapsed_ms)
        .arg(cmd);
  case ReadEnd::Malformed:
    return QStringLiteral("the browser's reply to %1 could not be read: a "
                          "malformed frame %2 ms in (connection reset)")
        .arg(cmd)
        .arg(elapsed_ms);
  case ReadEnd::Cancelled:
    return QStringLiteral(
               "the server stopped while waiting for the browser's reply to %1")
        .arg(cmd);
  case ReadEnd::Aborted:
    return QStringLiteral("Request cancelled.");
  case ReadEnd::Complete:
  case ReadEnd::Silent:
    break;
  }
  return QStringLiteral("browser did not reply within %1 ms (connection reset)")
      .arg(io_timeout_ms);
}

} // namespace

void BrowserBridgePipeServer::serveConnection(const ConnectionPtr &connection) {
  initConnectionIo(*connection);
  if (handshake(*connection)) {
    serveConnected(*connection);
  }
  {
    // Close per-connection cancel handles under mutex_ right as live becomes
    // false so cancelInFlight() never signals a closed handle or fd.
    const std::lock_guard<std::mutex> lock(mutex_);
    connection->live = false;
    closeConnectionCancel(*connection);
  }
  cv_.notify_all(); // wake a sender waiting on this connection: it has ended
  closeConnectionHandle(*connection);
  const std::lock_guard<std::mutex> lock(mutex_);
  connection->finished = true;
}

bool BrowserBridgePipeServer::handshake(Connection &connection) {
  const auto handshake_end = std::chrono::steady_clock::now() +
                             std::chrono::milliseconds(options_.io_timeout_ms);
  if (!preHandshakePeerCheck(connection.handle)) {
    return false;
  }
  QJsonObject hello;
  ReadBudget read_budget{.timeout_ms = remainingMsUntil(handshake_end),
                         .absolute_end = handshake_end};
  if (!readPipeFrame(connection, &read_budget, &hello, nullptr,
                     kMaxHandshakeFrameBytes) ||
      hello.value(QStringLiteral("type")).toString() !=
          QLatin1String("hello") ||
      !constantTimeEquals(hello.value(QStringLiteral("token")).toString(),
                          token_)) {
    return false;
  }
  const auto refuse = [&](const QString &why) {
    if (writePipeFrame(
            connection,
            QJsonObject{{QStringLiteral("type"), QStringLiteral("error")},
                        {QStringLiteral("error"), why}},
            remainingMsUntil(handshake_end))) {
#ifdef Q_OS_WIN
      lingerOnRefusal(connection);
#endif
    }
    return false;
  };
  if (hello.value(QStringLiteral("protocol")).toInt() != options_.protocol) {
    return refuse(QStringLiteral("protocol_mismatch"));
  }
  QString why;
  quint64 browser_pid = 0;
  if (!verifyPeer(connection.handle, &browser_pid, &why)) {
    return refuse(QStringLiteral("unauthorized: %1").arg(why));
  }
  QString refusal;
  bool admitted = false;
  {
    // Admitted before the welcome goes out, so two relays handshaking at once
    // cannot both take the last place.
    const std::lock_guard<std::mutex> lock(mutex_);
    if (!running_) {
      return false;
    }
    connection.versions = peerVersionsFromHello(hello);
    connection.profile =
        peerProfileFromJson(hello.value(QStringLiteral("profile_name")),
                            hello.value(QStringLiteral("profile_email")));
    connection.browser_pid = browser_pid;
    const auto match =
        std::find_if(connections_.cbegin(), connections_.cend(),
                     [&connection](const ConnectionPtr &candidate) {
                       return candidate.get() == &connection;
                     });
    if (match != connections_.cend()) {
      refusal = admit(*match);
      admitted = refusal.isEmpty();
    }
  }
  if (!refusal.isEmpty()) {
    return refuse(refusal);
  }
  if (!admitted) {
    return false;
  }
  cv_.notify_all();
  // `version` is this server's own; a relay older than 1.9.0 reads only the
  // type and protocol of a welcome and ignores it.
  return writePipeFrame(
      connection,
      QJsonObject{
          {QStringLiteral("type"), QStringLiteral("welcome")},
          {QStringLiteral("protocol"), options_.protocol},
          {QStringLiteral("pid"), static_cast<double>(currentProcessId())},
          {QStringLiteral("version"),
           QString::fromLatin1(kBrowserExtensionVersion)}},
      remainingMsUntil(handshake_end));
}

void BrowserBridgePipeServer::serveConnected(Connection &connection) {
  while (true) {
    std::unique_lock<std::mutex> lock(mutex_);
    // Wait in slices so a relay that died between commands is detected promptly
    // rather than holding its slot until the next command fails.
    const bool asked = cv_.wait_for(
        lock, std::chrono::milliseconds(kBrowserBridgeIdlePeerCheckMs),
        [this, &connection] { return connection.has_request || !running_; });
    if (!running_) {
      return;
    }
    if (!asked) {
      lock.unlock();
      if (idlePeerState(connection.handle) != IdlePeer::Present) {
        return;
      }
      continue;
    }
    const QJsonObject request = std::move(connection.request_frame);
    const ProgressCallback on_progress =
        std::move(connection.progress_callback);
    const bool cancelled_before_send = connection.cancel_requested;
    connection.request_frame = {};
    connection.progress_callback = {};
    connection.has_request = false;
    if (cancelled_before_send) {
      connection.cancel_requested = false;
      resetConnectionCancel(connection);
    }
    lock.unlock();

    QJsonObject reply;
    Exchange result;
    QString why;
    bool timed_out = false;
    bool aborted = false;
    bool keep_alive = false;
    if (cancelled_before_send) {
      // Cancelled before writing to the pipe: keep the healthy relay open.
      result.cancelled = true;
      result.error = QStringLiteral("Request cancelled.");
      keep_alive = true;
    } else if (!writePipeFrame(connection, request, options_.io_timeout_ms)) {
      result.error = QStringLiteral(
          "browser did not accept the command (timeout or reset)");
    } else if (!awaitReply(connection, request, &reply, &why, &timed_out,
                           &aborted, on_progress)) {
      result.error = why;
      result.cancelled = aborted;
      if (aborted) {
        // Clear the per-connection abort signal before forwarding cancel and
        // draining the extension's reply so the drain itself is not aborted.
        const std::lock_guard<std::mutex> cancel_lock(mutex_);
        connection.cancel_requested = false;
        resetConnectionCancel(connection);
      }
      // Send a best-effort cancel when the peer timed out OR the MCP caller
      // cancelled the request, then drain queued progress beats until the
      // extension's single reply arrives or the short drain budget elapses.
      bool drained_reply = false;
      if ((timed_out || aborted) &&
          writePipeFrame(
              connection,
              QJsonObject{{QStringLiteral("type"), QStringLiteral("cancel")}},
              kCancelWriteBudgetMs)) {
        const auto drain_end = std::chrono::steady_clock::now() +
                               std::chrono::milliseconds(kCancelDrainBudgetMs);
        for (int drained = 0; drained < kMaxCancelDrainFrames; ++drained) {
          const int left = remainingMsUntil(drain_end);
          if (left <= 0) {
            break;
          }
          ReadBudget drain_budget{.timeout_ms = left,
                                  .absolute_end = drain_end};
          QJsonObject discarded;
          if (!readPipeFrame(connection, &drain_budget, &discarded)) {
            break;
          }
          if (discarded.value(QStringLiteral("type")).toString() !=
              QLatin1String("progress")) {
            drained_reply = true;
            break;
          }
        }
      }
      // Keep the connection open when a caller-cancelled command cleanly
      // drained the extension's reply; tear down on timeouts or unsynced pipes.
      keep_alive = aborted && drained_reply;
    } else {
      result.ok = true;
      result.reply = std::move(reply);
      keep_alive = true;
    }

    lock.lock();
    connection.response = std::move(result);
    connection.has_response = true;
    cv_.notify_all();
    lock.unlock();

    if (!keep_alive) {
      return; // I/O failure or unsynced cancel: tear down this connection
    }
  }
}

bool BrowserBridgePipeServer::awaitReply(
    const Connection &connection, const QJsonObject &request,
    QJsonObject *reply, QString *why, bool *timed_out, bool *aborted,
    const ProgressCallback &on_progress) const {
  if (timed_out != nullptr) {
    *timed_out = false;
  }
  if (aborted != nullptr) {
    *aborted = false;
  }
  const auto started = std::chrono::steady_clock::now();
  const auto absolute_end =
      started + std::chrono::milliseconds(options_.max_exchange_ms);
  int beats = 0;
  ReadEnd end = ReadEnd::Silent;
  bool ceiling_bounds_read = false;
  const auto whyItEnded = [&]() {
    if (beats > 0 && ceiling_bounds_read && end == ReadEnd::Silent) {
      return QStringLiteral("browser was still working on %1 after %2 ms (%3 "
                            "progress reports); the command was abandoned")
          .arg(request.value(QStringLiteral("cmd")).toString())
          .arg(options_.max_exchange_ms)
          .arg(beats);
    }
    return endedText(end, request.value(QStringLiteral("cmd")).toString(),
                     std::chrono::duration_cast<std::chrono::milliseconds>(
                         std::chrono::steady_clock::now() - started)
                         .count(),
                     options_.io_timeout_ms);
  };
  for (;;) {
    const auto remaining =
        std::chrono::duration_cast<std::chrono::milliseconds>(
            absolute_end - std::chrono::steady_clock::now())
            .count();
    ceiling_bounds_read = remaining <= options_.io_timeout_ms;
    const int budget_ms = static_cast<int>(std::min<qint64>(
        options_.io_timeout_ms, std::max<qint64>(0, remaining)));
    ReadBudget budget{.timeout_ms = budget_ms,
                      .refresh_ms = options_.io_timeout_ms,
                      .absolute_end = absolute_end};
    if (!readPipeFrame(connection, &budget, reply, &end,
                       static_cast<quint32>(kMaxNativeMessageBytes), true)) {
      if (budget.hit_ceiling) {
        ceiling_bounds_read = true;
      }
      if (timed_out != nullptr) {
        *timed_out = (end == ReadEnd::Silent);
      }
      if (aborted != nullptr) {
        *aborted = (end == ReadEnd::Aborted);
      }
      *why = whyItEnded();
      return false;
    }
    if (reply->value(QStringLiteral("type")).toString() !=
        QLatin1String("progress")) {
      return true;
    }
    ++beats;
    if (on_progress) {
      on_progress(*reply);
    }
    if (std::chrono::steady_clock::now() >= absolute_end) {
      ceiling_bounds_read = true;
      end = ReadEnd::Silent;
      if (timed_out != nullptr) {
        *timed_out = true;
      }
      *why = whyItEnded();
      return false;
    }
  }
}

} // namespace chrome_control_mcp
