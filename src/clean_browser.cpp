// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// What a separate browser is on every platform: which browser, its folder, its
// command line, and the two things said over its debugging pipe. Starting and
// ending the process is in clean_browser_posix.cpp and clean_browser_win.cpp.

#include "chrome_control_mcp/clean_browser.h"

#include "chrome_control_mcp/browser_bridge_security.h"
#include "chrome_control_mcp/browser_extension_installer.h"
#include "chrome_control_mcp/error_out.h"

#ifdef Q_OS_WIN
#include "chrome_control_mcp/windows_process_identity.h"
#else
#include "chrome_control_mcp/posix_process_identity.h"
#endif

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QLatin1StringView>
#include <QLockFile>
#include <QProcessEnvironment>
#include <QRandomGenerator>
#include <QRegularExpression>
#include <QSet>
#include <QStandardPaths>

#include <algorithm>
#include <limits>
#include <thread>
#include <utility>

namespace chrome_control_mcp {
namespace {

using Clock = std::chrono::steady_clock;
using std::chrono::milliseconds;

constexpr QLatin1StringView kClean{"clean"};
constexpr QLatin1StringView kSavedPrefix{"saved:"};
constexpr QLatin1StringView kFolderPrefix{"clean-"};
constexpr QLatin1StringView kSavedFolderPrefix{"saved-"};
constexpr QLatin1StringView kLockSuffix{".lock"};

// How long the browser gets to close by itself before it is ended.
constexpr milliseconds kCloseGrace{3'000};
// The same for one whose profile is kept, which it writes the last of then.
constexpr milliseconds kSavedCloseGrace{10'000};
// How often one is started on a profile that another browser may only just be
// done with, and how long after each other.
constexpr int kSavedStarts = 4;
constexpr milliseconds kSavedStartPause{1'000};
// How long a server that was killed may still count as running.
constexpr milliseconds kSavedLockWait{3'000};
// How long the last of its processes may go on writing to the profile.
constexpr milliseconds kRemoveGrace{3'000};
constexpr milliseconds kRemovePoll{100};
// How often a wait on the pipe looks at whether the call was canceled.
constexpr milliseconds kReadSlice{100};
// How long it gets to say how many tabs it has, and how often a closed one that
// is still counted is asked after.
constexpr milliseconds kCountTimeout{2'000};
constexpr milliseconds kCountPoll{20};
constexpr int kCountTries = 5;
// How many looks in a row without a tab are the end of it, and how many before
// it has had one.
constexpr int kLooksWithoutATab = 2;
constexpr int kLooksBeforeTheFirstTab = 15;
// How much of the browser's error output an error message quotes.
constexpr qint64 kLastWordsBytes = 4'096;
constexpr qsizetype kLastWordsChars = 300;
// One answer over the pipe is a few hundred bytes. Far above that, it is not
// an answer.
constexpr qsizetype kMaxAnswerBytes = qsizetype{4} * 1024 * 1024;
// Chrome takes some ten seconds over the memory of a page that has a million
// objects, and writes about a hundred bytes for each.
constexpr milliseconds kSnapshotTimeout{120'000};
constexpr qint64 kMaxSnapshotBytes = qint64{2} * 1024 * 1024 * 1024;

QString imageOf(quint64 pid) {
#ifdef Q_OS_WIN
  return pid <= std::numeric_limits<quint32>::max()
             ? processImage(static_cast<quint32>(pid))
             : QString();
#else
  return pid <= static_cast<quint64>(std::numeric_limits<pid_t>::max())
             ? processImage(static_cast<pid_t>(pid))
             : QString();
#endif
}

// Where browsers are installed, the likeliest first. On Linux these are the
// programs themselves: the commands on the path are scripts that start them.
QStringList installedBrowsers() {
#ifdef Q_OS_WIN
  const QStringList inside{
      QStringLiteral("Google/Chrome/Application/chrome.exe"),
      QStringLiteral("Microsoft/Edge/Application/msedge.exe"),
      QStringLiteral("BraveSoftware/Brave-Browser/Application/brave.exe"),
      QStringLiteral("Chromium/Application/chrome.exe")};
  const QStringList roots{qEnvironmentVariable("ProgramFiles"),
                          qEnvironmentVariable("ProgramFiles(x86)"),
                          qEnvironmentVariable("LOCALAPPDATA")};
#elif defined(Q_OS_MACOS)
  const QStringList inside{
      QStringLiteral("Google Chrome.app/Contents/MacOS/Google Chrome"),
      QStringLiteral("Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
      QStringLiteral("Brave Browser.app/Contents/MacOS/Brave Browser"),
      QStringLiteral("Chromium.app/Contents/MacOS/Chromium")};
  const QStringList roots{
      QStringLiteral("/Applications"),
      QDir(QDir::homePath()).filePath(QStringLiteral("Applications"))};
#else
  const QStringList inside{QStringLiteral("opt/google/chrome/chrome"),
                           QStringLiteral("opt/microsoft/msedge/msedge"),
                           QStringLiteral("opt/brave.com/brave/brave"),
                           QStringLiteral("usr/lib/chromium/chromium"),
                           QStringLiteral("usr/lib64/chromium/chromium")};
  const QStringList roots{QStringLiteral("/")};
#endif
  QStringList all;
  for (const QString &program : inside) {
    for (const QString &root : roots) {
      if (!root.isEmpty()) {
        all.append(QDir(root).filePath(program));
      }
    }
  }
  return all;
}

bool isProgram(const QString &path) {
  const QFileInfo info(path);
  return info.isFile() && info.isExecutable();
}

// The browser's first settings: what would otherwise put a question in front
// of a page an agent is working on, and developer mode, without which Chrome
// keeps an unpacked extension switched off.
QByteArray firstPreferences() {
  const QJsonObject preferences{
      {QStringLiteral("credentials_enable_service"), false},
      {QStringLiteral("profile"),
       QJsonObject{{QStringLiteral("password_manager_enabled"), false}}},
      {QStringLiteral("autofill"),
       QJsonObject{{QStringLiteral("credit_card_enabled"), false},
                   {QStringLiteral("profile_enabled"), false}}},
      {QStringLiteral("extensions"),
       QJsonObject{{QStringLiteral("ui"),
                    QJsonObject{{QStringLiteral("developer_mode"), true}}}}}};
  return QJsonDocument(preferences).toJson(QJsonDocument::Compact);
}

bool writeNewFile(const QString &path, const QByteArray &bytes,
                  QString *error) {
  QFile file(path);
  if (!file.open(QIODevice::WriteOnly | QIODevice::NewOnly) ||
      file.write(bytes) != bytes.size() || !file.flush()) {
    setError(
        error,
        QStringLiteral("Cannot write %1: %2").arg(path, file.errorString()));
    return false;
  }
  return true;
}

bool makePrivateFolder(const QString &path, QString *error) {
  // QDir::mkdir's permissions apply on every platform but Windows, where the
  // user's cache directory already admits only the user.
  if (QDir().mkdir(path, QFileDevice::ReadOwner | QFileDevice::WriteOwner |
                             QFileDevice::ExeOwner)) {
    return true;
  }
  setError(error, QStringLiteral("Cannot create the folder %1").arg(path));
  return false;
}

bool removeFolder(const QString &path) {
  const auto deadline = Clock::now() + kRemoveGrace;
  for (;;) {
    QDir folder(path);
    if (!folder.exists() || folder.removeRecursively()) {
      return true;
    }
    if (Clock::now() >= deadline) {
      return false;
    }
    std::this_thread::sleep_for(kRemovePoll);
  }
}

// The note, beside a kept profile, of the program it is of.
QString programNote(const QString &saved_in) {
  return QDir(saved_in).filePath(QStringLiteral("browser.txt"));
}

QString savedFolderBase() {
  const QString data = BrowserExtensionInstaller().config().data_dir;
  return data.isEmpty() ? QString()
                        : QDir(data).filePath(QStringLiteral("saved-browsers"));
}

bool isFolderName(const QString &name) {
  static const QRegularExpression kName(QRegularExpression::anchoredPattern(
      QStringLiteral("clean-[0-9]{1,10}-[0-9a-f]{16}")));
  return kName.match(name).hasMatch();
}

// Lock the file beside @p folder that its server holds for as long as it runs,
// or null while another does, and goes on to for @p wait. Whichever version of
// this program that server is makes no difference, nor does what else got its
// process number since.
std::unique_ptr<QLockFile>
lockFolder(const QString &folder, milliseconds wait = milliseconds::zero()) {
  auto lock = std::make_unique<QLockFile>(folder + kLockSuffix);
  lock->setStaleLockTime(milliseconds::zero()); // however old it is
  return lock->tryLock(wait) ? std::move(lock) : nullptr;
}

#ifdef Q_OS_WIN
// Windows keeps one native-messaging registration for the user, which the
// separate browser reads like any other, so the relay it starts is whatever
// that names. Empty when that is this program.
QString windowsRegistrationProblem(const QString &program,
                                   const QString &host_executable) {
  const QString image = QFileInfo(program).fileName().toLower();
  QString registered;
  // Edge and Brave look in a place of their own first, and then in Chrome's.
  if (image == QLatin1String("msedge.exe") ||
      image == QLatin1String("brave.exe")) {
    registered = BrowserExtensionInstaller(
                     configForBrowserChannel(image == QLatin1String("brave.exe")
                                                 ? BrowserChannel::Brave
                                                 : BrowserChannel::Edge,
                                             false, host_executable))
                     .registeredHostExecutable();
  }
  if (registered.isEmpty()) {
    registered = BrowserExtensionInstaller().registeredHostExecutable();
  }
  if (registered.isEmpty()) {
    return QStringLiteral("This server is not registered with the browser yet: "
                          "call browser_extension_install first.");
  }
  return nativeHostRegistrationNote(registered, host_executable);
}
#endif

} // namespace

CleanProfile cleanProfileFrom(const QString &profile) {
  const QString wanted = profile.trimmed().toLower();
  if (wanted == kClean) {
    return {.asked = true, .name = wanted, .error = {}};
  }
  if (!wanted.startsWith(QStringLiteral("clean:")) && !isSavedBrowser(wanted)) {
    return {};
  }
  static const QRegularExpression kName(QRegularExpression::anchoredPattern(
      QStringLiteral("(clean|saved):[a-z0-9_-]{1,20}")));
  if (!kName.match(wanted).hasMatch()) {
    return {.asked = true,
            .name = {},
            .error = QStringLiteral(
                "A separate browser is named \"clean\", \"clean:<name>\" or "
                "\"saved:<name>\", with 1 to 20 letters, digits, \"-\" or "
                "\"_\" as its name.")};
  }
  return {.asked = true, .name = wanted, .error = {}};
}

bool isSavedBrowser(const QString &name) {
  return name.startsWith(kSavedPrefix);
}

QString savedBrowserFolder(const QString &name) {
  const QString base = isSavedBrowser(name) ? savedFolderBase() : QString();
  // With a prefix, since "con" and "aux" are no names for a folder on Windows.
  return base.isEmpty() ? QString()
                        : QDir(base).filePath(kSavedFolderPrefix +
                                              name.sliced(kSavedPrefix.size()));
}

QStringList savedBrowserNames() {
  const QString base = savedFolderBase();
  QStringList names;
  if (!base.isEmpty()) {
    for (const QString &folder :
         QDir(base).entryList({kSavedFolderPrefix + QStringLiteral("*")},
                              QDir::Dirs | QDir::NoDotAndDotDot |
                                  QDir::NoSymLinks | QDir::Hidden,
                              QDir::Name)) {
      const CleanProfile saved = cleanProfileFrom(
          kSavedPrefix + folder.sliced(kSavedFolderPrefix.size()));
      if (saved.error.isEmpty()) {
        names.append(saved.name);
      }
    }
  }
  return names;
}

bool deleteSavedBrowser(const QString &name, QString *error) {
  if (!savedBrowserNames().contains(name)) {
    setError(error,
             QStringLiteral("There is no saved browser \"%1\".").arg(name));
    return false;
  }
  const QString folder = savedBrowserFolder(name);
  const std::unique_ptr<QLockFile> lock = lockFolder(folder);
  if (!lock) {
    setError(error, QStringLiteral("The saved browser \"%1\" is open. Release "
                                   "its tabs first.")
                        .arg(name));
    return false;
  }
  if (!removeFolder(folder)) {
    setError(error, QStringLiteral("Not all of %1 could be deleted.")
                        .arg(QDir::toNativeSeparators(folder)));
    return false;
  }
  return true;
}

CleanBrowserSettings CleanBrowserSettings::parse(const QString &mode,
                                                 const QString &program,
                                                 const QString &arguments,
                                                 bool has_display) {
  CleanBrowserSettings settings;
  const QString asked = mode.trimmed().toLower();
  if (asked.isEmpty()) {
    settings.window = has_display ? Window::Visible : Window::Headless;
  } else if (asked == QLatin1String("visible")) {
    settings.window = Window::Visible;
  } else if (asked == QLatin1String("headless")) {
    settings.window = Window::Headless;
  } else if (asked == QLatin1String("off")) {
    settings.why_off =
        QStringLiteral("Separate browsers are turned off on this server "
                       "(CHROME_CONTROL_MCP_CLEAN_BROWSER=off).");
  } else {
    settings.why_off = QStringLiteral(
        "Separate browsers are off: CHROME_CONTROL_MCP_CLEAN_BROWSER must be "
        "visible, headless or off.");
  }
  settings.program = program.trimmed();
  settings.arguments =
      arguments.simplified().split(QLatin1Char(' '), Qt::SkipEmptyParts);
  return settings;
}

CleanBrowserSettings CleanBrowserSettings::fromEnvironment() {
#ifdef Q_OS_LINUX
  const bool has_display = !qEnvironmentVariableIsEmpty("DISPLAY") ||
                           !qEnvironmentVariableIsEmpty("WAYLAND_DISPLAY");
#else
  const bool has_display = true;
#endif
  return parse(qEnvironmentVariable("CHROME_CONTROL_MCP_CLEAN_BROWSER"),
               qEnvironmentVariable("CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH"),
               qEnvironmentVariable("CHROME_CONTROL_MCP_CLEAN_BROWSER_ARGS"),
               has_display);
}

QString cleanBrowserProgram(const CleanBrowserSettings &settings,
                            const QString &name, quint64 user_browser_pid,
                            QString *error) {
  if (!settings.program.isEmpty()) {
    if (QDir::isAbsolutePath(settings.program) && isProgram(settings.program)) {
      return QDir::cleanPath(settings.program);
    }
    setError(error,
             QStringLiteral("CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH does not "
                            "name a program by its full path: %1")
                 .arg(settings.program));
    return {};
  }
  // Another browser could not read the cookies of a profile, or would spoil it.
  const QString kept_in = savedBrowserFolder(name);
  if (QFile note(programNote(kept_in));
      !kept_in.isEmpty() && note.open(QIODevice::ReadOnly)) {
    QString program = QString::fromUtf8(note.readAll()).trimmed();
    if (isProgram(program)) {
      return program;
    }
    setError(
        error,
        QStringLiteral(
            "The saved browser \"%1\" was made in %2, which is no longer "
            "there, and another browser could not use what is kept in it. "
            "Put that back, or name a browser in "
            "CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH, or delete what is kept "
            "with browser_release and delete_saved \"%1\".")
            .arg(name, QDir::toNativeSeparators(program)));
    return {};
  }
  QString running =
      user_browser_pid != 0 ? imageOf(user_browser_pid) : QString();
  if (!running.isEmpty() && isProgram(running)) {
    return running;
  }
  const QStringList installed = installedBrowsers();
  const auto found =
      std::find_if(installed.cbegin(), installed.cend(), &isProgram);
  if (found != installed.cend()) {
    return QDir::cleanPath(*found);
  }
  setError(error, QStringLiteral(
                      "No Chrome, Edge, Brave or Chromium was found on "
                      "this computer. CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH "
                      "can name one."));
  return {};
}

QString cleanBrowserFolderBase() {
  // Where a server is told to keep its files, its browsers' are kept too.
  const QString configured =
      qEnvironmentVariable("CHROME_CONTROL_MCP_DATA_DIR");
  if (!configured.isEmpty()) {
    return QDir::cleanPath(QFileInfo(configured).absoluteFilePath());
  }
  const QString cache =
      QStandardPaths::writableLocation(QStandardPaths::GenericCacheLocation);
  return cache.isEmpty() ? QString()
                         : QDir::cleanPath(QDir(cache).filePath(
                               QStringLiteral("ChromeControlMCP")));
}

int sweepCleanBrowserFolders(const QString &base) {
  if (base.isEmpty()) {
    return 0;
  }
  const QDir folder(base);
  int removed = 0;
  // Links are left out: a folder of ours is never one, and removing what a
  // link points at would reach outside this directory.
  const QStringList folders = folder.entryList(
      {kFolderPrefix + QStringLiteral("*")},
      QDir::Dirs | QDir::NoDotAndDotDot | QDir::NoSymLinks | QDir::Hidden);
  QSet<QString> names(folders.cbegin(), folders.cend());
  // A server can also have ended when there was a lock and no folder.
  for (const QString &lock :
       folder.entryList({kFolderPrefix + QStringLiteral("*") + kLockSuffix},
                        QDir::Files | QDir::NoSymLinks | QDir::Hidden)) {
    names.insert(lock.chopped(kLockSuffix.size()));
  }
  for (const QString &name : std::as_const(names)) {
    if (!isFolderName(name)) {
      continue;
    }
    const std::unique_ptr<QLockFile> lock = lockFolder(folder.filePath(name));
    if (lock && folders.contains(name) &&
        QDir(folder.filePath(name)).removeRecursively()) {
      ++removed;
    }
  }
  return removed;
}

CleanBrowser::CleanBrowser(Plan plan) : plan_(std::move(plan)) {}

CleanBrowser::~CleanBrowser() { close(); }

bool CleanBrowser::prepare(QString *error) {
  if (plan_.folder_base.isEmpty() || !QDir().mkpath(plan_.folder_base)) {
    setError(error, QStringLiteral("There is no folder to keep a separate "
                                   "browser's profile in."));
    return false;
  }
  if (!QFileInfo(
           QDir(plan_.extension_path).filePath(QStringLiteral("manifest.json")))
           .isFile()) {
    setError(error, QStringLiteral("The extension is not beside this server: "
                                   "%1 has no manifest.json.")
                        .arg(plan_.extension_path));
    return false;
  }
#ifdef Q_OS_WIN
  const QString problem =
      windowsRegistrationProblem(plan_.program, plan_.host_executable);
  if (!problem.isEmpty()) {
    setError(error, problem);
    return false;
  }
#endif
  const QString folder =
      QDir(plan_.folder_base)
          .filePath(QStringLiteral("%1%2-%3")
                        .arg(kFolderPrefix)
                        .arg(QCoreApplication::applicationPid())
                        .arg(QRandomGenerator::system()->generate64(), 16, 16,
                             QLatin1Char('0')));
  lock_ = lockFolder(folder);
  if (!lock_) {
    setError(error, QStringLiteral("Cannot create the file %1").arg(folder) +
                        kLockSuffix);
    return false;
  }
  if (!makePrivateFolder(folder, error)) {
    return false;
  }
  folder_ = folder;
  if (!makePrivateFolder(runtimeDirectory(), error) ||
      !(plan_.saved_in.isEmpty() ? makeProfile(error) : takeSaved(error))) {
    return false;
  }
#ifndef Q_OS_WIN
  // Chrome reads the registration of a user data directory of its own from
  // inside it, so this browser's names this server and the user's is untouched.
  BrowserExtensionInstaller installer(ExtensionInstallConfig{
      .extension_path = plan_.extension_path,
      .data_dir = folder_,
      .host_exe_path = plan_.host_executable,
      .native_host_key_path = {},
      .native_host_manifest_dir =
          QDir(profileDirectory())
              .filePath(QStringLiteral("NativeMessagingHosts")),
      .system_wide = false});
  const ExtensionInstallResult registered = installer.install();
  if (!registered.ok) {
    setError(error, registered.detail);
    return false;
  }
#endif
  return true;
}

bool CleanBrowser::makeProfile(QString *error) const {
  const QDir profile(profileDirectory());
  return makePrivateFolder(profile.path(), error) &&
         makePrivateFolder(profile.filePath(QStringLiteral("Default")),
                           error) &&
         writeNewFile(profile.filePath(QStringLiteral("Default/Preferences")),
                      firstPreferences(), error);
}

bool CleanBrowser::takeSaved(QString *error) {
  const QString &saved = plan_.saved_in;
  if (!QDir().mkpath(QFileInfo(saved).absolutePath())) {
    setError(error, QStringLiteral("Cannot create the folder %1")
                        .arg(QDir::toNativeSeparators(
                            QFileInfo(saved).absolutePath())));
    return false;
  }
  saved_lock_ = lockFolder(saved, kSavedLockWait);
  if (!saved_lock_) {
    setError(error, QStringLiteral("The saved browser \"%1\" is open in "
                                   "another server, and one has it at a time.")
                        .arg(plan_.name));
    return false;
  }
  // The note is written last: without it, what is there was never finished.
  if (QFileInfo::exists(programNote(saved))) {
    new_ = false;
    return true;
  }
  return removeFolder(saved) && makePrivateFolder(saved, error) &&
         makeProfile(error) &&
         writeNewFile(programNote(saved), plan_.program.toUtf8(), error);
}

QString CleanBrowser::profileDirectory() const {
  return QDir(plan_.saved_in.isEmpty() ? folder_ : plan_.saved_in)
      .filePath(QStringLiteral("profile"));
}

QString CleanBrowser::runtimeDirectory() const {
  return folder_.isEmpty() ? QString()
                           : QDir(folder_).filePath(QStringLiteral("run"));
}

QStringList CleanBrowser::commandLine(const Plan &plan,
                                      const QString &profile) {
  QStringList arguments{
      QStringLiteral("--user-data-dir=%1")
          .arg(QDir::toNativeSeparators(profile)),
      // A pair of pipes handed to the browser, and no port anyone could
      // connect to. Older versions want the second switch before they load an
      // extension over it.
      QStringLiteral("--remote-debugging-pipe"),
      QStringLiteral("--enable-unsafe-extension-debugging"),
      QStringLiteral("--no-first-run"),
      QStringLiteral("--no-default-browser-check"),
      QStringLiteral("--disable-search-engine-choice-screen"),
      // The first tab opened brings the window it is in. A window from the
      // start would show an empty tab in front of it, and take the user's
      // focus.
      QStringLiteral("--no-startup-window"),
      // Each new profile would fetch its own copy of every component.
      QStringLiteral("--disable-component-update"),
#ifdef Q_OS_WIN
      // Chrome started by an elevated server otherwise starts itself again
      // without the pipe.
      QStringLiteral("--do-not-de-elevate"),
#elif defined(Q_OS_MACOS)
      // No question about the user's keychain: there is nothing to keep.
      QStringLiteral("--use-mock-keychain"),
#else
      QStringLiteral("--password-store=basic"),
#endif
  };
  if (!plan.saved_in.isEmpty()) {
    // Cookies without a date, which many sign-ins are, last until the browser
    // closes, unless it is to go on where it left off. Without a window at the
    // start that brings back no tab.
    arguments << QStringLiteral("--restore-last-session")
              << QStringLiteral("--hide-crash-restore-bubble");
  }
  if (plan.headless) {
    arguments << QStringLiteral("--headless=new")
              << QStringLiteral("--window-size=1280,800");
  }
  return arguments << plan.arguments;
}

bool CleanBrowser::launch(const Cancelled &cancelled, QString *error) {
  const std::lock_guard<std::mutex> lock(mutex_);
  QProcessEnvironment environment = QProcessEnvironment::systemEnvironment();
  environment.insert(QString::fromLatin1(kBrowserBridgeRuntimeDirVariable),
                     QDir::toNativeSeparators(runtimeDirectory()));
  const BrowserProcess::Start what{
      .program = plan_.program,
      .arguments = commandLine(plan_, profileDirectory()),
      .environment = environment.toStringList(),
      .log_path = QDir(folder_).filePath(QStringLiteral("browser.log"))};
  for (int starts = 1;; ++starts) {
    process_ = BrowserProcess::start(what, error);
    if (!process_) {
      return false;
    }
    pid_ = process_->pid();
    QString why;
    if (call(QStringLiteral("Browser.getVersion"), {}, plan_.start_timeout,
             cancelled, nullptr, &why)) {
      return true;
    }
    // One whose server was killed goes on for a moment, writing its profile.
    // Another that is started on that ends at once.
    if (saved_lock_ && starts < kSavedStarts && !(cancelled && cancelled()) &&
        process_->waitForExit(kReadSlice)) {
      unread_.clear();
      (void)QFile::remove(what.log_path); // each writes one of its own
      std::this_thread::sleep_for(kSavedStartPause);
      continue;
    }
    const QString words = lastWords();
    setError(error,
             QStringLiteral("The browser %1 did not start: %2%3")
                 .arg(QDir::toNativeSeparators(plan_.program), why,
                      words.isEmpty() ? QString()
                                      : QStringLiteral(" It said: ") + words));
    return false;
  }
}

bool CleanBrowser::loadExtension(const Cancelled &cancelled, QString *error) {
  const std::lock_guard<std::mutex> lock(mutex_);
  QJsonObject result;
  QString why;
  if (!call(QStringLiteral("Extensions.loadUnpacked"),
            {{QStringLiteral("path"),
              QDir::toNativeSeparators(plan_.extension_path)}},
            plan_.start_timeout, cancelled, &result, &why)) {
    setError(error,
             QStringLiteral("The separate browser did not load the extension: "
                            "%1. An administrator's policy can forbid it, and "
                            "Chrome before 137 cannot do it.")
                 .arg(why));
    return false;
  }
  const QString id = result.value(QStringLiteral("id")).toString();
  if (id != plan_.extension_id) {
    setError(error, QStringLiteral("The separate browser loaded the extension "
                                   "as %1, which is not this server's.")
                        .arg(id.isEmpty() ? QStringLiteral("nothing") : id));
    return false;
  }
  return true;
}

bool CleanBrowser::running() {
  const std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
  // When the watching thread has it, it is asking a running browser something.
  return !ending_ && (!lock.owns_lock() || (process_ && process_->running()));
}

void CleanBrowser::watch() {
  if (!watcher_.joinable()) {
    watcher_ = std::thread([this] { lookAfter(); });
  }
}

void CleanBrowser::lookAfter() {
  int without = 0;
  while (!toldToStop(plan_.look_every)) {
    const std::lock_guard<std::mutex> lock(mutex_);
    if (!process_ || !process_->running()) {
      end(); // it is gone, and its folder has no more use
      return;
    }
    const std::optional<int> tabs = countTabs();
    if (!tabs) {
      continue; // too busy to say, or being told to stop
    }
    without = *tabs > 0 ? 0 : without + 1;
    if (without >= (had_tab_ ? kLooksWithoutATab : kLooksBeforeTheFirstTab)) {
      end();
      return;
    }
  }
}

bool CleanBrowser::toldToStop(milliseconds time) {
  std::unique_lock<std::mutex> lock(stop_mutex_);
  return stop_told_.wait_for(lock, time, [this] { return stop_; });
}

bool CleanBrowser::isEmpty(bool one_closed) {
  const std::lock_guard<std::mutex> lock(mutex_);
  std::optional<int> tabs = countTabs();
  for (int tries = 1; one_closed && tabs == 1 && tries < kCountTries; ++tries) {
    std::this_thread::sleep_for(kCountPoll);
    tabs = countTabs();
  }
  return tabs == 0;
}

std::optional<int> CleanBrowser::countTabs() {
  QJsonObject result;
  if (!call(
          QStringLiteral("Target.getTargets"), {}, kCountTimeout,
          [this] { return toldToStop(milliseconds::zero()); }, &result,
          nullptr)) {
    return std::nullopt;
  }
  const QJsonArray targets =
      result.value(QStringLiteral("targetInfos")).toArray();
  return static_cast<int>(
      std::count_if(targets.cbegin(), targets.cend(), [](const auto &target) {
        return target.toObject().value(QStringLiteral("type")).toString() ==
               QLatin1String("page");
      }));
}

bool CleanBrowser::saveHeapSnapshot(const QString &target_id, QFile *into,
                                    const Cancelled &cancelled,
                                    QString *error) {
  const std::lock_guard<std::mutex> lock(mutex_);
  QJsonObject attached;
  if (!call(QStringLiteral("Target.attachToTarget"),
            {{QStringLiteral("targetId"), target_id},
             {QStringLiteral("flatten"), true}},
            kCountTimeout, cancelled, &attached, error)) {
    return false;
  }
  const QString session =
      attached.value(QStringLiteral("sessionId")).toString();
  QString problem;
  const Heard write = [&](const QJsonObject &event) {
    if (event.value(QStringLiteral("method")).toString() !=
            QLatin1String("HeapProfiler.addHeapSnapshotChunk") ||
        event.value(QStringLiteral("sessionId")).toString() != session) {
      return true;
    }
    const QByteArray piece = event.value(QStringLiteral("params"))
                                 .toObject()
                                 .value(QStringLiteral("chunk"))
                                 .toString()
                                 .toUtf8();
    if (into->size() + piece.size() > kMaxSnapshotBytes) {
      problem = QStringLiteral("it is larger than 2 GB.");
    } else if (into->write(piece) != piece.size()) {
      problem = into->errorString();
    }
    return problem.isEmpty();
  };
  session_ = session;
  bool saved = call(QStringLiteral("HeapProfiler.takeHeapSnapshot"),
                    {{QStringLiteral("reportProgress"), false}},
                    kSnapshotTimeout, cancelled, nullptr, error, write);
  session_.clear();
  if (saved && !into->flush()) {
    saved = false;
    problem = into->errorString();
  }
  if (!problem.isEmpty()) {
    setError(error, problem);
  }
  (void)call(QStringLiteral("Target.detachFromTarget"),
             {{QStringLiteral("sessionId"), session}}, kCountTimeout, cancelled,
             nullptr, nullptr);
  return saved;
}

QString CleanBrowser::lastWords() const {
  QFile log(QDir(folder_).filePath(QStringLiteral("browser.log")));
  if (folder_.isEmpty() || !log.open(QIODevice::ReadOnly)) {
    return {};
  }
  if (log.size() > kLastWordsBytes) {
    (void)log.seek(log.size() - kLastWordsBytes);
  }
  const QStringList lines = QString::fromLocal8Bit(log.read(kLastWordsBytes))
                                .split(QLatin1Char('\n'), Qt::SkipEmptyParts);
  // Chrome marks what stopped it; without a mark, the last line stands.
  const auto fatal =
      std::find_if(lines.crbegin(), lines.crend(), [](const QString &line) {
        return line.contains(QLatin1String("FATAL")) ||
               line.contains(QLatin1String("ERROR"));
      });
  const QString said = fatal != lines.crend() ? *fatal
                       : lines.isEmpty()      ? QString()
                                              : lines.last();
  return said.simplified().left(kLastWordsChars);
}

void CleanBrowser::close() {
  {
    const std::lock_guard<std::mutex> lock(stop_mutex_);
    stop_ = true;
  }
  stop_told_.notify_all();
  if (watcher_.joinable()) {
    watcher_.join();
  }
  const std::lock_guard<std::mutex> lock(mutex_);
  end();
}

void CleanBrowser::end() {
  ending_ = true;
  if (process_) {
    if (process_->running() &&
        !(process_->write(
              QByteArrayLiteral("{\"id\":0,\"method\":\"Browser.close\"}") +
              '\0') &&
          process_->waitForExit(saved_lock_ ? kSavedCloseGrace
                                            : kCloseGrace))) {
      process_->end();
    }
    process_.reset();
  }
  if (!folder_.isEmpty()) {
    // What cannot be removed now, the next server's sweep removes.
    (void)removeFolder(folder_);
    folder_.clear();
    lock_.reset();
    saved_lock_.reset();
  }
}

bool CleanBrowser::call(const QString &method, const QJsonObject &params,
                        milliseconds timeout, const Cancelled &cancelled,
                        QJsonObject *result, QString *error,
                        const Heard &heard) {
  const auto deadline = Clock::now() + timeout;
  const int id = ++last_call_;
  QJsonObject message{{QStringLiteral("id"), id},
                      {QStringLiteral("method"), method},
                      {QStringLiteral("params"), params}};
  if (!session_.isEmpty()) {
    message.insert(QStringLiteral("sessionId"), session_);
  }
  if (!process_ ||
      !process_->write(QJsonDocument(message).toJson(QJsonDocument::Compact) +
                       '\0')) {
    setError(error, QStringLiteral("it closed its debugging pipe."));
    return false;
  }
  for (;;) {
    const qsizetype end = unread_.indexOf('\0');
    if (end >= 0) {
      const QJsonObject answer =
          QJsonDocument::fromJson(unread_.first(end)).object();
      unread_.remove(0, end + 1);
      if (answer.value(QStringLiteral("id")).toInt() != id) {
        // An event, or the answer to a call given up on.
        if (heard && !heard(answer)) {
          setError(error, QStringLiteral("it was ended."));
          return false;
        }
        continue;
      }
      const QJsonObject refused =
          answer.value(QStringLiteral("error")).toObject();
      if (!refused.isEmpty()) {
        setError(error, refused.value(QStringLiteral("message")).toString());
        return false;
      }
      if (result != nullptr) {
        *result = answer.value(QStringLiteral("result")).toObject();
      }
      return true;
    }
    if (cancelled && cancelled()) {
      setError(error, QStringLiteral("Request cancelled."));
      return false;
    }
    const auto left = std::chrono::ceil<milliseconds>(deadline - Clock::now());
    if (left.count() <= 0) {
      setError(error, QStringLiteral("it did not answer within %1 s.")
                          .arg(timeout.count() / 1000));
      return false;
    }
    if (unread_.size() > kMaxAnswerBytes ||
        !process_->read(&unread_, std::min(left, kReadSlice))) {
      setError(error, QStringLiteral("it closed its debugging pipe."));
      return false;
    }
  }
}

} // namespace chrome_control_mcp
