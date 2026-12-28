// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#pragma once

#include <QByteArray>
#include <QFile>
#include <QJsonObject>
#include <QLockFile>
#include <QString>
#include <QStringList>
#include <QtGlobal>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <thread>

/// @file clean_browser.h
/// @brief A separate browser this server starts itself, on an empty profile
/// that is deleted when the browser is done with.
///
/// An agent asks for one by naming the profile "clean" (or "clean:<name>" for
/// more than one at a time). It is the browser installed on this computer,
/// started with a user data directory of its own, so nothing of the user's --
/// sign-ins, cookies, history, open tabs -- is in it, and nothing done in it
/// reaches the user's own profile.
///
/// It is driven exactly as the user's browser is: by the same extension,
/// through a relay the browser starts, admitted by the same checks. Two things
/// are this file's own. The extension is loaded over Chrome's debugging pipe, a
/// pair of anonymous pipes only this process and the browser hold; no network
/// port is opened. And the relay finds this server alone, because the browser
/// is started with a rendezvous directory of its own, so no other server on the
/// computer is ever offered the browser.
///
/// One named "saved:..." keeps its profile, and with it what was signed in to
/// there, for the next time a server opens it. Everything else about it is the
/// same, and one server has it at a time.
///
/// Chrome started this way goes on running, unseen, once its last window is
/// closed. CleanBrowser looks after that: a browser without a tab is closed
/// within a few seconds, whoever closed the last one, and its profile deleted.
///
/// The browser ends with the server however the server ends: Chrome quits when
/// its debugging pipe closes. A folder a killed server left is removed by the
/// next one (sweepCleanBrowserFolders).
namespace chrome_control_mcp {

/// How many separate browsers one server runs at a time. Each is a whole
/// browser, and each takes one of the server's kMaxBridgeConnections places.
inline constexpr int kMaxCleanBrowsers = 4;

/// What a call's `profile` says about separate browsers.
struct CleanProfile {
  bool asked{false}; ///< It names one: "clean", "clean:..." or "saved:...".
  QString name;      ///< Its name as agents see it, lowercase: "clean:shop".
  QString error;     ///< Why the name cannot be used, when it cannot.
};

/// Read @p profile. Anything but "clean", "clean:..." and "saved:..." names a
/// profile of the user's and is left alone (asked == false). Pure.
[[nodiscard]] CleanProfile cleanProfileFrom(const QString &profile);

/// Whether the profile of the separate browser @p name is kept. Pure.
[[nodiscard]] bool isSavedBrowser(const QString &name);
/// Where what is kept of the saved browser @p name is, or would be: the profile
/// and a note of the program it belongs to. Empty when the user has no place
/// for it, and for a browser whose profile is not kept.
[[nodiscard]] QString savedBrowserFolder(const QString &name);
/// The names of the saved browsers there are, "saved:..." each.
[[nodiscard]] QStringList savedBrowserNames();
/// Delete the saved browser @p name, which no server may have open. False with
/// @p error set when that cannot be done.
[[nodiscard]] bool deleteSavedBrowser(const QString &name, QString *error);

/// What the person running the server decided about separate browsers.
struct CleanBrowserSettings {
  enum class Window : std::uint8_t { Off, Visible, Headless };
  Window window{Window::Off};
  QString program;       ///< The browser to start; empty: the installed one.
  QStringList arguments; ///< Added to its command line.
  QString why_off;       ///< Said to an agent that asks while they are off.

  /// Read the three settings. @p mode is "", "visible", "headless" or "off";
  /// anything else is a mistake, and turns the feature off rather than guess.
  /// Left empty it is a visible window, or headless where @p has_display says
  /// there is no screen to show one on. Pure.
  [[nodiscard]] static CleanBrowserSettings parse(const QString &mode,
                                                  const QString &program,
                                                  const QString &arguments,
                                                  bool has_display);

