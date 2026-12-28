// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#pragma once

#include <QByteArray>
#include <QJsonObject>
#include <QString>
#include <QStringList>
#include <QtGlobal>

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>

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
/// The browser ends with the server however the server ends: Chrome quits when
/// its debugging pipe closes. A folder a killed server left is removed by the
/// next one (sweepCleanBrowserFolders).
namespace chrome_control_mcp {

/// How many separate browsers one server runs at a time. Each is a whole
/// browser, and each takes one of the server's kMaxBridgeConnections places.
inline constexpr int kMaxCleanBrowsers = 4;

/// What a call's `profile` says about separate browsers.
struct CleanProfile {
  bool asked{false}; ///< It names one ("clean", or anything after "clean:").
  QString name;      ///< Its name as agents see it, lowercase: "clean:shop".
  QString error;     ///< Why the name cannot be used, when it cannot.
};

/// Read @p profile. Anything but "clean" and "clean:..." names a profile of the
/// user's and is left alone (asked == false). Pure.
[[nodiscard]] CleanProfile cleanProfileFrom(const QString &profile);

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

/// The browser to start: the one @p settings names, else the one the user is
/// running now (@p user_browser_pid, 0 for none), else the first installed one.
/// Empty with @p error set when there is none.
[[nodiscard]] QString cleanBrowserProgram(const CleanBrowserSettings &settings,
                                          quint64 user_browser_pid,
                                          QString *error);

/// Where the folders of separate browsers are kept: in
/// CHROME_CONTROL_MCP_DATA_DIR when that is set, else in the user's cache
/// directory. Empty when the user has none.
[[nodiscard]] QString cleanBrowserFolderBase();

/// Remove from @p base the folders of servers that are gone, returning how many
/// were. A folder is named for the process that made it; one whose process is
/// still running this program is left alone.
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
  [[nodiscard]] static std::unique_ptr<BrowserProcess> start(const Start &start,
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
    std::chrono::milliseconds start_timeout{30'000};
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

  [[nodiscard]] const QString &name() const { return plan_.name; }
  [[nodiscard]] quint64 pid() const;
  [[nodiscard]] bool running();
  /// What the browser itself said about not working, for an error message.
  [[nodiscard]] QString lastWords() const;

  /// Close the browser and delete its folder.
  void close();

  /// The browser's command line, without the program. Pure.
  [[nodiscard]] static QStringList commandLine(const Plan &plan,
                                               const QString &folder);

private:
  [[nodiscard]] bool call(const QString &method, const QJsonObject &params,
                          std::chrono::milliseconds timeout,
                          const Cancelled &cancelled, QJsonObject *result,
                          QString *error);

  Plan plan_;
  QString folder_;
  std::unique_ptr<BrowserProcess> process_;
  QByteArray unread_;
  int last_call_{0};
};

} // namespace chrome_control_mcp
