// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// A stand-in for Chrome, for test_clean_browser.mjs: built under the name
// `chrome`, which is what the server checks a relay's parent for.
//
// It does what the server relies on Chrome for, and nothing else: it answers on
// its debugging pipe, loads an extension by reading the id its manifest gives,
// starts the native-messaging host registered where Chrome looks for it, and
// speaks for the extension. The server, the relay, the registration and the
// pipes under test are the real ones.
//
// Its switches (CHROME_CONTROL_MCP_CLEAN_BROWSER_ARGS adds them):
//   --fake-user             the user's browser: no debugging pipe, the relay
//                           (--fake-host=<program>) started at once for the
//                           extension in --fake-extension=<folder>
//   --fake-first-tab=<n>    the number of its first tab
//   --fake-window=<n>       the number of its window
//   --fake-mute             never answers on its debugging pipe
//   --fake-dies             says why it cannot run, and ends
//   --fake-refuses          does not load the extension
//   --fake-wrong-id         loads it as another one
//   --fake-no-relay         loads it, and the extension never connects
//   --fake-dies-loaded      ends once it has loaded it
//   --fake-stays            does not close when asked to, or when its pipe does
//   --fake-closed-after=<n> the user closes its window, n ms after the first
//   tab
//   --fake-no-tab           cannot open one
//   --fake-slow-tab=<n>     takes n ms to open one
//   --fake-lingers=<n>      still counts a closed tab for n ms
//   --fake-snapshot=<how>   what becomes of a heap snapshot: "refused", or
//                           "endless" for one that never ends
//   --fake-in-use           ends at its first start on a profile, as Chrome
//                           does while another browser has that

#include "chrome_control_mcp/native_messaging.h"

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QSettings>
#include <QStringList>
#include <QTimer>

#include <algorithm>
#include <array>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <thread>

#ifdef Q_OS_WIN
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <unistd.h>
#endif