  /// CHROME_CONTROL_MCP_CLEAN_BROWSER, CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH
  /// and CHROME_CONTROL_MCP_CLEAN_BROWSER_ARGS.
  [[nodiscard]] static CleanBrowserSettings fromEnvironment();
};

/// The browser to start for the one called @p name: the one @p settings names,
/// else the one its kept profile is of, else the one the user is running now
/// (@p user_browser_pid, 0 for none), else the first installed one. Empty with
/// @p error set when there is none, or when the one of a kept profile is gone.
[[nodiscard]] QString cleanBrowserProgram(const CleanBrowserSettings &settings,
                                          const QString &name,
                                          quint64 user_browser_pid,
                                          QString *error);

/// Where the folders of separate browsers are kept: in
/// CHROME_CONTROL_MCP_DATA_DIR when that is set, else in the user's cache
/// directory. Empty when the user has none.
[[nodiscard]] QString cleanBrowserFolderBase();

/// Remove from @p base the folders of servers that are gone, returning how many
/// were. A server holds a lock beside each of its folders for as long as it
/// runs; one that is held is left alone, whichever version its server is.
int sweepCleanBrowserFolders(const QString &base);

/// A browser process with its debugging pipe. The operating system's half of
/// CleanBrowser; knows nothing of what is said over the pipe.
class BrowserProcess {
public:
  struct Start {
    QString program;
    QStringList arguments;
    QStringList environment; ///< `NAME=value`, the whole of it.
    QString log_path;        ///< Where its error output goes.
  };

  /// Start it, with everything it starts ending with it. Null with @p error
  /// set when it cannot be.
  [[nodiscard]] static std::unique_ptr<BrowserProcess> start(const Start &what,
                                                             QString *error);

  /// Ends the browser if it is still running.
  ~BrowserProcess();
  BrowserProcess(const BrowserProcess &) = delete;
  BrowserProcess &operator=(const BrowserProcess &) = delete;
  BrowserProcess(BrowserProcess &&) = delete;
  BrowserProcess &operator=(BrowserProcess &&) = delete;

  [[nodiscard]] quint64 pid() const { return pid_; }
  [[nodiscard]] bool running();
  /// Whether it has ended within @p timeout.
  [[nodiscard]] bool waitForExit(std::chrono::milliseconds timeout);
  /// End it and what it started, at once.
  void end();

  /// Write @p bytes to the debugging pipe.
  [[nodiscard]] bool write(const QByteArray &bytes);
  /// Append to @p into what the browser has written, waiting up to @p timeout
  /// for the first of it. False once the pipe is closed.
  [[nodiscard]] bool read(QByteArray *into, std::chrono::milliseconds timeout);

private:
  BrowserProcess() = default;

