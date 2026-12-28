// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_control.h"

#include "chrome_control_mcp/browser_contract.h"
#include "chrome_control_mcp/browser_extension_installer.h"
#include "chrome_control_mcp/browser_uploads.h"
#include "chrome_control_mcp/error_out.h"

#include <QCoreApplication>
#include <QDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonValue>
#include <QSet>
#include <QStringList>
#include <QVersionNumber>

#include <algorithm>
#include <iterator>
#include <numeric>
#include <thread>
#include <utility>
#include <vector>

namespace chrome_control_mcp {

namespace {

// What an extension reports when the bridge it was handed speaks another
// protocol version -- matched by text because it arrives as the extension's
// own error message, not as a field.
constexpr QLatin1StringView kProtocolMismatchMarker{"Bridge protocol mismatch"};

// The one thing that fixes a protocol mismatch. Chrome does not reload an
// unpacked extension when its files change, so after an update the copy
// Chrome is running is routinely older (or newer) than the server talking to
// it, and the mismatch text alone names the versions without saying what to
// do about them.
QString protocolMismatchGuidance() {
  return QStringLiteral(
      " Reload the Chrome Control MCP extension at chrome://extensions (or "
      "restart Chrome) so Chrome loads the copy installed with this server.");
}

// What an extension answers a command its own table does not have -- a command
// newer than it is, from a newer server.
constexpr QLatin1StringView kUnknownCommandMarker{"Unknown command: "};

// browser_release's argument that no browser is asked about.
constexpr QLatin1StringView kDeleteSaved{"delete_saved"};

// How long a target the page does not show is waited for, and how long the page
// is left alone between looks at it, unless it changes. An agent names a target
// from what it expects the last action to bring up, which can take a moment to
// be drawn.
constexpr std::chrono::milliseconds kTargetWait{3000};
constexpr std::chrono::milliseconds kTargetPoll{150};

// How long a separate browser's extension gets to connect once it is loaded,
// and how often that wait looks at whether there is still something to wait
// for.
constexpr std::chrono::milliseconds kCleanBrowserAttachWait{30'000};
constexpr std::chrono::milliseconds kCleanBrowserAttachSlice{100};

ToolResult errorResult(const QString &message) {
  return {
      .text = message, .is_error = true, .image_base64 = {}, .image_mime = {}};
}

QString serverVersionText() {
  return QString::fromLatin1(kBrowserExtensionVersion);
}

// "1.8.2", or a description for an extension older than 1.9.0, which does not
// say.
QString extensionVersionText(const BridgePeerVersions &peer) {
  return peer.extension.isEmpty() ? QStringLiteral("older than 1.9.0")
                                  : peer.extension;
}

// Whether the running extension is behind this server: older, or too old to
// say.
bool extensionBehind(const BridgePeerVersions &peer) {
  return peer.extension.isEmpty() ||
         QVersionNumber::fromString(peer.extension) <
             QVersionNumber::fromString(serverVersionText());
}

// Whether a call opens a tab, in a window there is or a new one.
bool opensTab(const QString &name, const QJsonObject &arguments) {
  return name == QLatin1String("browser_new_tab") ||
         (name == QLatin1String("browser_window") &&
          arguments.value(QStringLiteral("action"))
                  .toString()
                  .compare(QStringLiteral("new"), Qt::CaseInsensitive) == 0);
}

} // namespace

QString bridgeVersionNotice(const QString &server,
                            const BridgePeerVersions &peer) {
  const QVersionNumber running = QVersionNumber::fromString(server);
  const QVersionNumber extension = QVersionNumber::fromString(peer.extension);
  const QVersionNumber installed = QVersionNumber::fromString(peer.installed);
  // A relay that says nothing is older than 1.9.0, and it is the program
  // Chrome starts from the installed copy: what is installed is older than
  // this server, and its relay did not pass the extension's version on either.
  if (peer.installed.isEmpty()) {
    return QStringLiteral(
               "Note: Chrome starts a copy of Chrome Control MCP older than "
               "1.9.0 for this browser, behind this %1 server, so the "
               "extension may be older too. Install this version where Chrome "
               "starts it (run this server's executable with --install, or "
               "browser_update_apply), then reload the extension at "
               "chrome://extensions.")
        .arg(server);
  }
  QStringList said;
  const bool server_behind = installed > running;
  if (server_behind) {
    said << QStringLiteral(
                "Note: Chrome Control MCP %1 is installed, but this server is "
                "still %2. Restart the server in your MCP client (in Claude "
                "Code: /mcp, then reconnect) so it runs %1.")
                .arg(peer.installed, server);
  }
  if (peer.extension.isEmpty()) {
    said << QStringLiteral(
                "Note: Chrome is running a Chrome Control MCP extension older "
                "than 1.9.0, beside this %1 server. Reload it at "
                "chrome://extensions (or restart Chrome). Until then "
                "browser_clipboard is unavailable, and copy and paste keys use "
                "the system clipboard, which the user and every agent share.")
                .arg(server);
  } else if (extension < running && installed < running) {
    said << QStringLiteral(
                "Note: this server (%1) is newer than the installed copy (%2) "
                "Chrome loads the extension from, and Chrome is running "
                "extension %3. Install this version (run this server's "
                "executable with --install), then reload the extension at "
                "chrome://extensions.")
                .arg(server, peer.installed, peer.extension);
  } else if (extension < running) {
    said << QStringLiteral(
                "Note: Chrome is running Chrome Control MCP extension %1, "
                "older than this server (%2), so what %2 changed in the "
                "extension is missing. It reloads itself once no agent has "
                "used it for a few seconds; to pick %2 up now, reload it at "
                "chrome://extensions (or restart Chrome).")
                .arg(peer.extension, server);
  } else if (extension > running && !server_behind) {
    said << QStringLiteral(
                "Note: Chrome is running Chrome Control MCP extension %1, "
                "newer than this server (%2). Restart the server in your MCP "
                "client, or update it with browser_update_apply, so the two "
                "match.")
                .arg(peer.extension, server);
  }
  return said.join(QLatin1Char(' '));
}

bool BrowserControl::start(QString *error) {
  if (clean_settings_.window != CleanBrowserSettings::Window::Off) {
    (void)sweepCleanBrowserFolders(cleanBrowserFolderBase());
  }
  started_ = pipe_.start(error);
  if (started_) {
    // start() publishes the rendezvous record: an extension that is running
    // will find it within one of its retry periods, so a call made in the next
    // little while is worth holding for that rather than refusing.
    published_at_ = Clock::now();
  }
  return started_;
}

void BrowserControl::stop() {
  clean_.clear();
  pipe_.stop();
  started_ = false;
}

QJsonArray BrowserControl::toolCatalog() {
  return browser::browserToolCatalog();
}

bool BrowserControl::handles(const QString &name) {
  // The browser_* tools drive the live extension through the bridge. Two
  // families share the prefix but are native tools served by invokeTool, and
  // routing either here would fail with "browser not connected" for a call that
  // never needed a browser: browser_extension_* sets Chrome up in the first
  // place, and browser_update_* inspects and replaces this program's own
  // install, which has to work whether or not a browser is attached.
  return name.startsWith(QStringLiteral("browser_")) &&
         !name.startsWith(QStringLiteral("browser_extension_")) &&
         !name.startsWith(QStringLiteral("browser_update_"));
}

// Reconcile with the pipe server's connections -- one per Chrome profile whose
// extension reached this server. A new connection is a new profile (or the same
// one back after a reload): nothing is known of its tabs yet. A connection that
// has gone takes the refs and routing of its own tabs with it, and of any tab
// no remaining connection is known to hold -- which, with one profile, is
// every tab, exactly as a reconnect always cleared them. Called on the MCP
// thread immediately before each tool call, so the session never acts on a
// connection it has not accounted for.
void BrowserControl::syncConnections() {
  forgetEndedBrowsers();
  const QList<BridgeConnectionInfo> live = pipe_.connections();
  // A separate browser says nothing about whether the user's is on its way.
  if (std::any_of(live.cbegin(), live.cend(),
                  [this](const BridgeConnectionInfo &info) {
                    return cleanBrowserNamed(info.browser_pid).isEmpty();
                  })) {
    last_connected_at_ = Clock::now();
  }
  QSet<quint64> present;
  bool changed = false;
  for (const BridgeConnectionInfo &info : live) {
    present.insert(info.id);
    if (!known_.contains(info.id)) {
      const QString clean = cleanBrowserNamed(info.browser_pid);
      known_.emplace(
          info.id,
          Known{.info = info,
                .name = clean.isEmpty() ? info.profile.name : clean,
                .email = clean.isEmpty() ? info.profile.email : QString(),
                .notice_due = true,
                .clean = clean});
      changed = true;
    }
  }
  bool lost = false;
  for (auto it = known_.begin(); it != known_.end();) {
    if (present.contains(it->first)) {
      ++it;
      continue;
    }
    if (current_connection_ == it->first) {
      current_connection_ = 0;
    }
    if (recording_connection_ == it->first) {
      recording_connection_ = 0;
    }
    it = known_.erase(it);
    lost = true;
    changed = true;
  }
  if (lost) {
    QSet<qint64> forget;
    for (const qint64 tab : session_.trackedTabs()) {
      if (!present.contains(tab_owner_.value(tab, 0))) {
        forget.insert(tab);
      }
    }
    session_.forgetTabs(forget);
    for (auto it = tab_owner_.begin(); it != tab_owner_.end();) {
      it = present.contains(it.value()) ? std::next(it) : tab_owner_.erase(it);
    }
    for (auto it = window_owner_.begin(); it != window_owner_.end();) {
      it = present.contains(it.value()) ? std::next(it)
                                        : window_owner_.erase(it);
    }
  }
  if (changed || session_.connected() != !live.isEmpty()) {
    session_.onConnectionsChanged(!live.isEmpty());
  }
}

void BrowserControl::forgetEndedBrowsers() {
  for (auto it = clean_.begin(); it != clean_.end();) {
    if (it->second->running()) {
      ++it;
      continue;
    }
    pipe_.forgetBrowser(it->second->pid());
    lost_browsers_.insert(it->first);
    it = clean_.erase(it);
  }
}

bool BrowserControl::relayPlausiblyAttaching() const {
  const Clock::time_point now = Clock::now();
  const auto recent = [now](const std::optional<Clock::time_point> &when) {
    return when.has_value() && now - *when < kRelayAttachGrace;
  };
  return recent(published_at_) || recent(last_connected_at_);
}

bool BrowserControl::isCancelled() const {
  return active_call_options_.cancelled != nullptr &&
         active_call_options_.cancelled->load(std::memory_order_acquire);
}

void BrowserControl::awaitAttachingRelay() const {
  const auto deadline = Clock::now() + relay_attach_wait_;
  for (;;) {
    const auto now = Clock::now();
    if (now >= deadline || isCancelled()) {
      return;
    }
    const auto remaining =
        std::chrono::ceil<std::chrono::milliseconds>(deadline - now);
    const auto slice = std::min(remaining, kRelayAttachPoll);
    if (pipe_.waitForClientConnected(slice)) {
      return;
    }
  }
}

ToolResult BrowserControl::invoke(const QString &name,
                                  const QJsonObject &arguments,
                                  const CallOptions &call_options) {
  struct ScopeGuard {
    CallOptions &slot;
    CallOptions prev;
    ScopeGuard(CallOptions &s, const CallOptions &next)
        : slot(s), prev(std::exchange(s, next)) {}
    ScopeGuard(const ScopeGuard &) = delete;
    ScopeGuard &operator=(const ScopeGuard &) = delete;
    ScopeGuard(ScopeGuard &&) = delete;
    ScopeGuard &operator=(ScopeGuard &&) = delete;
    ~ScopeGuard() { slot = std::move(prev); }
  };
  const ScopeGuard guard(active_call_options_, call_options);

  last_route_ = 0;
  ToolResult result = dispatch(name, arguments);
  if (!clashing_browser_.isEmpty()) {
    const QString clashing = std::exchange(clashing_browser_, QString());
    closeCleanBrowser(clashing);
    session_.forgetTabs(session_.trackedTabs());
    return errorResult(
        QStringLiteral(
            "The separate browser \"%1\" gave a tab or a window the number "
            "of one in another browser, so no call could tell the two apart. "
            "It was closed%2: open it again, and take new snapshots of your "
            "other tabs before using their refs.")
            .arg(clashing, isSavedBrowser(clashing)
                               ? QString()
                               : QStringLiteral(" and its profile deleted")));
  }
  if (result.is_error && result.text.contains(kProtocolMismatchMarker)) {
    result.text += protocolMismatchGuidance();
  }
  // The extension's own words say only that it does not know the command;
  // that this server is newer than it, and what to do, is known only here.
  const auto route = known_.find(last_route_);
  if (result.is_error && result.text.startsWith(kUnknownCommandMarker) &&
      route != known_.end() && extensionBehind(route->second.info.versions)) {
    result.text +=
        QStringLiteral(". Chrome is running Chrome Control MCP extension %1, "
                       "older than this server (%2), which added it: reload "
                       "the extension at chrome://extensions (or restart "
                       "Chrome).")
            .arg(extensionVersionText(route->second.info.versions),
                 serverVersionText());
  }
  return result;
}

QString BrowserControl::takeVersionNotice() {
  QStringList told;
  for (auto &[id, known] : known_) {
    if (!known.notice_due) {
      continue;
    }
    known.notice_due = false;
    const QString notice =
        bridgeVersionNotice(serverVersionText(), known.info.versions);
    if (notice.isEmpty()) {
      continue;
    }
    told << (known_.size() > 1 ? QStringLiteral("In Chrome profile %1: %2")
                                     .arg(profileName(id), notice)
                               : notice);
  }
  return told.join(QLatin1Char(' '));
}

QJsonObject BrowserControl::connectionVersions() const {
  const QList<BridgeConnectionInfo> conns = pipe_.connections();
  const bool connected = !conns.isEmpty();
  // The user's browser speaks for the versions: a separate one always has the
  // extension beside this server, whatever the user's still runs.
  const auto users = std::find_if(
      conns.crbegin(), conns.crend(), [this](const BridgeConnectionInfo &info) {
        return cleanBrowserNamed(info.browser_pid).isEmpty();
      });
  const BridgePeerVersions peer = users != conns.crend() ? users->versions
                                  : connected            ? conns.last().versions
                                                         : BridgePeerVersions{};
  const auto versionOrNull = [](const QString &version) {
    return version.isEmpty() ? QJsonValue(QJsonValue::Null)
                             : QJsonValue(version);
  };
  QJsonArray profiles;
  for (const BridgeConnectionInfo &info : conns) {
    const auto known = known_.find(info.id);
    const QString clean = cleanBrowserNamed(info.browser_pid);
    const QString name =
        !clean.isEmpty() ? clean
        : known != known_.end() && !known->second.name.isEmpty()
            ? known->second.name
            : (info.profile.name.isEmpty() ? QStringLiteral("unnamed")
                                           : info.profile.name);
    const QString email = !clean.isEmpty()        ? QString()
                          : known != known_.end() ? known->second.email
                                                  : info.profile.email;
    profiles.append(
        QJsonObject{{QStringLiteral("name"), name},
                    {QStringLiteral("separate_browser"), !clean.isEmpty()},
                    {QStringLiteral("email"), versionOrNull(email)},
                    {QStringLiteral("extension_version"),
                     versionOrNull(info.versions.extension)},
                    {QStringLiteral("installed_version"),
                     versionOrNull(info.versions.installed)},
                    {QStringLiteral("notice"),
                     bridgeVersionNotice(serverVersionText(), info.versions)}});
  }
  return QJsonObject{
      {QStringLiteral("connected"), connected},
      // How many times a browser has attached to this server: a count that
      // keeps climbing is a bridge that keeps dropping, and one that moved is
      // a new connection -- after an extension reload, say.
      {QStringLiteral("connections"),
       static_cast<double>(pipe_.connectionGeneration())},
      {QStringLiteral("server_version"), serverVersionText()},
      {QStringLiteral("extension_version"), versionOrNull(peer.extension)},
      {QStringLiteral("installed_version"), versionOrNull(peer.installed)},
      {QStringLiteral("notice"),
       connected ? bridgeVersionNotice(serverVersionText(), peer) : QString()},
      {QStringLiteral("profiles"), profiles},
      {QStringLiteral("saved_browsers"),
       QJsonArray::fromStringList(savedBrowserNames())}};
}

QString BrowserControl::profileName(quint64 id) const {
  const auto known = known_.find(id);
  if (known == known_.end() || known->second.name.isEmpty()) {
    return QStringLiteral("unnamed");
  }
  return known->second.name;
}

QString BrowserControl::cleanBrowserNamed(quint64 browser_pid) const {
  const auto found =
      std::find_if(clean_.cbegin(), clean_.cend(), [&](const auto &each) {
        return browser_pid != 0 && each.second->pid() == browser_pid;
      });
  return found != clean_.cend() ? found->first : QString();
}

quint64 BrowserControl::cleanConnection(const QString &name) const {
  const auto found =
      std::find_if(known_.crbegin(), known_.crend(),
                   [&](const auto &each) { return each.second.clean == name; });
  return found != known_.crend() ? found->first : 0;
}

QString BrowserControl::cleanBrowsersOff() const {
  return clean_settings_.why_off.isEmpty()
             ? QStringLiteral("Separate browsers are off here.")
             : clean_settings_.why_off;
}

bool BrowserControl::openCleanBrowser(const CleanProfile &wanted,
                                      bool may_start, QString *note,
                                      QString *error) {
  if (!wanted.error.isEmpty()) {
    setError(error, wanted.error);
    return false;
  }
  if (clean_settings_.window == CleanBrowserSettings::Window::Off) {
    setError(error, cleanBrowsersOff());
    return false;
  }
  if (const auto open = clean_.find(wanted.name); open != clean_.end()) {
    // Its extension may be a moment from connecting again.
    if (open->second->running() && !open->second->isEmpty(false) &&
        pipe_.waitForBrowser(open->second->pid(), relay_attach_wait_)) {
      return true;
    }
    closeCleanBrowser(wanted.name);
    lost_browsers_.insert(wanted.name);
  }
  if (!may_start) {
    setError(error, QStringLiteral("No separate browser \"%1\" is open. "
                                   "browser_new_tab with that profile opens "
                                   "one.")
                        .arg(wanted.name));
    return false;
  }
  forgetEndedBrowsers(); // they take up no place
  if (clean_.size() >= static_cast<std::size_t>(kMaxCleanBrowsers)) {
    QStringList names;
    for (const auto &[name, browser] : clean_) {
      names << name;
    }
    setError(error, QStringLiteral("%1 separate browsers are open (%2), the "
                                   "most there can be at once. Release the "
                                   "tabs of one to close it.")
                        .arg(clean_.size())
                        .arg(names.join(QStringLiteral(", "))));
    return false;
  }
  if (active_call_options_.on_progress) {
    active_call_options_.on_progress(
        0.0, std::nullopt, QStringLiteral("Starting a separate browser"));
  }
  std::unique_ptr<CleanBrowser> browser = startCleanBrowser(wanted.name, error);
  if (!browser) {
    return false;
  }
  browser->watch();
  const bool is_new = browser->isNew();
  clean_.emplace(wanted.name, std::move(browser));
  const bool lost = lost_browsers_.remove(wanted.name);
  if (isSavedBrowser(wanted.name)) {
    if (is_new) {
      *note =
          QStringLiteral("There was no saved browser \"%1\". This is a new, "
                         "empty one, and what is signed in to in it is kept "
                         "for the next time.")
              .arg(wanted.name);
    } else if (lost) {
      *note = QStringLiteral("The saved browser \"%1\" had closed or stopped "
                             "answering, and its tabs are gone. It is open "
                             "again, with what was signed in to in it.")
                  .arg(wanted.name);
    }
  } else if (lost) {
    *note = QStringLiteral("The separate browser \"%1\" there was had closed "
                           "or stopped answering, and its tabs and sign-ins "
                           "are gone. This is a new, empty one.")
                .arg(wanted.name);
  }
  return true;
}

std::unique_ptr<CleanBrowser>
BrowserControl::startCleanBrowser(const QString &name, QString *error) {
  quint64 users_browser = 0;
  for (const BridgeConnectionInfo &info : pipe_.connections()) {
    if (cleanBrowserNamed(info.browser_pid).isEmpty()) {
      users_browser = info.browser_pid;
    }
  }
  const QString saved_in =
      isSavedBrowser(name) ? savedBrowserFolder(name) : QString();
  const QString program =
      cleanBrowserProgram(clean_settings_, name, users_browser, error);
  if (program.isEmpty()) {
    return nullptr;
  }
  const ExtensionInstallConfig own = BrowserExtensionInstaller().config();
  const QString folders = cleanBrowserFolderBase();
  (void)sweepCleanBrowserFolders(folders);
  auto browser = std::make_unique<CleanBrowser>(CleanBrowser::Plan{
      .name = name,
      .program = program,
      .arguments = clean_settings_.arguments,
      .headless =
          clean_settings_.window == CleanBrowserSettings::Window::Headless,
      .extension_path = own.extension_path,
      .extension_id = QString::fromLatin1(kBrowserExtensionId),
      .host_executable = own.host_exe_path,
      .folder_base = folders,
      .saved_in = saved_in});
  const auto cancelled = [this] { return isCancelled(); };
  if (!browser->prepare(error) ||
      !pipe_.publishIn(browser->runtimeDirectory(), error) ||
      !browser->launch(cancelled, error)) {
    return nullptr;
  }
  // Admitted from here on, which is before there is an extension to connect.
  const quint64 pid = browser->pid();
  pipe_.expectBrowser(pid);
  if (!browser->loadExtension(cancelled, error)) {
    pipe_.forgetBrowser(pid);
    return nullptr;
  }
  const auto deadline = Clock::now() + kCleanBrowserAttachWait;
  while (!pipe_.waitForBrowser(pid, kCleanBrowserAttachSlice)) {
    QString why;
    if (isCancelled()) {
      why = QStringLiteral("Request cancelled.");
    } else if (!browser->running()) {
      why = QStringLiteral("The separate browser ended before its extension "
                           "connected. %1")
                .arg(browser->lastWords());
    } else if (Clock::now() >= deadline) {
      why = QStringLiteral("The separate browser started, but its extension "
                           "did not connect within %1 s. %2")
                .arg(std::chrono::duration_cast<std::chrono::seconds>(
                         kCleanBrowserAttachWait)
                         .count())
                .arg(browser->lastWords());
    }
    if (!why.isEmpty()) {
      pipe_.forgetBrowser(pid);
      setError(error, why.trimmed());
      return nullptr;
    }
  }
  return browser;
}

void BrowserControl::closeCleanBrowser(const QString &name) {
  const auto open = clean_.find(name);
  if (open == clean_.end()) {
    return;
  }
  pipe_.forgetBrowser(open->second->pid());
  clean_.erase(open);
}

void BrowserControl::closeReleasedBrowser(quint64 id,
                                          const QJsonObject &arguments,
                                          const QJsonObject &reply,
                                          QString &note) {
  const auto known = known_.find(id);
  if (known == known_.end() || known->second.clean.isEmpty()) {
    return;
  }
  // The extension leaves a tab open that the user is looking at, or that is the
  // browser's last. Neither spares a browser that is only there for the agent.
  if (!reply.value(QStringLiteral("ok")).toBool() ||
      arguments.value(QStringLiteral("keep_open")).toBool() ||
      reply.value(QStringLiteral("tabs_still_held")).toInteger() > 0 ||
      reply.value(QStringLiteral("other_agents_tabs_held")).toInteger() > 0) {
    return;
  }
  closeSeparateBrowser(known->second.clean, note);
}

CleanBrowser *BrowserControl::separateBrowser(quint64 id) {
  const auto known = known_.find(id);
  const auto open =
      known != known_.end() ? clean_.find(known->second.clean) : clean_.end();
  return open != clean_.end() ? open->second.get() : nullptr;
}

void BrowserControl::closeEmptiedBrowser(quint64 id, QString &note) {
  CleanBrowser *const browser = separateBrowser(id);
  if (browser != nullptr && browser->isEmpty(true)) {
    closeSeparateBrowser(QString(browser->name()), note);
  }
}

void BrowserControl::saveHeapSnapshot(CleanBrowser &browser,
                                      const QJsonObject &reply,
                                      QString &note) const {
  QFile file;
  QString why;
  const bool saved =
      browser::openOutputFile(QStringLiteral("memory-"),
                              QStringLiteral(".heapsnapshot"),
                              QStringLiteral("heap snapshot"), &file, &why) &&
      browser.saveHeapSnapshot(
          reply.value(browser::kTargetIdKey).toString(), &file,
          [this] { return isCancelled(); }, &why);
  if (!saved && file.isOpen()) {
    file.remove();
  }
  note += (note.isEmpty() ? QString() : QStringLiteral("\n")) +
          (saved ? QStringLiteral("The heap snapshot, for the Memory panel of "
                                  "DevTools: %1")
                       .arg(QDir::toNativeSeparators(file.fileName()))
                 : QStringLiteral("There is no heap snapshot: %1").arg(why));
}

void BrowserControl::closeSeparateBrowser(const QString &name, QString &note) {
  // Told first: the name may be the browser's own, and goes with it.
  const QString said =
      isSavedBrowser(name)
          ? QStringLiteral("The saved browser \"%1\" is closed. What was "
                           "signed in to in it is kept.")
          : QStringLiteral("The separate browser \"%1\" is closed and its "
                           "profile deleted.");
  note += (note.isEmpty() ? QString() : QStringLiteral("\n")) + said.arg(name);
  closeCleanBrowser(name);
}

ToolResult BrowserControl::deleteSaved(const QJsonObject &arguments) {
  if (clean_settings_.window == CleanBrowserSettings::Window::Off) {
    return errorResult(cleanBrowsersOff());
  }
  const CleanProfile wanted =
      cleanProfileFrom(arguments.value(kDeleteSaved).toString());
  if (arguments.size() > 1 || !wanted.asked || !wanted.error.isEmpty() ||
      !isSavedBrowser(wanted.name)) {
    return errorResult(
        QStringLiteral("delete_saved stands alone and names a saved browser, "
                       "as \"saved:shop\"."));
  }
  forgetEndedBrowsers();
  QString why;
  if (!deleteSavedBrowser(wanted.name, &why)) {
    const QStringList there = savedBrowserNames();
    return errorResult(there.isEmpty() || there.contains(wanted.name)
                           ? why
                           : why + QStringLiteral(" There is: %1.")
                                       .arg(there.join(QStringLiteral(", "))));
  }
  lost_browsers_.remove(wanted.name);
  return {.text = QStringLiteral("The saved browser \"%1\" and what was signed "
                                 "in to in it are deleted.")
                      .arg(wanted.name),
          .is_error = false,
          .image_base64 = {},
          .image_mime = {}};
}

void BrowserControl::noteOwner(QHash<qint64, quint64> &owners, qint64 number,
                               quint64 id) {
  const auto owner = owners.constFind(number);
  const auto asked = known_.find(id);
  const auto holder =
      owner != owners.cend() ? known_.find(owner.value()) : known_.end();
  if (asked == known_.end() || holder == known_.end() ||
      asked->second.clean == holder->second.clean) {
    owners.insert(number, id);
    return;
  }
  clashing_browser_ = asked->second.clean.isEmpty() ? holder->second.clean
                                                    : asked->second.clean;
}

QJsonObject BrowserControl::askProfile(quint64 id) {
  QJsonObject payload;
  const ToolResult asked =
      exchange(id,
               session_.beginInternalCommand(QStringLiteral("profileState"), {},
                                             0, false),
               &payload);
  if (asked.is_error) {
    return {}; // an extension older than profiles: it cannot say
  }
  return payload;
}

quint64 BrowserControl::connectionForProfile(const QString &profile,
                                             QString *error) {
  const QString wanted = profile.trimmed();
  QStringList names;
  for (auto &[id, known] : known_) {
    (void)askProfile(id); // refreshes the name: it may have been renamed
    names << profileName(id);
    if (known.name.compare(wanted, Qt::CaseInsensitive) == 0 ||
        (!known.email.isEmpty() &&
         known.email.compare(wanted, Qt::CaseInsensitive) == 0)) {
      return id;
    }
  }
  *error = QStringLiteral("No Chrome profile named \"%1\" is connected to "
                          "this server; connected: %2.")
               .arg(wanted, names.isEmpty() ? QStringLiteral("none")
                                            : names.join(QStringLiteral(", ")));
  return 0;
}

quint64 BrowserControl::lastFocusedConnection() {
  if (known_.empty()) {
    return 0;
  }
  // The user is in their own browser: a separate one counts only while it is
  // all there is.
  std::vector<quint64> candidates;
  for (const auto &[id, known] : known_) {
    if (known.clean.isEmpty()) {
      candidates.push_back(id);
    }
  }
  if (candidates.empty()) {
    for (const auto &[id, known] : known_) {
      candidates.push_back(id);
    }
  }
  if (candidates.size() == 1) {
    return candidates.front();
  }
  quint64 best = candidates.front();
  double best_at = -1.0;
  for (const quint64 id : candidates) {
    const QJsonObject state = askProfile(id);
    if (state.value(QStringLiteral("focused")).toBool()) {
      return id; // the user is in this profile's window right now
    }
    const double at = state.value(QStringLiteral("focused_at")).toDouble(-1.0);
    // Ties -- nothing ever focused -- go to the oldest connection, which is
    // the first one met.
    if (at > best_at) {
      best = id;
      best_at = at;
    }
  }
  return best;
}

quint64 BrowserControl::currentConnection() {
  if (current_connection_ != 0 && known_.contains(current_connection_)) {
    return current_connection_;
  }
  return lastFocusedConnection();
}

quint64 BrowserControl::ownerOfTab(qint64 tab_id) {
  const auto known = tab_owner_.find(tab_id);
  if (known != tab_owner_.end() && known_.contains(known.value())) {
    return known.value();
  }
  for (const auto &[id, connection] : known_) {
    QJsonObject payload;
    const ToolResult asked = exchange(
        id,
        session_.beginInternalCommand(
            QStringLiteral("findTab"),
            QJsonObject{{QStringLiteral("tab_id"), tab_id}}, tab_id, false),
        &payload);
    if (!asked.is_error && payload.value(QStringLiteral("exists")).toBool()) {
      tab_owner_.insert(tab_id, id);
      return id;
    }
  }
  return 0;
}

quint64 BrowserControl::ownerOfWindow(qint64 window_id) {
  const auto known = window_owner_.find(window_id);
  if (known != window_owner_.end() && known_.contains(known.value())) {
    return known.value();
  }
  for (const auto &[id, connection] : known_) {
    (void)exchange(
        id, session_.beginCommand(QStringLiteral("browser_windows"), {}));
    const auto found = window_owner_.find(window_id);
    if (found != window_owner_.end()) {
      return found.value();
    }
  }
  return 0;
}

bool BrowserControl::fansOut(const QString &name,
                             const QJsonObject &arguments) const {
  if (known_.size() < 2) {
    return false; // one profile: the call goes to it, exactly as before
  }
  return name == QLatin1String("browser_tabs") ||
         name == QLatin1String("browser_windows") ||
         (name == QLatin1String("browser_release") &&
          !arguments.contains(QStringLiteral("tab_id")));
}

quint64 BrowserControl::routeOne(const QString &name,
                                 const QJsonObject &arguments, QString *error) {
  if (known_.empty()) {
    return 0; // nothing connected: the session refuses as it always has
  }
  const QString profile = arguments.value(QStringLiteral("profile")).toString();
  if (browser::toolTakesProfile(name) && !profile.trimmed().isEmpty()) {
    const CleanProfile clean = cleanProfileFrom(profile);
    if (!clean.asked) {
      return connectionForProfile(profile, error);
    }
    const quint64 separate = cleanConnection(clean.name);
    if (separate == 0) {
      setError(error, QStringLiteral("The separate browser \"%1\" closed as "
                                     "it was being used.")
                          .arg(clean.name));
    }
    return separate;
  }
  if (known_.size() == 1) {
    return known_.begin()->first;
  }
  if (name == QLatin1String("browser_record_stop") &&
      recording_connection_ != 0 && known_.contains(recording_connection_)) {
    return recording_connection_;
  }
  // A tab named outright, or through a ref bound to it (including
  // browser_fill_form's fields[i].ref).
  qint64 tab_id = 0;
  if (!browser::tabIdFromJson(arguments.value(QStringLiteral("tab_id")),
                              &tab_id)) {
    tab_id = session_.tabOfRefs(arguments);
  }
  if (tab_id > 0) {
    const quint64 owner = ownerOfTab(tab_id);
    // Not found anywhere: the agent's current profile answers, as the one
    // browser always did, that it has no such tab.
    return owner != 0 ? owner : currentConnection();
  }
  qint64 window_id = 0;
  if (name == QLatin1String("browser_window") &&
      browser::tabIdFromJson(arguments.value(QStringLiteral("window_id")),
                             &window_id)) {
    const quint64 owner = ownerOfWindow(window_id);
    return owner != 0 ? owner : currentConnection();
  }
  if (opensTab(name, arguments)) {
    return lastFocusedConnection();
  }
  return currentConnection();
}

void BrowserControl::learnFromReply(quint64 id, const QJsonObject &reply) {
  // Taken back by nothing but another connection: the user's setting for it
  // starts the extension anew.
  const QJsonValue opens_files =
      reply.value(QStringLiteral("opensFilesByPath"));
  if (const auto known = known_.find(id);
      known != known_.end() && opens_files.isBool()) {
    known->second.opens_files = opens_files.toBool();
  }
  qint64 parsed = 0;
  const auto ownTab = [this, id](qint64 tab_id) {
    noteOwner(tab_owner_, tab_id, id);
  };
  const auto ownWindow = [this, id](qint64 window_id) {
    noteOwner(window_owner_, window_id, id);
  };
  if (browser::tabIdFromJson(reply.value(QStringLiteral("tabId")), &parsed)) {
    ownTab(parsed);
  }
  const QJsonObject payload = reply.value(QStringLiteral("payload")).toObject();
  if (browser::tabIdFromJson(payload.value(QStringLiteral("tab_id")),
                             &parsed)) {
    ownTab(parsed);
  }
  if (browser::tabIdFromJson(payload.value(QStringLiteral("window_id")),
                             &parsed)) {
    ownWindow(parsed);
  }
  for (const QString &list :
       {QStringLiteral("tabs"), QStringLiteral("your_tabs"),
        QStringLiteral("opened_tabs")}) {
    for (const auto &entry : payload.value(list).toArray()) {
      const QJsonObject tab = entry.toObject();
      const QJsonValue tab_id = tab.contains(QStringLiteral("tab_id"))
                                    ? tab.value(QStringLiteral("tab_id"))
                                    : tab.value(QStringLiteral("id"));
      if (browser::tabIdFromJson(tab_id, &parsed)) {
        ownTab(parsed);
      }
      if (browser::tabIdFromJson(tab.value(QStringLiteral("window_id")),
                                 &parsed)) {
        ownWindow(parsed);
      }
    }
  }
  for (const auto &entry : payload.value(QStringLiteral("windows")).toArray()) {
    if (browser::tabIdFromJson(
            entry.toObject().value(QStringLiteral("window_id")), &parsed)) {
      ownWindow(parsed);
    }
  }
  // Evict tabs the reply reports as gone or closed so stale routing entries do
  // not accumulate or outlive a closed tab.
  for (const auto &entry :
       reply.value(QStringLiteral("goneTabIds")).toArray()) {
    if (browser::tabIdFromJson(entry, &parsed)) {
      tab_owner_.remove(parsed);
    }
  }
  for (const auto &entry : payload.value(QStringLiteral("closed")).toArray()) {
    if (browser::tabIdFromJson(entry, &parsed)) {
      tab_owner_.remove(parsed);
    }
  }
  // The profile's name as the extension says it now: renamed on the options
  // page since it attached, or first known now.
  const auto known = known_.find(id);
  if (known == known_.end() || !known->second.clean.isEmpty()) {
    return; // a separate browser has the name it was asked for by
  }
  const QJsonValue name = payload.contains(QStringLiteral("profile_name"))
                              ? payload.value(QStringLiteral("profile_name"))
                              : payload.value(QStringLiteral("profile"));
  const BridgePeerProfile said =
      peerProfileFromJson(name, payload.value(QStringLiteral("profile_email")));
  if (!said.name.isEmpty()) {
    known->second.name = said.name;
  }
  if (!said.email.isEmpty()) {
    known->second.email = said.email;
  }
}

namespace {

// A tab or window of a listing with the name of the profile it is in, which a
// call that acts on it can give.
QJsonObject withProfile(const QJsonValue &entry, const QString &profile) {
  QJsonObject object = entry.toObject();
  object.insert(QStringLiteral("profile"), profile);
  return object;
}

// The reply @p payload to @p command of the separate browser @p name. Its
// extension knows only the name it made up for its profile, and names it in a
// listing for nobody. Agents are told the one the browser was asked for by.
QJsonObject inSeparateBrowser(QJsonObject payload, const QString &command,
                              const QString &name) {
  if (payload.contains(QStringLiteral("profile")) ||
      command == QLatin1String("newTab")) {
    payload.insert(QStringLiteral("profile"), name);
  }
  if (command == QLatin1String("listTabs") ||
      command == QLatin1String("listWindows")) {
    for (const QString &list :
         {QStringLiteral("tabs"), QStringLiteral("your_tabs"),
          QStringLiteral("windows")}) {
      QJsonArray entries = payload.value(list).toArray();
      std::transform(
          entries.cbegin(), entries.cend(), entries.begin(),
          [&](const QJsonValue &entry) { return withProfile(entry, name); });
      if (!entries.isEmpty()) {
        payload.insert(list, entries);
      }
    }
  }
  return payload;
}

} // namespace

// Fan a profile-agnostic tool call (browser_tabs, browser_windows, or
// browser_release) out across every connected Chrome profile and merge their
// replies into one JSON envelope while tagging per-profile ownership.
ToolResult BrowserControl::fanOut(const QString &name,
                                  const QJsonObject &arguments) {
  QJsonArray tabs;
  QJsonArray your_tabs;
  QJsonArray windows;
  QJsonArray closed;
  QJsonArray handed_back;
  QJsonArray kept_open;
  QJsonArray not_closed;
  QJsonArray profiles;
  QJsonArray failed;
  qint64 count = 0;
  qint64 still_held = 0;
  qint64 other_agents_held = 0;
  bool capped = false;
  QString note;
  const auto append = [](QJsonArray &into, const QJsonArray &from,
                         const auto &transform) {
    for (const auto &entry : from) {
      into.append(transform(entry));
    }
  };
  // Query each live relay sequentially and accumulate both succeeded items and
  // per-profile failures so one unresponsive profile does not hide the rest.
  for (const auto &[id, known] : known_) {
    QJsonObject payload;
    const ToolResult one =
        exchange(id, session_.beginCommand(name, arguments), &payload);
    const QString profile = profileName(id);
    if (one.is_error) {
      failed.append(QJsonObject{{QStringLiteral("profile"), profile},
                                {QStringLiteral("error"), one.text}});
      continue;
    }
    profiles.append(profile);
    const auto tag = [&](const QJsonValue &entry) {
      return withProfile(entry, profile);
    };
    const auto keep = [](const QJsonValue &entry) { return entry; };
    append(tabs, payload.value(QStringLiteral("tabs")).toArray(), tag);
    append(your_tabs, payload.value(QStringLiteral("your_tabs")).toArray(),
           tag);
    append(windows, payload.value(QStringLiteral("windows")).toArray(), tag);
    append(closed, payload.value(QStringLiteral("closed")).toArray(), keep);
    append(handed_back, payload.value(QStringLiteral("handed_back")).toArray(),
           keep);
    append(kept_open, payload.value(QStringLiteral("kept_open")).toArray(),
           keep);
    append(not_closed, payload.value(QStringLiteral("not_closed")).toArray(),
           keep);
    count += payload.value(QStringLiteral("count")).toInteger();
    still_held += payload.value(QStringLiteral("tabs_still_held")).toInteger();
    other_agents_held +=
        payload.value(QStringLiteral("other_agents_tabs_held")).toInteger();
    capped = capped || payload.value(QStringLiteral("capped")).toBool();
    if (name == QLatin1String("browser_release")) {
      closeReleasedBrowser(id, arguments, payload, note);
    }
  }
  // If every profile failed, surface the error directly instead of returning an
  // empty success envelope.
  if (profiles.isEmpty() && !failed.isEmpty()) {
    if (failed.size() == 1) {
      return {.text = failed.first()
                          .toObject()
                          .value(QStringLiteral("error"))
                          .toString(),
              .is_error = true,
              .image_base64 = {},
              .image_mime = {}};
    }
    QStringList messages;
    for (const auto &entry : failed) {
      const QJsonObject obj = entry.toObject();
      messages.append(QStringLiteral("%1: %2").arg(
          obj.value(QStringLiteral("profile")).toString(),
          obj.value(QStringLiteral("error")).toString()));
    }
    return {.text = messages.join(QStringLiteral("; ")),
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  QJsonObject merged{{QStringLiteral("profiles"), profiles}};
  if (name == QLatin1String("browser_tabs")) {
    merged.insert(QStringLiteral("tabs"), tabs);
    merged.insert(QStringLiteral("your_tabs"), your_tabs);
    merged.insert(QStringLiteral("count"), static_cast<double>(count));
    merged.insert(QStringLiteral("capped"), capped);
  } else if (name == QLatin1String("browser_windows")) {
    merged.insert(QStringLiteral("windows"), windows);
  } else {
    merged.insert(QStringLiteral("ok"), failed.isEmpty());
    merged.insert(QStringLiteral("closed"), closed);
    merged.insert(QStringLiteral("handed_back"), handed_back);
    merged.insert(QStringLiteral("kept_open"), kept_open);
    if (!not_closed.isEmpty()) {
      merged.insert(QStringLiteral("not_closed"), not_closed);
    }
    merged.insert(QStringLiteral("tabs_still_held"),
                  static_cast<double>(still_held));
    if (other_agents_held > 0) {
      merged.insert(QStringLiteral("other_agents_tabs_held"),
                    static_cast<double>(other_agents_held));
    }
  }
  if (!failed.isEmpty()) {
    merged.insert(QStringLiteral("failed"), failed);
  }
  const QString merged_text =
      QString::fromUtf8(QJsonDocument(merged).toJson(QJsonDocument::Compact));
  constexpr qsizetype kMaxMergedReplyChars = qsizetype{8} * 1024 * 1024;
  if (merged_text.size() > kMaxMergedReplyChars) {
    return {.text = QStringLiteral(
                "The combined browser reply is too large to return."),
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  return {.text = merged_text,
          .is_error = false,
          .image_base64 = {},
          .image_mime = {},
          .note = note};
}

ToolResult BrowserControl::resolveTargets(quint64 id, const QString &name,
                                          QJsonObject &arguments,
                                          QString &note) {
  const browser::TargetPhrases targets =
      browser::targetPhrases(name, arguments);
  if (!targets.error.isEmpty()) {
    return errorResult(targets.error);
  }
  if (targets.phrases.isEmpty()) {
    return {};
  }
  const auto deadline = Clock::now() + kTargetWait;
  ToolResult located;
  std::chrono::milliseconds pause{0};
  for (;;) {
    Lacks lacks = Lacks::kNone;
    QJsonObject reply;
    ToolResult answer = exchangeOnce(
        id, session_.beginLocate(targets.phrases, arguments, pause), &reply,
        true, lacks);
    const bool paused = reply.value(browser::kPausedKey).toBool();
    // That a large page still has nothing of the name is learned from the few
    // elements it could be. The whole page is read once to say what comes
    // near, and at the end once more.
    if (lacks == Lacks::kNotEnough ||
        (lacks == Lacks::kNothing &&
         (located.text.isEmpty() || Clock::now() >= deadline))) {
      answer = exchange(id, session_.askForAll());
      lacks = Lacks::kNone;
    }
    if (lacks == Lacks::kNone) {
      located = answer;
    }
    if (!located.is_error ||
        !located.text.startsWith(browser::kNoTargetMatch) || isCancelled() ||
        Clock::now() >= deadline) {
      break;
    }
    // The extension sees to the next pause, which ends once the page changes.
    // One that has shown it cannot is older, and the pause is made here.
    if (pause.count() > 0 && !paused) {
      std::this_thread::sleep_for(kTargetPoll);
    }
    pause = kTargetPoll;
  }
  if (located.is_error) {
    return located;
  }
  const QStringList refs = located.text.split(QLatin1Char('\n'));
  arguments = browser::withTargetRefs(arguments, refs);
  QStringList found;
  for (qsizetype i = 0; i < refs.size(); ++i) {
    found.append(QStringLiteral("target \"%1\" is %2 [ref=%3]")
                     .arg(targets.phrases.at(i),
                          session_.describeRef(refs.at(i)), refs.at(i)));
  }
  note = found.join(QLatin1Char('\n'));
  return {};
}

ToolResult BrowserControl::dispatch(const QString &name,
                                    const QJsonObject &given) {
  // A server that stood down at launch (another instance owned the bridge at
  // that instant) tries again on demand: the owner may have been a short-lived
  // tool listing that has long since exited, and a browser tool call is the
  // moment the bridge is wanted.
  if (!started_) {
    QString why;
    if (!start(&why)) {
      return {.text = QStringLiteral("Browser control is unavailable: %1")
                          .arg(why.isEmpty()
                                   ? QStringLiteral(
                                         "the bridge pipe failed to start.")
                                   : why),
              .is_error = true,
              .image_base64 = {},
              .image_mime = {}};
    }
  }
  if (name == QLatin1String("browser_release") &&
      given.contains(kDeleteSaved)) {
    const QString why = session_.argumentsError(name, given);
    return why.isEmpty() ? deleteSaved(given) : errorResult(why);
  }
  // A separate browser is started by the call that names it, once the call is
  // known to make sense, and such a call has no need of the user's browser.
  const CleanProfile clean =
      browser::toolTakesProfile(name)
          ? cleanProfileFrom(given.value(QStringLiteral("profile")).toString())
          : CleanProfile{};
  QString note;
  if (clean.asked) {
    QString why = session_.argumentsError(name, given);
    if (!why.isEmpty() ||
        !openCleanBrowser(clean, opensTab(name, given), &note, &why)) {
      return errorResult(why);
    }
  }
  // No relay yet: make sure the extension can still find this server. The
  // rendezvous record can be lost to a concurrent short-lived instance that
  // wrote it last and removed it on exit; re-publishing it here means the
  // extension's next reconnect lands on this session without a restart.
  if (!pipe_.clientConnected()) {
    QString why;
    if (!pipe_.ensurePublished(&why)) {
      return {.text = QStringLiteral("Browser not connected: %1").arg(why),
              .is_error = true,
              .image_base64 = {},
              .image_mime = {}};
    }
    // The first call of a newly started agent routinely lands before the
    // extension has found this server, and a call just after an extension
    // reload lands while it reattaches. Refusing those sends the agent off to
    // diagnose a browser that is seconds from working, so they wait a little
    // -- but only when an attachment is plausibly on its way, so a server with
    // no browser at all still answers at once.
    if (relayPlausiblyAttaching()) {
      awaitAttachingRelay();
    }
  }
  if (isCancelled()) {
    return {.text = QStringLiteral("Request cancelled."),
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  syncConnections();
  if (fansOut(name, given)) {
    return fanOut(name, given);
  }
  QJsonObject arguments = given;
  QString route_error;
  const quint64 target = routeOne(name, arguments, &route_error);
  if (!route_error.isEmpty()) {
    return {.text = route_error,
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  last_route_ = target;
  if (target != 0) {
    current_connection_ = target;
  }
  ToolResult unresolved = resolveTargets(target, name, arguments, note);
  if (unresolved.is_error) {
    return unresolved;
  }
  // The calls that are not one command: their files go first, in pieces the
  // bridge can carry, and the command that uses them follows.
  if (name == QLatin1String("browser_upload") ||
      (name == QLatin1String("browser_clipboard") &&
       arguments.contains(QStringLiteral("paths")))) {
    ToolResult sent = invokeWithFiles(target, name, arguments);
    if (!note.isEmpty()) {
      sent.note =
          sent.note.isEmpty() ? note : note + QLatin1Char('\n') + sent.note;
    }
    return sent;
  }
  const bool wants_snapshot =
      name == QLatin1String("browser_performance") &&
      arguments.value(QStringLiteral("action")) == QLatin1String("memory") &&
      arguments.value(QStringLiteral("save")).toBool();
  if (wants_snapshot && pipe_.clientConnected() &&
      separateBrowser(target) == nullptr) {
    return errorResult(QStringLiteral(
        "Chrome gives a heap snapshot to whoever started it, not to an "
        "extension. Open the page in a separate browser (browser_new_tab with "
        "profile \"clean\") to save one. Without save, action \"memory\" says "
        "in "
        "any browser what grew, by class."));
  }
  const browser::BrowserBridgeSession::Outgoing outgoing =
      session_.beginCommand(name, arguments);
  // "The extension is not attached" is true but unhelpful when the reason is
  // that Chrome starts a DIFFERENT copy of this program: the relay it launches
  // refuses a bridge served by another image, correctly, and the operator is
  // left with nothing to act on. Say which executable is registered and which
  // one is serving.
  if (!outgoing.ok && !pipe_.clientConnected()) {
    const BrowserExtensionInstaller installer;
    const QString registration =
        nativeHostRegistrationNote(installer.registeredHostExecutable(),
                                   QCoreApplication::applicationFilePath());
    QString text = outgoing.error;
    if (!registration.isEmpty()) {
      text += QStringLiteral(" ") + registration;
    }
    if (clean_settings_.window != CleanBrowserSettings::Window::Off) {
      text += QStringLiteral(" A page that needs none of the user's sign-ins "
                             "can be opened without it, in a separate empty "
                             "browser: browser_new_tab with profile "
                             "\"clean\".");
    }
    return errorResult(text);
  }
  QJsonObject payload;
  ToolResult result = exchange(target, outgoing, &payload);
  if (name == QLatin1String("browser_release") && !result.is_error) {
    closeReleasedBrowser(target, arguments, payload, note);
  } else if (const auto opened = clean_.find(clean.name);
             opened != clean_.end() && opensTab(name, arguments) &&
             !result.is_error) {
    opened->second->hadTab();
  } else if (name == QLatin1String("browser_close_tab") ||
             name == QLatin1String("browser_window") || clean.asked) {
    closeEmptiedBrowser(target, note);
  } else if (CleanBrowser *const browser = separateBrowser(target);
             wants_snapshot && browser != nullptr && !result.is_error) {
    saveHeapSnapshot(*browser, payload, note);
  }
  result.note = std::move(note);
  if (name == QLatin1String("browser_record_start") && !result.is_error &&
      target != 0) {
    recording_connection_ = target;
  } else if (name == QLatin1String("browser_record_stop")) {
    recording_connection_ = 0;
  }
  return result;
}

ToolResult BrowserControl::exchange(
    quint64 id, const browser::BrowserBridgeSession::Outgoing &outgoing,
    QJsonObject *reply_payload, bool forward_beats) {
  Lacks lacks = Lacks::kNone;
  ToolResult result =
      exchangeOnce(id, outgoing, reply_payload, forward_beats, lacks);
  if (lacks != Lacks::kNone) {
    result = exchangeOnce(id, session_.askForAll(), reply_payload,
                          forward_beats, lacks);
  }
  return result;
}

ToolResult BrowserControl::exchangeOnce(
    quint64 id, const browser::BrowserBridgeSession::Outgoing &outgoing,
    QJsonObject *reply_payload, bool forward_beats, Lacks &lacks) {
  lacks = Lacks::kNone;
  if (!outgoing.ok) {
    return {.text = outgoing.error,
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  if (isCancelled()) {
    session_.retireOutstanding();
    return {.text = QStringLiteral("Request cancelled."),
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  BrowserBridgePipeServer::ProgressCallback progress_cb;
  if (forward_beats && active_call_options_.on_progress) {
    progress_cb =
        [reporter = active_call_options_.on_progress](const QJsonObject &beat) {
          const double elapsed =
              beat.value(QStringLiteral("elapsed_ms")).toDouble(0.0);
          const QString cmd = beat.value(QStringLiteral("cmd")).toString();
          const QString msg =
              cmd.isEmpty() ? QStringLiteral("Working (%1 ms elapsed)")
                                  .arg(static_cast<qint64>(elapsed))
                            : QStringLiteral("%1 still running (%2 ms elapsed)")
                                  .arg(cmd)
                                  .arg(static_cast<qint64>(elapsed));
          reporter(elapsed, std::nullopt, msg);
        };
  }
  const BrowserBridgePipeServer::Exchange answered =
      id != 0
          ? pipe_.sendCommandAwaitReply(id, outgoing.frame,
                                        std::move(progress_cb))
          : pipe_.sendCommandAwaitReply(outgoing.frame, std::move(progress_cb));
  if (!answered.ok) {
    // The transport failed (no relay, or a deadline/reset). Retire the
    // outstanding op so a late-arriving reply for it can never be mis-paired to
    // the next call.
    session_.retireOutstanding();
    return {.text = answered.error,
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  QJsonObject reply = answered.reply;
  if (const auto known = known_.find(id);
      known != known_.end() && !known->second.clean.isEmpty()) {
    reply.insert(QStringLiteral("payload"),
                 inSeparateBrowser(
                     reply.value(QStringLiteral("payload")).toObject(),
                     outgoing.frame.value(QStringLiteral("cmd")).toString(),
                     known->second.clean));
  }
  const browser::BrowserBridgeSession::Incoming incoming =
      session_.onReply(reply);
  if (!incoming.matched) {
    // Retire the still-outstanding op so a mismatched reply cannot permanently
    // wedge the session in "already in progress".
    session_.retireOutstanding();
    return {.text = QStringLiteral(
                "The browser reply did not correlate to the request."),
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  if (id != 0) {
    learnFromReply(id, reply);
  }
  if (reply_payload != nullptr) {
    *reply_payload = reply.value(QStringLiteral("payload")).toObject();
  }
  if (incoming.is_error) {
    return {.text = incoming.error,
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  lacks = incoming.lacks;
  return {.text = incoming.text,
          .is_error = false,
          .image_base64 = incoming.image_base64,
          .image_mime = incoming.image_mime};
}

ToolResult BrowserControl::invokeWithFiles(quint64 id, const QString &name,
                                           const QJsonObject &arguments) {
  // Check browser connectivity BEFORE touching local files on disk so a
  // disconnected server does not act as a filesystem existence oracle.
  if (!session_.connected()) {
    return exchange(id, session_.beginCommand(name, arguments));
  }
  // Refuse a malformed call before any file is read or sent: chunks that went
  // ahead of a command the contract then rejects would sit in the extension's
  // buffer, which holds only a few uploads, until the session ended.
  const QString refused = session_.argumentsError(name, arguments);
  if (!refused.isEmpty()) {
    return {.text = refused,
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  // Read and bound the files BEFORE anything is sent: a refusal that arrives
  // after half a file is on the wire has already spent the bridge on bytes the
  // page was never going to get.
  QStringList paths;
  const QJsonArray requested =
      arguments.value(QStringLiteral("paths")).toArray();
  // `const auto &`: a QJsonArray's iterator hands back QJsonValueConstRef, and
  // binding that to a QJsonValue reference converts through a temporary on
  // every element.
  for (const auto &value : requested) {
    paths.append(value.toString());
  }
  const QString roots =
      QString::fromLocal8Bit(qgetenv("CHROME_CONTROL_MCP_UPLOAD_ROOTS"));
  if (name == QLatin1String("browser_upload") && extensionStagesUploads(id)) {
    return deliverUpload(id, name, arguments, paths, roots);
  }
  // Held whole until assigned: a clipboard's files, which the worker keeps
  // until a paste, and every file for an extension older than 1.11.0, which
  // keeps each piece in its worker. Both stay at the bound that has always
  // applied, and a refusal says which applies and what would lift it.
  const QString versions = connectionExtensionVersion(id);
  const QString held_whole =
      name == QLatin1String("browser_upload")
          ? QStringLiteral(
                "The Chrome extension running is %1, which holds a file "
                "whole and carries at most 16 MiB; reload Chrome Control MCP "
                "at chrome://extensions to send larger files.")
                .arg(versions.isEmpty() ? QStringLiteral("older than 1.9.0")
                                        : versions)
          : QStringLiteral("A clipboard holds a file whole, at most 16 MiB.");
  const browser::UploadBatch batch = browser::readUploadFiles(
      paths, roots, name, browser::kMaxUploadFileBytes, held_whole);
  if (!batch.ok) {
    return {.text = batch.error,
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  // Every file gets an id of its own so the extension can hold several at once
  // and match each piece to the file it belongs to. Every piece goes to the
  // profile the command itself goes to, which holds the files it names.
  QJsonArray manifest;
  int index = 0;
  for (const browser::UploadFile &file : batch.files) {
    const QString upload_id =
        QStringLiteral("u-%1-%2").arg(++upload_counter_).arg(index++);
    const int total = static_cast<int>(file.chunks.size());
    for (int seq = 0; seq < total; ++seq) {
      if (isCancelled()) {
        return {.text = QStringLiteral("Request cancelled."),
                .is_error = true,
                .image_base64 = {},
                .image_mime = {}};
      }
      const browser::BrowserBridgeSession::Outgoing chunk =
          session_.beginInternalCommand(
              QStringLiteral("uploadChunk"),
              QJsonObject{{QStringLiteral("upload_id"), upload_id},
                          {QStringLiteral("seq"), seq},
                          {QStringLiteral("total"), total},
                          {QStringLiteral("data"), file.chunks.at(seq)}});
      const ToolResult sent = exchange(id, chunk, nullptr, false);
      if (sent.is_error) {
        // Say which file and where it stopped: "the upload failed" leaves a
        // caller with several files and no idea which one to look at. Single-
        // pass arg() so an untrusted filename containing "%2" is not rescanned.
        return {.text =
                    QStringLiteral("Sending %1 failed at piece %2 of %3: %4")
                        .arg(file.name, QString::number(seq + 1),
                             QString::number(total), sent.text),
                .is_error = true,
                .image_base64 = {},
                .image_mime = {}};
      }
      if (active_call_options_.on_progress) {
        active_call_options_.on_progress(
            static_cast<double>(seq + 1), static_cast<double>(total),
            QStringLiteral("Uploading %1 (%2/%3)")
                .arg(file.name, QString::number(seq + 1),
                     QString::number(total)));
      }
    }
    QJsonObject entry{{QStringLiteral("upload_id"), upload_id},
                      {QStringLiteral("name"), file.name},
                      {QStringLiteral("mime"), file.mime},
                      {QStringLiteral("size"), file.size}};
    if (!file.rel_path.isEmpty()) {
      entry.insert(QStringLiteral("rel_path"), file.rel_path);
    }
    manifest.append(entry);
  }
  // The element is resolved the way every other by-ref tool resolves it, and
  // the manifest is added to that translated command: the paths themselves stop
  // here, so nothing downstream ever learns where on the disk a file came from.
  browser::BrowserBridgeSession::Outgoing apply =
      session_.beginCommand(name, arguments);
  if (apply.ok) {
    apply.frame.insert(QStringLiteral("files"), manifest);
  }
  return exchange(id, apply);
}

QString BrowserControl::connectionExtensionVersion(quint64 id) const {
  const auto known = known_.find(id);
  if (known != known_.end()) {
    return known->second.info.versions.extension;
  }
  // Not routed through the connection map (one connection, before it was
  // synced): the newest connection's, which is the one being used.
  return pipe_.peerVersions().extension;
}

bool BrowserControl::extensionStagesUploads(quint64 id) const {
  // uploadStage arrived with 1.11.0; an older extension answers it with
  // "Unknown command", and one older than 1.9.0 says no version at all.
  static const QVersionNumber kStagesUploads(1, 11, 0);
  return QVersionNumber::fromString(connectionExtensionVersion(id)) >=
         kStagesUploads;
}

namespace {

// What takes seconds to send in pieces.
constexpr qint64 kSlowUploadBytes = 8LL * 1024 * 1024;

// What an upload says of one file, @p source naming where its bytes are.
QJsonObject manifestEntry(const browser::UploadSource &file, const QString &key,
                          const QString &source) {
  QJsonObject entry{{key, source},
                    {QStringLiteral("name"), file.name},
                    {QStringLiteral("mime"), file.mime},
                    {QStringLiteral("size"), static_cast<double>(file.size)}};
  if (!file.rel_path.isEmpty()) {
    entry.insert(QStringLiteral("rel_path"), file.rel_path);
  }
  return entry;
}

} // namespace

ToolResult BrowserControl::deliverUpload(quint64 id, const QString &name,
                                         const QJsonObject &arguments,
                                         const QStringList &paths,
                                         const QString &roots) {
  const browser::UploadCap cap = browser::uploadCapFromValue(
      QString::fromLocal8Bit(qgetenv("CHROME_CONTROL_MCP_UPLOAD_MAX_MB")));
  const QString over_cap =
      cap.problem.isEmpty()
          ? QStringLiteral("Set CHROME_CONTROL_MCP_UPLOAD_MAX_MB (MiB, at most "
                           "%1) to send larger files.")
                .arg(browser::kMaxUploadCapMiB)
          : cap.problem + QLatin1Char('.');
  const browser::UploadPlan plan =
      browser::planUploadFiles(paths, roots, cap.bytes, over_cap, name);
  if (!plan.ok) {
    return {.text = plan.error,
            .is_error = true,
            .image_base64 = {},
            .image_mime = {}};
  }
  // Confined to folders, what is sent is what was checked: the bytes of the
  // file opened then. A path is looked up again by Chrome, and could by then
  // lead out of them.
  const auto known = known_.find(id);
  const std::optional<bool> opens_files =
      known == known_.end() ? std::nullopt : known->second.opens_files;
  if (!roots.isEmpty() || !opens_files.has_value()) {
    return uploadInPieces(id, name, arguments, plan);
  }
  if (*opens_files) {
    std::optional<ToolResult> done = uploadByPath(id, name, arguments, plan);
    return done.has_value() ? *std::move(done)
                            : uploadInPieces(id, name, arguments, plan);
  }
  const qint64 bytes =
      std::accumulate(plan.files.cbegin(), plan.files.cend(), qint64{0},
                      [](qint64 sum, const browser::UploadSource &file) {
                        return sum + file.size;
                      });
  const bool slow = bytes >= kSlowUploadBytes;
  ToolResult sent = uploadInPieces(id, name, arguments, plan);
  // The connection can have gone meanwhile, and with it what is known of it.
  if (const auto still = known_.find(id); slow && !sent.is_error &&
                                          still != known_.end() &&
                                          still->second.upload_tip_due) {
    still->second.upload_tip_due = false;
    sent.note = QStringLiteral(
        "These files had to be copied into the page piece by piece. Tell the "
        "user that uploads take no time once \"Allow access to file URLs\" is "
        "on "
        "for Chrome Control MCP, under Details in chrome://extensions.");
  }
  return sent;
}

std::optional<ToolResult>
BrowserControl::uploadByPath(quint64 id, const QString &name,
                             const QJsonObject &arguments,
                             const browser::UploadPlan &plan) {
  QJsonArray files;
  for (const browser::UploadSource &file : plan.files) {
    files.append(manifestEntry(file, QStringLiteral("path"),
                               QDir::toNativeSeparators(file.path)));
  }
  browser::BrowserBridgeSession::Outgoing apply =
      session_.beginCommand(name, arguments);
  if (apply.ok) {
    apply.frame.insert(QStringLiteral("files"), files);
  }
  QJsonObject payload;
  ToolResult result = exchange(id, apply, &payload);
  // A Chrome in a sandbox of its own (a Snap or Flatpak package), or one on
  // another system than this server, does not see this server's disk.
  if (payload.value(QStringLiteral("needs_bytes")).toBool()) {
    return std::nullopt;
  }
  return result;
}

ToolResult BrowserControl::uploadInPieces(quint64 id, const QString &name,
                                          const QJsonObject &arguments,
                                          const browser::UploadPlan &plan) {
  // Each piece goes where the file will be used, so the page can hold it
  // until the last arrives: the tab the upload names (or the session's own),
  // and the element its ref names, in the frame that has it, translated
  // exactly as the upload itself will be. Without a ref the extension uses the
  // picker the page opened.
  const QJsonObject target = session_.previewCommand(name, arguments);
  QJsonObject address;
  qint64 target_tab_id = 0;
  (void)browser::tabIdFromJson(target.value(QStringLiteral("tab_id")),
                               &target_tab_id);
  for (const QString &key :
       {QStringLiteral("tab_id"), QStringLiteral("backendNodeId"),
        QStringLiteral("frame_id")}) {
    if (target.contains(key)) {
      address.insert(key, target.value(key));
    }
  }
  const QString target_ref = arguments.value(QStringLiteral("ref")).toString();
  QJsonArray manifest;
  int index = 0;
  for (const browser::UploadSource &file : plan.files) {
    const QString upload_id =
        QStringLiteral("u-%1-%2").arg(++upload_counter_).arg(index++);
    browser::UploadPieceReader reader(file);
    const int total = reader.total();
    for (int seq = 0; seq < total; ++seq) {
      if (isCancelled()) {
        return {.text = QStringLiteral("Request cancelled."),
                .is_error = true,
                .image_base64 = {},
                .image_mime = {}};
      }
      // Stop immediately if a navigation/detach invalidated the target ref or
      // tab between chunks rather than streaming the rest of a huge file.
      // Fast O(1) state check avoids re-running full schema validation on
      // every 384 KiB piece; only formats the exact refusal on staleness.
      if (seq > 0) {
        const bool maybe_invalid =
            !session_.connected() ||
            (!target_ref.isEmpty() && session_.tabForRef(target_ref) == 0) ||
            (target_tab_id != 0 ? session_.tabStale(target_tab_id)
                                : session_.refIndexStale());
        if (maybe_invalid) {
          const QString invalid = session_.argumentsError(name, arguments);
          if (!invalid.isEmpty()) {
            return {.text = invalid,
                    .is_error = true,
                    .image_base64 = {},
                    .image_mime = {}};
          }
        }
      }
      QString data;
      QString error;
      if (!reader.next(&data, &error)) {
        return {.text = error,
                .is_error = true,
                .image_base64 = {},
                .image_mime = {}};
      }
      QJsonObject piece = address;
      piece.insert(QStringLiteral("upload_id"), upload_id);
      piece.insert(QStringLiteral("seq"), seq);
      piece.insert(QStringLiteral("total"), total);
      piece.insert(QStringLiteral("size"), static_cast<double>(file.size));
      piece.insert(QStringLiteral("data"), data);
      const ToolResult sent =
          exchange(id,
                   session_.beginInternalCommand(QStringLiteral("uploadStage"),
                                                 piece, target_tab_id),
                   nullptr, false);
      if (sent.is_error) {
        return {.text =
                    QStringLiteral("Sending %1 failed at piece %2 of %3: %4")
                        .arg(file.name, QString::number(seq + 1),
                             QString::number(total), sent.text),
                .is_error = true,
                .image_base64 = {},
                .image_mime = {}};
      }
      if (active_call_options_.on_progress) {
        active_call_options_.on_progress(
            static_cast<double>(seq + 1), static_cast<double>(total),
            QStringLiteral("Uploading %1 (%2/%3)")
                .arg(file.name, QString::number(seq + 1),
                     QString::number(total)));
      }
    }
    manifest.append(
        manifestEntry(file, QStringLiteral("upload_id"), upload_id));
  }
  browser::BrowserBridgeSession::Outgoing apply =
      session_.beginCommand(name, arguments);
  if (apply.ok) {
    apply.frame.insert(QStringLiteral("files"), manifest);
  }
  return exchange(id, apply);
}

} // namespace chrome_control_mcp