namespace {

// Two browsers number their tabs apart, as two Chromes do.
constexpr qint64 kTabsEach = 100;
constexpr int kIdCharacters = 32;
constexpr int kRelayEndMs = 2'000;
constexpr int kCollectMs = 2;

// -- the debugging pipe ------------------------------------------------------

#ifdef Q_OS_WIN
using PipeEnd = HANDLE;
#else
using PipeEnd = int;
#endif

struct DebuggingPipe {
  PipeEnd reads{};
  PipeEnd writes{};
};

// The two ends as Chrome finds them, kept from the relay it starts.
bool openDebuggingPipe(const QStringList &arguments, DebuggingPipe *pipe) {
#ifdef Q_OS_WIN
  const QString name = QStringLiteral("--remote-debugging-io-pipes=");
  for (const QString &argument : arguments) {
    const QStringList numbers =
        argument.startsWith(name)
            ? argument.sliced(name.size()).split(QLatin1Char(','))
            : QStringList();
    if (numbers.size() == 2) {
      pipe->reads = reinterpret_cast<HANDLE>(
          static_cast<quintptr>(numbers.at(0).toULongLong()));
      pipe->writes = reinterpret_cast<HANDLE>(
          static_cast<quintptr>(numbers.at(1).toULongLong()));
      return SetHandleInformation(pipe->reads, HANDLE_FLAG_INHERIT, 0) !=
                 FALSE &&
             SetHandleInformation(pipe->writes, HANDLE_FLAG_INHERIT, 0) !=
                 FALSE;
    }
  }
  return false;
#else
  constexpr int kReads = 3;
  constexpr int kWrites = 4;
  pipe->reads = kReads;
  pipe->writes = kWrites;
  return arguments.contains(QStringLiteral("--remote-debugging-pipe")) &&
         ::fcntl(kReads, F_SETFD, FD_CLOEXEC) == 0 &&
         ::fcntl(kWrites, F_SETFD, FD_CLOEXEC) == 0;
#endif
}

// Up to a buffer of what the server wrote; empty once it closed its end.
QByteArray readSome(PipeEnd end) {
  std::array<char, 4096> buffer{};
#ifdef Q_OS_WIN
  DWORD got = 0;
  if (ReadFile(end, buffer.data(), static_cast<DWORD>(buffer.size()), &got,
               nullptr) == FALSE) {
    return {};
  }
#else
  const ssize_t got = ::read(end, buffer.data(), buffer.size());
#endif
  return got > 0 ? QByteArray(buffer.data(), static_cast<qsizetype>(got))
                 : QByteArray();
}

void writeAll(PipeEnd end, const QByteArray &bytes) {
#ifdef Q_OS_WIN
  DWORD wrote = 0;
  (void)WriteFile(end, bytes.constData(), static_cast<DWORD>(bytes.size()),
                  &wrote, nullptr);
#else
  (void)!::write(end, bytes.constData(), static_cast<size_t>(bytes.size()));
#endif
}

// -- what Chrome reads from disk ---------------------------------------------

QJsonObject readJson(const QString &path) {
  QFile file(path);
  return file.open(QIODevice::ReadOnly)
             ? QJsonDocument::fromJson(file.readAll()).object()
             : QJsonObject();
}

// The id Chrome gives an extension with a key in its manifest: the first half
// of the key's hash, spelled with the letters a to p.
QString extensionId(const QString &folder) {
  const QByteArray key = QByteArray::fromBase64(
      readJson(QDir(folder).filePath(QStringLiteral("manifest.json")))
          .value(QStringLiteral("key"))
          .toString()
          .toLatin1());
  if (key.isEmpty()) {
    return {};
  }
  QString id;
  const QByteArray digits =
      QCryptographicHash::hash(key, QCryptographicHash::Sha256).toHex();
  for (const char digit : digits.first(kIdCharacters)) {
    const int value = QByteArray(1, digit).toInt(nullptr, 16);
    id += QChar(QLatin1Char(static_cast<char>('a' + value)));
  }
  return id;
}

// The host's program, from where Chrome looks for its manifest.
QString registeredHost(const QString &user_data_dir, const QString &id) {
  const QString name = QStringLiteral("com.chromecontrolmcp.browser");
#ifdef Q_OS_WIN
  Q_UNUSED(user_data_dir)
  // The key the test registers under in the place of Chrome's own.
  const QString manifest =
      QSettings(QStringLiteral("HKEY_CURRENT_USER\\") +
                    qEnvironmentVariable("CHROME_CONTROL_MCP_NATIVE_HOST_KEY"),
                QSettings::NativeFormat)
          .value(QStringLiteral("."))
          .toString();
#else
  const QString manifest =
      QDir(user_data_dir)
          .filePath(QStringLiteral("NativeMessagingHosts/") + name +
                    QStringLiteral(".json"));
#endif
  const QJsonObject host = readJson(manifest);
  const QString origin = QStringLiteral("chrome-extension://%1/").arg(id);
  return host.value(QStringLiteral("name")).toString() == name &&
                 host.value(QStringLiteral("allowed_origins"))
                     .toArray()
                     .contains(origin)
             ? host.value(QStringLiteral("path")).toString()
             : QString();
}

// -- the browser -------------------------------------------------------------

class FakeBrowser : public QObject {
public:
  explicit FakeBrowser(const QStringList &arguments) : arguments_(arguments) {
    next_tab_ =
        valueOf(QStringLiteral("--fake-first-tab=")).toLongLong(nullptr, 10);
    if (next_tab_ <= 0) {
      next_tab_ = QCoreApplication::applicationPid() * kTabsEach;
    }
    window_ = valueOf(QStringLiteral("--fake-window=")).toLongLong();
    if (window_ <= 0) {
      window_ = QCoreApplication::applicationPid();
    }
  }

  ~FakeBrowser() override = default;
  FakeBrowser(const FakeBrowser &) = delete;
  FakeBrowser &operator=(const FakeBrowser &) = delete;
  FakeBrowser(FakeBrowser &&) = delete;
  FakeBrowser &operator=(FakeBrowser &&) = delete;

  // False when it has nothing to run with.
  bool begin() {
    if (has(QStringLiteral("--fake-user"))) {
      startRelay(valueOf(QStringLiteral("--fake-host=")),
                 extensionId(valueOf(QStringLiteral("--fake-extension="))));
      return true;
    }
    if (!openDebuggingPipe(arguments_, &pipe_)) {
      return false;
    }
    // Reads for as long as the process lives: a blocked read of a pipe cannot
    // be ended from here, so the process ends without waiting for it. What it
    // read is collected, not sent as a Qt event: the thread sanitizer does not
    // see the locks inside a Qt that was built without it, and now and then
    // takes such an event for a race.
    std::thread([inbox = inbox_, end = pipe_.reads] {
      for (;;) {
        const QByteArray bytes = readSome(end);
        const std::scoped_lock lock(inbox->mutex);
        inbox->bytes.append(bytes.constData(),
                            static_cast<std::size_t>(bytes.size()));
        inbox->over = bytes.isEmpty();
        if (inbox->over) {
          return;
        }
      }
    }).detach();
    QObject::connect(&collect_, &QTimer::timeout, this, [this] { collect(); });
    collect_.start(kCollectMs);
    return true;
  }