  quint64 pid_{0};
#ifdef Q_OS_WIN
  void *process_{nullptr};
  void *job_{nullptr};
  void *to_browser_{nullptr};
  void *from_browser_{nullptr};
#else
  bool ended_{false};
  int to_browser_{-1};
  int from_browser_{-1};
#endif
};

/// One separate browser, from its folder to its end.
class CleanBrowser {
public:
  struct Plan {
    QString name;          ///< "clean" or "clean:<name>".
    QString program;       ///< cleanBrowserProgram().
    QStringList arguments; ///< CleanBrowserSettings::arguments.
    bool headless{false};
    QString extension_path;  ///< The unpacked extension to load.
    QString extension_id;    ///< The id Chrome must give it.
    QString host_executable; ///< What its native-messaging host is to be.
    QString folder_base;     ///< cleanBrowserFolderBase().
    /// savedBrowserFolder(), where its profile is kept. Empty for one whose
    /// profile is deleted with it.
    QString saved_in;
    std::chrono::milliseconds start_timeout{30'000};
    /// How often to look whether it has a tab left. Twice without one in a row
    /// is the end of it.
    std::chrono::milliseconds look_every{2'000};
  };
  using Cancelled = std::function<bool()>;

  explicit CleanBrowser(Plan plan);
  /// close(), if that has not been done.
  ~CleanBrowser();
  CleanBrowser(const CleanBrowser &) = delete;
  CleanBrowser &operator=(const CleanBrowser &) = delete;
  CleanBrowser(CleanBrowser &&) = delete;
  CleanBrowser &operator=(CleanBrowser &&) = delete;

  /// Make its folder: the empty profile, the directory its relay looks for a
  /// server in, and (off Windows) the native-messaging registration.
  [[nodiscard]] bool prepare(QString *error);
  /// The directory to publish this server's rendezvous record in, once
  /// prepared.
  [[nodiscard]] QString runtimeDirectory() const;
  /// Start the browser and wait until it answers.
  [[nodiscard]] bool launch(const Cancelled &cancelled, QString *error);
  /// Load the extension, which then connects by itself.
  [[nodiscard]] bool loadExtension(const Cancelled &cancelled, QString *error);

  /// From now on, close it once its last tab is gone. Until hadTab() it gets
  /// half a minute to have one.
  void watch();
  /// A tab was opened in it.
  void hadTab() { had_tab_ = true; }

  [[nodiscard]] const QString &name() const { return plan_.name; }
  /// Whether nothing was ever kept of it: an empty profile, saved or not.
  [[nodiscard]] bool isNew() const { return new_; }
  [[nodiscard]] quint64 pid() const { return pid_; }
  /// Whether it is there to be used. One being closed is not.
  [[nodiscard]] bool running();
  /// Whether it says that it has no tab open. With @p one_closed, a tab was
  /// closed just now, which it can go on counting for a moment.
  [[nodiscard]] bool isEmpty(bool one_closed);
  /// Write what the tab that Chrome calls @p target_id keeps in memory to
  /// @p into, as DevTools reads it. An extension is not given that, only
  /// whoever holds the browser's debugging pipe. The page stands still for it.
  [[nodiscard]] bool saveHeapSnapshot(const QString &target_id, QFile *into,
                                      const Cancelled &cancelled,
                                      QString *error);
  /// What the browser itself said about not working, for an error message.
  [[nodiscard]] QString lastWords() const;

  /// Close the browser and delete its folder.
  void close();

  /// The browser's command line, without the program. Pure.
  [[nodiscard]] static QStringList commandLine(const Plan &plan,
                                               const QString &profile);

private:
  [[nodiscard]] QString profileDirectory() const;
  // Make the empty profile.
  [[nodiscard]] bool makeProfile(QString *error) const;
  // Take the profile that is kept for this server, making it the first time.
  [[nodiscard]] bool takeSaved(QString *error);

  // What is said beside the answer to a call: { method, params }. False ends
  // the call.
  using Heard = std::function<bool(const QJsonObject &)>;

  // These are called with mutex_ held. A call goes to the browser, or to what
  // session_ is attached to.
  [[nodiscard]] bool call(const QString &method, const QJsonObject &params,
                          std::chrono::milliseconds timeout,
                          const Cancelled &cancelled, QJsonObject *result,
                          QString *error, const Heard &heard = {});
  [[nodiscard]] std::optional<int> countTabs();
  void end();

  // The watching thread: looks every Plan::look_every until told to stop.
  void lookAfter();
  // Whether it was told to stop, waiting up to @p time to be.
  [[nodiscard]] bool toldToStop(std::chrono::milliseconds time);

  const Plan plan_;
  QString folder_;
  // These say to other servers that it is in use, and the profile kept.
  std::unique_ptr<QLockFile> lock_;
  std::unique_ptr<QLockFile> saved_lock_;
  bool new_{true};
  quint64 pid_{0};
  // Held for whatever is done with the process or said over its pipe, which
  // the calling thread and the watching one both do.
  std::mutex mutex_;
  std::unique_ptr<BrowserProcess> process_;
  std::atomic<bool> ending_{false};
  std::atomic<bool> had_tab_{false};
  QByteArray unread_;
  int last_call_{0};
  QString session_;

  std::mutex stop_mutex_;
  std::condition_variable stop_told_;
  bool stop_{false};
  std::thread watcher_;
};

} // namespace chrome_control_mcp