  // How many times a browser was started on this one's profile, this time
  // included: what is left of the last says whether it was kept.
  int countStarts() {
    QFile count(QDir(valueOf(QStringLiteral("--user-data-dir=")))
                    .filePath(QStringLiteral("starts")));
    if (!count.open(QIODevice::ReadWrite)) {
      return 0;
    }
    starts_ = static_cast<int>(count.readAll().size()) + 1;
    (void)count.write("x");
    return starts_;
  }

  // Ends the relay, as Chrome does with the hosts it started.
  void finish() {
    if (relay_.state() != QProcess::NotRunning) {
      relay_.closeWriteChannel();
      if (!relay_.waitForFinished(kRelayEndMs)) {
        relay_.kill();
        (void)relay_.waitForFinished(kRelayEndMs);
      }
    }
  }

private:
  [[nodiscard]] bool has(const QString &name) const {
    return arguments_.contains(name);
  }

  // The value of the last switch that starts with @p name.
  [[nodiscard]] QString valueOf(const QString &name) const {
    QString value;
    for (const QString &argument : arguments_) {
      if (argument.startsWith(name)) {
        value = argument.sliced(name.size());
      }
    }
    return value;
  }

  void quit() {
    if (!has(QStringLiteral("--fake-stays"))) {
      QCoreApplication::quit();
    }
  }

  // What the server wrote since this last looked.
  void collect() {
    std::string bytes;
    bool over = false;
    {
      const std::scoped_lock lock(inbox_->mutex);
      bytes.swap(inbox_->bytes);
      over = inbox_->over;
    }
    if (!bytes.empty()) {
      heard(QByteArray(bytes.data(), static_cast<qsizetype>(bytes.size())));
    }
    if (over) {
      collect_.stop();
      quit();
    }
  }

  void heard(const QByteArray &bytes) {
    unread_ += bytes;
    for (qsizetype end = unread_.indexOf('\0'); end >= 0;
         end = unread_.indexOf('\0')) {
      const QJsonObject message =
          QJsonDocument::fromJson(unread_.first(end)).object();
      unread_.remove(0, end + 1);
      if (!has(QStringLiteral("--fake-mute"))) {
        obey(message);
      }
    }
  }

  void answer(const QJsonObject &message, const QString &as,
              const QJsonObject &what) {
    writeAll(pipe_.writes,
             QJsonDocument(QJsonObject{{QStringLiteral("id"),
                                        message.value(QStringLiteral("id"))},
                                       {as, what}})
                     .toJson(QJsonDocument::Compact) +
                 '\0');
  }

  void obey(const QJsonObject &message) {
    const QString method = message.value(QStringLiteral("method")).toString();
    const QString result = QStringLiteral("result");
    if (method == QLatin1String("Browser.getVersion")) {
      // As Chrome may: something nobody asked for comes first, and an answer in
      // two pieces.
      writeAll(pipe_.writes, QByteArrayLiteral("{\"method\":\"Target.any\"}") +
                                 '\0' + QByteArrayLiteral("{\"id\":"));
      writeAll(pipe_.writes,
               QByteArray::number(message.value(QStringLiteral("id")).toInt()) +
                   QByteArrayLiteral(",\"result\":{\"product\":\"Fake\"}}") +
                   '\0');
      return;
    }
    if (method == QLatin1String("Browser.close")) {
      answer(message, result, {});
      quit();
      return;
    }
    if (method == QLatin1String("Target.getTargets")) {
      QJsonArray targets{QJsonObject{
          {QStringLiteral("type"), QStringLiteral("service_worker")}}};
      for (qsizetype tab = 0; tab < static_cast<qsizetype>(open_.size());
           ++tab) {
        targets.append(
            QJsonObject{{QStringLiteral("type"), QStringLiteral("page")}});
      }
      answer(message, result, {{QStringLiteral("targetInfos"), targets}});
      return;
    }
    if (method == QLatin1String("Target.attachToTarget")) {
      attach(message);
      return;
    }
    if (method == QLatin1String("Target.detachFromTarget")) {
      attached_to_.clear();
      answer(message, result, {});
      return;
    }
    if (method == QLatin1String("HeapProfiler.takeHeapSnapshot")) {
      takeSnapshot(message);
      return;
    }
    if (method == QLatin1String("Extensions.loadUnpacked")) {
      load(message);
    }
  }

  // Only a tab that is open, and one at a time.
  void attach(const QJsonObject &message) {
    const QString target = message.value(QStringLiteral("params"))
                               .toObject()
                               .value(QStringLiteral("targetId"))
                               .toString();
    const bool open = std::any_of(open_.begin(), open_.end(), [&](qint64 tab) {
      return target == targetOf(tab);
    });
    if (!open || !attached_to_.isEmpty()) {
      answer(message, QStringLiteral("error"),
             {{QStringLiteral("message"),
               QStringLiteral("No target with given id found")}});
      return;
    }
    attached_to_ = target;
    answer(message, QStringLiteral("result"),
           {{QStringLiteral("sessionId"), sessionOf(target)}});
  }

  // As Chrome does it: in pieces, each an event of the session, and then the
  // answer. Another session's are not of it.
  void takeSnapshot(const QJsonObject &message) {
    const QString how = valueOf(QStringLiteral("--fake-snapshot="));
    if (attached_to_.isEmpty() ||
        message.value(QStringLiteral("sessionId")).toString() !=
            sessionOf(attached_to_) ||
        how == QLatin1String("refused")) {
      answer(message, QStringLiteral("error"),
             {{QStringLiteral("message"), QStringLiteral("Not now")}});
      return;
    }
    const auto tell = [this](const QString &session, const QString &chunk) {
      writeAll(
          pipe_.writes,
          QJsonDocument(
              QJsonObject{{QStringLiteral("method"),
                           QStringLiteral("HeapProfiler.addHeapSnapshotChunk")},
                          {QStringLiteral("params"),
                           QJsonObject{{QStringLiteral("chunk"), chunk}}},
                          {QStringLiteral("sessionId"), session}})
                  .toJson(QJsonDocument::Compact) +
              '\0');
    };
    tell(sessionOf(attached_to_), QStringLiteral("{\"of\":\""));
    tell(QStringLiteral("another"), QStringLiteral("not of it"));
    tell(sessionOf(attached_to_), attached_to_ + QStringLiteral(" \u00e9\"}"));
    if (how != QLatin1String("endless")) {
      answer(message, QStringLiteral("result"), {});
    }
  }

  [[nodiscard]] static QString targetOf(qint64 tab) {
    return QStringLiteral("target-%1").arg(tab);
  }

  [[nodiscard]] static QString sessionOf(const QString &target) {
    return QStringLiteral("session of ") + target;
  }

  void load(const QJsonObject &message) {
    if (has(QStringLiteral("--fake-refuses"))) {
      answer(message, QStringLiteral("error"),
             {{QStringLiteral("code"), -32000},
              {QStringLiteral("message"),
               QStringLiteral("Blocked by the administrator")}});
      return;
    }
    const QString id = extensionId(message.value(QStringLiteral("params"))
                                       .toObject()
                                       .value(QStringLiteral("path"))
                                       .toString());
    answer(
        message, QStringLiteral("result"),
        {{QStringLiteral("id"), has(QStringLiteral("--fake-wrong-id"))
                                    ? QString(kIdCharacters, QLatin1Char('a'))
                                    : id}});
    if (has(QStringLiteral("--fake-dies-loaded"))) {
      std::fputs("[1:1:ERROR:fake.cc(1)] lost the display\n", stderr);
      QCoreApplication::exit(1);
      return;
    }
    if (!has(QStringLiteral("--fake-no-relay"))) {
      startRelay(
          registeredHost(valueOf(QStringLiteral("--user-data-dir=")), id), id);
    }
  }

  // -- the extension ---------------------------------------------------------

  void startRelay(const QString &program, const QString &id) {
    if (program.isEmpty()) {
      std::fputs("[1:1:ERROR:fake.cc(1)] no native-messaging host\n", stderr);
      return;
    }
    QObject::connect(&relay_, &QProcess::readyReadStandardOutput, this,
                     [this] { listen(); });
    relay_.setProcessChannelMode(QProcess::ForwardedErrorChannel);
    relay_.start(program, {QStringLiteral("chrome-extension://%1/").arg(id),
                           QStringLiteral("--parent-window=0")});
  }

  void say(const QJsonObject &message) {
    (void)relay_.write(chrome_control_mcp::encodeFrame(message));
  }

  void listen() {
    frames_ += relay_.readAllStandardOutput();
    for (;;) {
      const chrome_control_mcp::NativeFrame frame =
          chrome_control_mcp::parseFrame(frames_);
      if (frame.status != chrome_control_mcp::NativeFrame::Status::Ok) {
        return;
      }
      frames_.remove(0, frame.consumed);
      const QString type =
          frame.message.value(QStringLiteral("type")).toString();
      if (type == QLatin1String("bridge_offers")) {
        const QJsonArray servers =
            frame.message.value(QStringLiteral("servers")).toArray();
        offered_ = servers.size();
        say({{QStringLiteral("type"), QStringLiteral("attach_session")},
             {QStringLiteral("session"), servers.first().toString()},
             {QStringLiteral("version"), QStringLiteral("0.0.1")},
             {QStringLiteral("profile_name"), profileName()},
             {QStringLiteral("profile_email"), profileEmail()}});
      } else if (type == QLatin1String("command")) {
        run(frame.message);
      }
    }
  }

  [[nodiscard]] QString profileName() const {
    return has(QStringLiteral("--fake-user")) ? QStringLiteral("work")
                                              : QStringLiteral("profile-1234");
  }

  [[nodiscard]] QString profileEmail() const {
    return has(QStringLiteral("--fake-user"))
               ? QStringLiteral("work@example.test")
               : QString();
  }

  void run(const QJsonObject &frame, bool ready = false) {
    const QString command = frame.value(QStringLiteral("cmd")).toString();
    const int slow = valueOf(QStringLiteral("--fake-slow-tab=")).toInt();
    if (!ready && slow > 0 && command == QLatin1String("newTab")) {
      QTimer::singleShot(slow, this, [this, frame] { run(frame, true); });
      return;
    }
    QJsonObject payload{{QStringLiteral("ok"), true}};
    if (command == QLatin1String("newTab") &&
        !has(QStringLiteral("--fake-no-tab"))) {
      const qint64 tab = next_tab_++;
      open_.insert(tab);
      closeLater();
      tabs_.emplace(tab, frame.value(QStringLiteral("agent")).toString());
      payload.insert(QStringLiteral("tab_id"), tab);
      payload.insert(QStringLiteral("profile"), profileName());
      // What only this process can say: which it is, and how many servers its
      // relay was offered.
      payload.insert(QStringLiteral("browser_pid"),
                     QCoreApplication::applicationPid());
      payload.insert(QStringLiteral("servers_offered"),
                     static_cast<qint64>(offered_));
      payload.insert(QStringLiteral("starts_on_profile"), starts_);
      payload.insert(QStringLiteral("switches"),
                     QJsonArray::fromStringList(arguments_));
    } else if (command == QLatin1String("listTabs")) {
      payload.insert(QStringLiteral("tabs"), tabList());
    } else if (command == QLatin1String("listWindows")) {
      payload.insert(
          QStringLiteral("windows"),
          QJsonArray{QJsonObject{{QStringLiteral("window_id"), window_}}});
    } else if (command == QLatin1String("closeTab")) {
      const qint64 tab = frame.value(QStringLiteral("tab_id")).toInteger();
      tabs_.erase(tab);
      QTimer::singleShot(valueOf(QStringLiteral("--fake-lingers=")).toInt(),
                         this, [this, tab] { open_.erase(tab); });
      payload.insert(QStringLiteral("closed"), tab);
    } else if (command == QLatin1String("release")) {
      release(frame, &payload);
    } else if (command == QLatin1String("performance")) {
      const qint64 tab = frame.value(QStringLiteral("tab_id")).toInteger();
      payload.insert(QStringLiteral("heap_mb"), 1.5);
      if (frame.value(QStringLiteral("save")).toBool()) {
        payload.insert(QStringLiteral("target_id"), targetOf(tab));
      }
    } else if (command == QLatin1String("profileState")) {
      payload = {{QStringLiteral("profile_name"), profileName()},
                 {QStringLiteral("profile_email"), profileEmail()},
                 {QStringLiteral("focused"), false},
                 {QStringLiteral("last_focused_at"), 0}};
    } else if (command == QLatin1String("findTab")) {
      const bool here =
          tabs_.contains(frame.value(QStringLiteral("tab_id")).toInteger());
      payload = {{QStringLiteral("exists"), here},
                 {QStringLiteral("held"), here}};
    } else {
      say({{QStringLiteral("type"), QStringLiteral("error")},
           {QStringLiteral("id"), frame.value(QStringLiteral("id"))},
           {QStringLiteral("cmd"), command},
           {QStringLiteral("error"), QStringLiteral("The stand-in browser does "
                                                    "not do this.")}});
      return;
    }
    say({{QStringLiteral("type"), QStringLiteral("result")},
         {QStringLiteral("id"), frame.value(QStringLiteral("id"))},
         {QStringLiteral("cmd"), command},
         {QStringLiteral("payload"), payload}});
  }

  void closeLater() {
    const int after = valueOf(QStringLiteral("--fake-closed-after=")).toInt();
    if (after > 0 && open_.size() == 1) {
      QTimer::singleShot(after, this, [this] {
        tabs_.clear();
        open_.clear();
      });
    }
  }

  [[nodiscard]] QJsonArray tabList() const {
    QJsonArray list;
    for (const auto &[tab, agent] : tabs_) {
      list.append(
          QJsonObject{{QStringLiteral("tab_id"), tab},
                      {QStringLiteral("title"), QStringLiteral("Tab")},
                      {QStringLiteral("url"), QStringLiteral("about:blank")},
                      {QStringLiteral("agent"), agent}});
    }
    return list;
  }

  // As the extension answers it, with the last tab left open: closing it would
  // close the browser.
  void release(const QJsonObject &given, QJsonObject *payload) {
    const qint64 one = given.value(QStringLiteral("tab_id")).toInteger();
    const QString agent = given.value(QStringLiteral("agent")).toString();
    QJsonArray closed;
    QJsonArray kept;
    for (auto it = tabs_.begin(); it != tabs_.end();) {
      if ((one != 0 && it->first != one) ||
          (!agent.isEmpty() && it->second != agent)) {
        ++it;
        continue;
      }
      if (tabs_.size() == 1 ||
          given.value(QStringLiteral("keep_open")).toBool()) {
        kept.append(it->first);
      } else {
        closed.append(it->first);
        open_.erase(it->first);
      }
      it = tabs_.erase(it);
    }
    payload->insert(QStringLiteral("closed"), closed);
    payload->insert(QStringLiteral("kept_open"), kept);
    payload->insert(QStringLiteral("handed_back"), QJsonArray());
    payload->insert(QStringLiteral("tabs_still_held"),
                    static_cast<qint64>(tabs_.size()));
  }

  // Between the thread that reads the debugging pipe and this one.
  struct Inbox {
    std::mutex mutex;
    std::string bytes;
    bool over{false};
  };

  QStringList arguments_;
  DebuggingPipe pipe_;
  std::shared_ptr<Inbox> inbox_{std::make_shared<Inbox>()};
  QTimer collect_;
  QByteArray unread_;
  QProcess relay_;
  QByteArray frames_;
  std::map<qint64, QString> tabs_; // held, and by which agent
  std::set<qint64> open_;
  QString attached_to_;
  qint64 next_tab_{0};
  qint64 window_{0};
  int starts_{0};
  qsizetype offered_{0};
};

} // namespace

int main(int argc, char *argv[]) {
  const QCoreApplication application(argc, argv);
  const QStringList arguments = QCoreApplication::arguments();
  if (arguments.contains(QStringLiteral("--fake-dies"))) {
    std::fputs("[1:1:INFO:fake.cc(1)] starting\n"
               "[1:1:FATAL:fake.cc(2)] no usable sandbox\n"
               "[1:1:INFO:fake.cc(3)] ended\n",
               stderr);
    return 1;
  }
  FakeBrowser browser(arguments);
  if (!browser.begin()) {
    std::fputs("[1:1:ERROR:fake.cc(1)] no debugging pipe\n", stderr);
    return 1;
  }
  if (!arguments.contains(QStringLiteral("--fake-user")) &&
      browser.countStarts() == 1 &&
      arguments.contains(QStringLiteral("--fake-in-use"))) {
    return 0;
  }
  const int code = QCoreApplication::exec();
  browser.finish();
  // At once: the thread that reads the debugging pipe may still be in its read.
  std::fflush(stderr);
  std::_Exit(code);
}
