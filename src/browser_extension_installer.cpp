// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_extension_installer.h"

#include "chrome_control_mcp/error_out.h"
#include "chrome_control_mcp/install_layout.h"

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSaveFile>
#include <QStandardPaths>

#ifdef Q_OS_WIN
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#include <algorithm>
#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <type_traits>
#include <vector>

namespace chrome_control_mcp {
namespace {

constexpr qint64 kMaxManifestBytes = qint64{64} * 1024;
#ifdef Q_OS_WIN
constexpr DWORD kMaxRegistryValueBytes = 64 * 1024;
#endif

enum class NativeHostPresence : std::uint8_t { Error, Absent, Valid, Invalid };

#ifdef Q_OS_WIN
QString stripExtendedPrefix(QString resolved) {
  if (resolved.startsWith(QLatin1String("\\\\?\\UNC\\"))) {
    return QLatin1String("\\\\") + resolved.mid(8);
  }
  // Only strip \\?\ before an ordinary drive path (\\?\C:\...); leave volume
  // GUID paths (\\?\Volume{...}\) intact.
  if (resolved.size() >= 6 && resolved.startsWith(QLatin1String("\\\\?\\")) &&
      resolved.at(4).isLetter() && resolved.at(5) == QLatin1Char(':')) {
    return resolved.mid(4);
  }
  return resolved;
}

bool isValidRegistryKeyPath(const QString &subkey) {
  if (subkey.isEmpty() || subkey.size() > 512 ||
      subkey.contains(QChar(u'\0')) || subkey.contains(QLatin1Char('/'))) {
    return false;
  }
  if (subkey.startsWith(QLatin1Char('\\')) ||
      subkey.endsWith(QLatin1Char('\\'))) {
    return false;
  }
  const QStringList segments = subkey.split(QLatin1Char('\\'));
  if (segments.size() < 3 ||
      segments.first().compare(QLatin1String("Software"),
                               Qt::CaseInsensitive) != 0) {
    return false;
  }
  return std::all_of(
      segments.cbegin(), segments.cend(), [](const QString &segment) {
        return !segment.isEmpty() && segment != QLatin1String(".") &&
               segment != QLatin1String("..");
      });
}

bool isLocalDrivePath(const QString &path) {
  const QString native = QDir::toNativeSeparators(path);
  if (native.startsWith(QLatin1String("\\\\"))) {
    return false;
  }
  if (native.size() < 2 || !native.at(0).isLetter() ||
      native.at(1) != QLatin1Char(':')) {
    return false;
  }
  const std::wstring root = {static_cast<wchar_t>(native.at(0).unicode()), L':',
                             L'\\', L'\0'};
  const UINT type = GetDriveTypeW(root.c_str());
  return type == DRIVE_FIXED || type == DRIVE_REMOVABLE;
}
#endif

// The file @p path names after every link the filesystem follows, or an empty
// string when it names nothing. Qt's canonicalFilePath() follows symbolic
// links but not Windows directory junctions -- and a managed install's
// `current` is one -- so on Windows the filesystem is asked directly.
QString resolvedFilePath(const QString &path) {
#ifdef Q_OS_WIN
  const std::wstring native = QDir::toNativeSeparators(path).toStdWString();
  HANDLE file =
      CreateFileW(native.c_str(), FILE_READ_ATTRIBUTES,
                  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                  nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    return {};
  }
  std::array<wchar_t, 512> stack_buf{};
  const DWORD length = GetFinalPathNameByHandleW(
      file, stack_buf.data(), static_cast<DWORD>(stack_buf.size()),
      FILE_NAME_NORMALIZED);
  QString resolved;
  if (length > 0 && length < static_cast<DWORD>(stack_buf.size())) {
    resolved = QString::fromWCharArray(stack_buf.data(),
                                       static_cast<qsizetype>(length));
  } else if (length >= static_cast<DWORD>(stack_buf.size()) &&
             length <= 32768) {
    std::vector<wchar_t> heap_buf(length + 1, L'\0');
    const DWORD retry = GetFinalPathNameByHandleW(
        file, heap_buf.data(), static_cast<DWORD>(heap_buf.size()),
        FILE_NAME_NORMALIZED);
    if (retry > 0 && retry < static_cast<DWORD>(heap_buf.size())) {
      resolved = QString::fromWCharArray(heap_buf.data(),
                                         static_cast<qsizetype>(retry));
    }
  }
  CloseHandle(file);
  if (resolved.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(
      QDir::fromNativeSeparators(stripExtendedPrefix(resolved)));
#else
  return QFileInfo(path).canonicalFilePath();
#endif
}

QString currentExecutablePath() {
#ifdef Q_OS_WIN
  std::array<wchar_t, 512> stack_buf{};
  DWORD length = GetModuleFileNameW(nullptr, stack_buf.data(),
                                    static_cast<DWORD>(stack_buf.size()));
  if (length > 0 && length < static_cast<DWORD>(stack_buf.size())) {
    return QDir::cleanPath(
        QDir::fromNativeSeparators(stripExtendedPrefix(QString::fromWCharArray(
            stack_buf.data(), static_cast<qsizetype>(length)))));
  }
  if (length == static_cast<DWORD>(stack_buf.size())) {
    std::vector<wchar_t> heap_buf(32768, L'\0');
    length = GetModuleFileNameW(nullptr, heap_buf.data(),
                                static_cast<DWORD>(heap_buf.size()));
    if (length > 0 && length < static_cast<DWORD>(heap_buf.size())) {
      return QDir::cleanPath(QDir::fromNativeSeparators(
          stripExtendedPrefix(QString::fromWCharArray(
              heap_buf.data(), static_cast<qsizetype>(length)))));
    }
  }
#endif
  return QDir::cleanPath(QCoreApplication::applicationFilePath());
}

QString defaultDataDirectory() {
  // Overridable for the same reason the native-host directory is: the install
  // and uninstall paths write and delete real files, and the only way to
  // exercise them is to point them somewhere that is not the user's own
  // installation.
  const QString configured =
      qEnvironmentVariable("CHROME_CONTROL_MCP_DATA_DIR");
  if (!configured.isEmpty()) {
    return QDir::cleanPath(QFileInfo(configured).absoluteFilePath());
  }
  QString base =
      QStandardPaths::writableLocation(QStandardPaths::GenericDataLocation);
  if (base.isEmpty()) {
    base = QDir::homePath();
  }
  if (base.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(
      QDir(base).filePath(QStringLiteral("ChromeControlMCP")));
}

QString defaultNativeHostManifestDirectory() {
  const QString configured =
      qEnvironmentVariable("CHROME_CONTROL_MCP_NATIVE_HOST_DIR");
  if (!configured.isEmpty()) {
    return QDir::cleanPath(QFileInfo(configured).absoluteFilePath());
  }
#ifdef Q_OS_MACOS
  QString base =
      QStandardPaths::writableLocation(QStandardPaths::GenericDataLocation);
  if (base.isEmpty()) {
    base = QDir::homePath();
  }
  if (base.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(QDir(base).filePath(
      QStringLiteral("Google/Chrome/NativeMessagingHosts")));
#elif defined(Q_OS_LINUX)
  QString base =
      QStandardPaths::writableLocation(QStandardPaths::GenericConfigLocation);
  if (base.isEmpty()) {
    base = QDir::homePath();
    if (!base.isEmpty()) {
      base = QDir(base).filePath(QStringLiteral(".config"));
    }
  }
  if (base.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(QDir(base).filePath(
      QStringLiteral("google-chrome/NativeMessagingHosts")));
#else
  return {};
#endif
}

QString resolveExtensionPath(const QString &configured,
                             const QString &executable) {
  if (!configured.isEmpty()) {
    return QDir::cleanPath(QFileInfo(configured).absoluteFilePath());
  }
  const QDir appDir(QFileInfo(executable).absolutePath());
  const QString staged =
      appDir.filePath(QString::fromLatin1(kBrowserExtensionDirectoryName));
  if (QFileInfo(staged).isDir()) {
    return QDir::cleanPath(staged);
  }
  const QString source = appDir.filePath(QStringLiteral("browser/extension"));
  return QDir::cleanPath(source);
}

QString hostManifestPath(const ExtensionInstallConfig &config) {
#ifdef Q_OS_WIN
  return QDir::cleanPath(QDir(config.data_dir)
                             .filePath(QString::fromLatin1(kNativeHostName) +
                                       QStringLiteral(".json")));
#else
  return QDir::cleanPath(QDir(config.native_host_manifest_dir)
                             .filePath(QString::fromLatin1(kNativeHostName) +
                                       QStringLiteral(".json")));
#endif
}

// The native-messaging origins Chrome may launch the host for: the unpacked
// build and the Chrome Web Store build, and no other extension.
QJsonArray acceptedOrigins() {
  QJsonArray origins;
  for (const char *id : kAcceptedExtensionIds) {
    origins.append(QStringLiteral("chrome-extension://") +
                   QString::fromLatin1(id) + QStringLiteral("/"));
  }
  return origins;
}

QByteArray hostManifestBytes(const ExtensionInstallConfig &config) {
  const QJsonObject manifest{
      {QStringLiteral("name"), QString::fromLatin1(kNativeHostName)},
      {QStringLiteral("description"),
       QStringLiteral(
           "Chrome Control MCP browser-control native messaging host")},
      {QStringLiteral("path"), QDir::toNativeSeparators(config.host_exe_path)},
      {QStringLiteral("type"), QStringLiteral("stdio")},
      {QStringLiteral("allowed_origins"), acceptedOrigins()},
  };
  return QJsonDocument(manifest).toJson(QJsonDocument::Indented);
}

bool writeFileAtomic(const QString &path, const QByteArray &bytes,
                     QString *error) {
  const QFileInfo existing(path);
#ifdef Q_OS_WIN
  const bool existing_is_link = existing.isSymLink() || existing.isJunction();
#else
  const bool existing_is_link = existing.isSymLink();
#endif
  if (existing_is_link) {
    setError(error,
             QStringLiteral("Refusing to overwrite symlinked manifest: %1")
                 .arg(path));
    return false;
  }
  QSaveFile file(path);
  if (!file.open(QIODevice::WriteOnly)) {
    setError(error, file.errorString());
    return false;
  }
#ifndef Q_OS_WIN
  if (!file.setPermissions(QFileDevice::ReadOwner | QFileDevice::WriteOwner)) {
    file.cancelWriting();
    setError(
        error,
        QStringLiteral("Could not secure native host manifest: %1").arg(path));
    return false;
  }
#endif
  if (file.write(bytes) != bytes.size()) {
    setError(error, file.errorString());
    file.cancelWriting();
    return false;
  }
  if (!file.commit()) {
    setError(error, file.errorString());
    return false;
  }
  return true;
}

bool readBoundedManifest(const QString &path, QJsonObject *out) {
  const QFileInfo info(path);
  if (info.isSymLink() || !info.isFile()) {
    return false;
  }
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly)) {
    return false;
  }
  const QByteArray data = file.read(kMaxManifestBytes + 1);
  if (data.size() > kMaxManifestBytes) {
    return false;
  }
  QJsonParseError parseError;
  const QJsonDocument document = QJsonDocument::fromJson(data, &parseError);
  if (parseError.error != QJsonParseError::NoError || !document.isObject()) {
    return false;
  }
  *out = document.object();
  return true;
}

// Whether two origin lists hold the same origins, in any order.
bool sameOrigins(const QJsonArray &listed, const QJsonArray &expected) {
  if (listed.size() != expected.size()) {
    return false;
  }
  return std::all_of(
      expected.begin(), expected.end(),
      [&listed](const QJsonValue &origin) { return listed.contains(origin); });
}

bool manifestMatches(const QString &path,
                     const ExtensionInstallConfig &config) {
  QJsonObject object;
  if (!readBoundedManifest(path, &object)) {
    return false;
  }
  const QString manifestExe = QDir::cleanPath(QDir::fromNativeSeparators(
      object.value(QStringLiteral("path")).toString()));
  const QString expectedExe =
      QDir::cleanPath(QDir::fromNativeSeparators(config.host_exe_path));
#ifdef Q_OS_WIN
  constexpr Qt::CaseSensitivity pathCase = Qt::CaseInsensitive;
#else
  constexpr Qt::CaseSensitivity pathCase = Qt::CaseSensitive;
#endif
  return object.value(QStringLiteral("name")).toString() ==
             QString::fromLatin1(kNativeHostName) &&
         object.value(QStringLiteral("type")).toString() ==
             QStringLiteral("stdio") &&
         manifestExe.compare(expectedExe, pathCase) == 0 &&
         // Exactly the accepted origins: a registration from before the store
         // build (one origin), or one naming another extension, is not
         // current, so the next install rewrites it.
         sameOrigins(object.value(QStringLiteral("allowed_origins")).toArray(),
                     acceptedOrigins());
}

#ifdef Q_OS_WIN

std::wstring wide(const QString &value) { return value.toStdWString(); }

struct RegCloser {
  void operator()(HKEY key) const {
    if (key != nullptr) {
      RegCloseKey(key);
    }
  }
};
using UniqueRegKey = std::unique_ptr<std::remove_pointer_t<HKEY>, RegCloser>;

enum class RegistryReadStatus : std::uint8_t { Ok, NotFound, Invalid, Error };

RegistryReadStatus readRegistryDefault(HKEY root_key, const QString &subkey,
                                       QString *value) {
  if (!isValidRegistryKeyPath(subkey)) {
    return RegistryReadStatus::Error;
  }
  const std::wstring keyName = wide(subkey);
  DWORD bytes = 0;
  LSTATUS status = RegGetValueW(root_key, keyName.c_str(), nullptr,
                                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, nullptr,
                                nullptr, &bytes);
  if (status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND) {
    return RegistryReadStatus::NotFound;
  }
  if (status == ERROR_UNSUPPORTED_TYPE) {
    return RegistryReadStatus::Invalid;
  }
  if (status != ERROR_SUCCESS) {
    return RegistryReadStatus::Error;
  }
  if (bytes < sizeof(wchar_t) || bytes > kMaxRegistryValueBytes) {
    return RegistryReadStatus::Invalid;
  }
  for (int attempt = 0; attempt < 3; ++attempt) {
    std::vector<wchar_t> buffer(bytes / sizeof(wchar_t) + 1, L'\0');
    DWORD capacity = static_cast<DWORD>(buffer.size() * sizeof(wchar_t));
    status = RegGetValueW(root_key, keyName.c_str(), nullptr,
                          RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, nullptr,
                          buffer.data(), &capacity);
    if (status == ERROR_SUCCESS) {
      if (value != nullptr) {
        *value = QString::fromWCharArray(buffer.data());
      }
      return RegistryReadStatus::Ok;
    }
    if (status == ERROR_MORE_DATA && capacity <= kMaxRegistryValueBytes) {
      bytes = capacity;
      continue;
    }
    return status == ERROR_UNSUPPORTED_TYPE ? RegistryReadStatus::Invalid
                                            : RegistryReadStatus::Error;
  }
  return RegistryReadStatus::Error;
}

bool writeRegistryDefault(HKEY root_key, const QString &subkey,
                          const QString &value, QString *error) {
  if (!isValidRegistryKeyPath(subkey)) {
    setError(error,
             QStringLiteral("Refusing unsafe native host registry key: %1")
                 .arg(subkey));
    return false;
  }
  if (value.contains(QChar(u'\0'))) {
    setError(error, QStringLiteral("Registry value contains embedded NUL"));
    return false;
  }
  HKEY raw = nullptr;
  DWORD disposition = 0;
  const std::wstring keyName = wide(subkey);
  LSTATUS status = RegCreateKeyExW(root_key, keyName.c_str(), 0, nullptr,
                                   REG_OPTION_NON_VOLATILE, KEY_SET_VALUE,
                                   nullptr, &raw, &disposition);
  Q_UNUSED(disposition);
  const UniqueRegKey key(raw);
  if (status != ERROR_SUCCESS) {
    setError(error, QStringLiteral("registry create failed (%1): %2")
                        .arg(status)
                        .arg(subkey));
    return false;
  }
  const std::wstring data = wide(value);
  status =
      RegSetValueExW(key.get(), nullptr, 0, REG_SZ,
                     reinterpret_cast<const BYTE *>(data.c_str()),
                     static_cast<DWORD>((data.size() + 1) * sizeof(wchar_t)));
  if (status != ERROR_SUCCESS) {
    setError(error, QStringLiteral("registry write failed (%1): %2")
                        .arg(status)
                        .arg(subkey));
    return false;
  }
  return true;
}

HKEY registryRootFor(const ExtensionInstallConfig &config) {
  return config.system_wide ? HKEY_LOCAL_MACHINE : HKEY_CURRENT_USER;
}

NativeHostPresence nativeHostPresence(const ExtensionInstallConfig &config) {
  QString path;
  const RegistryReadStatus status = readRegistryDefault(
      registryRootFor(config), config.native_host_key_path, &path);
  switch (status) {
  case RegistryReadStatus::NotFound:
    return NativeHostPresence::Absent;
  case RegistryReadStatus::Invalid:
    return NativeHostPresence::Invalid;
  case RegistryReadStatus::Error:
    return NativeHostPresence::Error;
  case RegistryReadStatus::Ok:
    return manifestMatches(path, config) ? NativeHostPresence::Valid
                                         : NativeHostPresence::Invalid;
  }
  return NativeHostPresence::Error;
}

bool removeNativeHostKey(HKEY root_key, const QString &subkey, QString *error) {
  if (!isValidRegistryKeyPath(subkey)) {
    setError(error, QStringLiteral("Refusing to delete unsafe registry key: %1")
                        .arg(subkey));
    return false;
  }
  const std::wstring keyName = wide(subkey);
  // RegDeleteKeyW deletes only a leaf key (never a subtree recursively), so a
  // misconfigured override can never wipe an ancestor registry hierarchy.
  const LSTATUS status = RegDeleteKeyW(root_key, keyName.c_str());
  if (status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND ||
      status == ERROR_PATH_NOT_FOUND) {
    return true;
  }
  setError(error, QStringLiteral("registry removal failed (%1): %2")
                      .arg(status)
                      .arg(subkey));
  return false;
}

#else

NativeHostPresence nativeHostPresence(const ExtensionInstallConfig &config) {
  const QString path = hostManifestPath(config);
  const QFileInfo info(path);
  if (!info.exists() && !info.isSymLink()) {
    return NativeHostPresence::Absent;
  }
  return manifestMatches(path, config) ? NativeHostPresence::Valid
                                       : NativeHostPresence::Invalid;
}

#endif

} // namespace

BrowserExtensionInstaller::BrowserExtensionInstaller(
    ExtensionInstallConfig config)
    : config_(std::move(config)) {
  if (config_.host_exe_path.isEmpty()) {
    config_.host_exe_path = currentExecutablePath();
  } else {
    config_.host_exe_path =
        QDir::cleanPath(QFileInfo(config_.host_exe_path).absoluteFilePath());
  }
  // Chrome stores this path and launches it for years. In a managed install the
  // operating system reports the running image inside versions/<version>, and
  // registering that would pin Chrome to the version installed today and leave
  // it launching a pruned directory after the next update. Register the stable
  // link instead, which every installed version answers.
  config_.host_exe_path = stableExecutablePath(config_.host_exe_path);
  config_.extension_path =
      resolveExtensionPath(config_.extension_path, config_.host_exe_path);
  if (config_.data_dir.isEmpty()) {
    config_.data_dir = defaultDataDirectory();
  } else {
    config_.data_dir =
        QDir::cleanPath(QFileInfo(config_.data_dir).absoluteFilePath());
  }
  if (config_.native_host_key_path.isEmpty()) {
    // POSIX has had CHROME_CONTROL_MCP_NATIVE_HOST_DIR since the beginning,
    // which is why the registration path could be exercised there and not here:
    // Chrome reads one fixed HKCU key per user, so the only copy to test
    // against was the user's own. This is the missing half. Chrome still looks
    // only at the fixed key -- what this buys is a way to run install and
    // uninstall for real without touching it.
    const QString configured =
        qEnvironmentVariable("CHROME_CONTROL_MCP_NATIVE_HOST_KEY");
    config_.native_host_key_path =
        configured.isEmpty()
            ? QStringLiteral(
                  "Software\\Google\\Chrome\\NativeMessagingHosts\\") +
                  QString::fromLatin1(kNativeHostName)
            : configured;
  }
  if (config_.native_host_manifest_dir.isEmpty()) {
    config_.native_host_manifest_dir = defaultNativeHostManifestDirectory();
  } else {
    config_.native_host_manifest_dir = QDir::cleanPath(
        QFileInfo(config_.native_host_manifest_dir).absoluteFilePath());
  }
}

bool BrowserExtensionInstaller::extensionPresent() const {
  const QDir dir(config_.extension_path);
  return QFileInfo(dir.filePath(QStringLiteral("manifest.json"))).isFile() &&
         QFileInfo(dir.filePath(QStringLiteral("background.js"))).isFile();
}

ExtensionInstallResult BrowserExtensionInstaller::install() {
  if (!extensionPresent()) {
    return {false, QStringLiteral("Unpacked extension files not found"),
            config_.extension_path};
  }
  if (!QFileInfo(config_.host_exe_path).isFile()) {
    return {false, QStringLiteral("Native host executable not found"),
            config_.host_exe_path};
  }
#ifndef Q_OS_WIN
  if (!QFileInfo(config_.host_exe_path).isExecutable()) {
    return {false, QStringLiteral("Native host is not executable"),
            config_.host_exe_path};
  }
#endif
#ifdef Q_OS_WIN
  if (!isValidRegistryKeyPath(config_.native_host_key_path)) {
    return {false, QStringLiteral("Invalid native host registry key"),
            config_.native_host_key_path};
  }
  const QString resolvedExe = resolvedFilePath(config_.host_exe_path);
  if (!isLocalDrivePath(config_.host_exe_path) ||
      (!resolvedExe.isEmpty() && !isLocalDrivePath(resolvedExe))) {
    return {false,
            QStringLiteral("Native host executable must live on a local drive"),
            config_.host_exe_path};
  }
  if (config_.data_dir.isEmpty() || !isLocalDrivePath(config_.data_dir)) {
    return {false, QStringLiteral("Data directory must live on a local drive"),
            config_.data_dir};
  }
  if (!QDir().mkpath(config_.data_dir)) {
    return {false, QStringLiteral("Could not create data directory"),
            config_.data_dir};
  }

  const QString manifestPath = hostManifestPath(config_);
  const bool hadManifest = QFileInfo::exists(manifestPath);
  QString error;
  if (!writeFileAtomic(manifestPath, hostManifestBytes(config_), &error)) {
    return {false, QStringLiteral("Could not write native host manifest"),
            error};
  }
  if (!writeRegistryDefault(registryRootFor(config_),
                            config_.native_host_key_path,
                            QDir::toNativeSeparators(manifestPath), &error)) {
    if (!hadManifest) {
      QFile::remove(manifestPath);
    }
    return {false, QStringLiteral("Could not register native host"), error};
  }
#else
  if (config_.native_host_manifest_dir.isEmpty() ||
      !QDir().mkpath(config_.native_host_manifest_dir)) {
    return {false,
            QStringLiteral("Could not create Chrome native host directory"),
            config_.native_host_manifest_dir};
  }
  const QString manifestPath = hostManifestPath(config_);
  QString error;
  if (!writeFileAtomic(manifestPath, hostManifestBytes(config_), &error)) {
    return {false, QStringLiteral("Could not register native host"), error};
  }
#endif

  // The load itself is the user's to do, and saying so plainly here is
  // load-bearing: an assistant that reads "load unpacked" as a task of its own
  // goes looking for a way to automate it, and there is none to find. Chrome
  // removed --load-extension from branded builds in 137, an install from the
  // Chrome Web Store is the user's own click too, and clicking the browser's
  // windows is not an install path. The honest answer is the folder and the
  // clicks, or the store listing.
  return {true, QStringLiteral("Browser extension bridge prepared"),
          QStringLiteral(
              "Native host registered. If the extension is NOT yet loaded in "
              "Chrome, it must be loaded once, by hand, by the person at the "
              "keyboard: open chrome://extensions, turn on Developer mode, "
              "choose Load unpacked, and select %1. Chrome offers no "
              "programmatic way to load an unpacked extension, so do not try "
              "to automate this step -- ask the user to do it. The user can "
              "instead add it from the Chrome Web Store, "
              "https://chromewebstore.google.com/detail/"
              "mbkacllnbffbadcajpkkpelifdkfgcbd (Google reviews each "
              "version first), but not both in one profile. If it is "
              "already loaded (browser_extension_status reports the bridge "
              "attached), nothing further is needed here; reload it at "
              "chrome://extensions only to pick up a new version.")
              .arg(QDir::toNativeSeparators(config_.extension_path))};
}

ExtensionInstallResult BrowserExtensionInstaller::uninstall() const {
  // What is actually there, read BEFORE anything is removed. Removing a
  // registration that was never present succeeds at the system call level on
  // both platforms -- a missing key and a missing file are not errors -- and
  // the reply then said "unregistered" for a machine it had not changed. A
  // caller checking whether the extension is still wired up would read that as
  // proof it had just been taken apart.
  const NativeHostPresence presence = nativeHostPresence(config_);
  const bool was_registered = presence == NativeHostPresence::Valid ||
                              presence == NativeHostPresence::Invalid;
  const QString manifestPath = hostManifestPath(config_);
  const QFileInfo manifestInfo(manifestPath);
  const bool had_manifest = manifestInfo.isFile() || manifestInfo.isSymLink();
#ifdef Q_OS_WIN
  QString error;
  if (!removeNativeHostKey(registryRootFor(config_),
                           config_.native_host_key_path, &error)) {
    return {false, QStringLiteral("Could not remove native host registration"),
            error};
  }
  if (had_manifest && !QFile::remove(manifestPath)) {
    return {false,
            QStringLiteral(
                "Native host registration removed; manifest cleanup failed"),
            manifestPath};
  }
#else
  if (had_manifest && !QFile::remove(manifestPath)) {
    return {false, QStringLiteral("Could not remove native host registration"),
            manifestPath};
  }
#endif
  if (!was_registered && !had_manifest) {
    return {true, QStringLiteral("Nothing to unregister"),
            QStringLiteral("No native host registration was present for this "
                           "user, so nothing was changed.")};
  }
  return {true, QStringLiteral("Browser extension bridge unregistered"),
          QStringLiteral("Remove Chrome Control MCP manually from "
                         "chrome://extensions if it is loaded")};
}

ExtensionInstallState BrowserExtensionInstaller::state() const {
  const bool extension = extensionPresent();
  const NativeHostPresence host = nativeHostPresence(config_);
  if (host == NativeHostPresence::Error) {
    return ExtensionInstallState::Error;
  }
  if (extension && host == NativeHostPresence::Valid) {
    return ExtensionInstallState::Prepared;
  }
  if (!extension && host == NativeHostPresence::Absent) {
    return ExtensionInstallState::NotPrepared;
  }
  return ExtensionInstallState::Partial;
}

namespace {

// Whether two executable paths name the same file. Compare the files, not
// their spellings: the relay compares resolved images, and a managed install
// registers the stable `current` link while the running server reports the
// version directory it resolves to. A path that no longer exists has nothing
// to resolve to, and is compared as written.
bool sameExecutable(const QString &first, const QString &second) {
#ifdef Q_OS_WIN
  constexpr Qt::CaseSensitivity pathCase = Qt::CaseInsensitive;
#else
  constexpr Qt::CaseSensitivity pathCase = Qt::CaseSensitive;
#endif
  const auto resolved = [](const QString &path) {
    const QString file = resolvedFilePath(path);
    return file.isEmpty() ? QDir::cleanPath(QDir::fromNativeSeparators(path))
                          : file;
  };
  return resolved(first).compare(resolved(second), pathCase) == 0;
}

} // namespace

QString nativeHostRegistrationNote(const QString &registered_exe,
                                   const QString &running_exe) {
  if (registered_exe.isEmpty() || sameExecutable(registered_exe, running_exe)) {
    return QString();
  }
  const QString registered = QDir::cleanPath(registered_exe);
  const QString running = QDir::cleanPath(running_exe);
  return QStringLiteral(
             "Chrome's native-messaging host is registered to %1, but this "
             "server is %2. Chrome starts the registered executable, and the "
             "relay it starts refuses a bridge served by a different copy of "
             "the program, so no browser tool can reach the extension until "
             "they match. Call browser_extension_install on this server to "
             "re-register it.")
      .arg(QDir::toNativeSeparators(registered),
           QDir::toNativeSeparators(running));
}

bool BrowserExtensionInstaller::refreshOwnRegistration() {
  // Only a registration that is there and is not current (Invalid): nothing to
  // do for a current one, nothing to create for a missing one, and an
  // unreadable one is not this call's to judge.
  if (nativeHostPresence(config_) != NativeHostPresence::Invalid) {
    return false;
  }
  // Another copy's registration is that copy's: rewriting it would point
  // Chrome at this one, which is browser_extension_install's decision to
  // make, not a side effect of starting.
  const QString registered = registeredHostExecutable();
  if (registered.isEmpty() ||
      !sameExecutable(registered, config_.host_exe_path)) {
    return false;
  }
  return install().ok;
}

QString BrowserExtensionInstaller::registeredHostExecutable() const {
#ifdef Q_OS_WIN
  // The registry names a manifest; the manifest names the executable.
  QString manifestPath;
  if (readRegistryDefault(registryRootFor(config_),
                          config_.native_host_key_path,
                          &manifestPath) != RegistryReadStatus::Ok) {
    return QString();
  }
#else
  const QString manifestPath = hostManifestPath(config_);
#endif
  QJsonObject object;
  if (!readBoundedManifest(manifestPath, &object)) {
    return QString();
  }
  return object.value(QStringLiteral("path")).toString();
}

QString BrowserExtensionInstaller::stateString() const {
  switch (state()) {
  case ExtensionInstallState::NotPrepared:
    return QStringLiteral("not_prepared");
  case ExtensionInstallState::Prepared:
    return QStringLiteral("prepared");
  case ExtensionInstallState::Partial:
    return QStringLiteral("partial");
  case ExtensionInstallState::Error:
    return QStringLiteral("error");
  }
  return QStringLiteral("error");
}

QString browserChannelName(BrowserChannel channel) {
  switch (channel) {
  case BrowserChannel::Chrome:
    return QStringLiteral("chrome");
  case BrowserChannel::Edge:
    return QStringLiteral("edge");
  case BrowserChannel::Brave:
    return QStringLiteral("brave");
  case BrowserChannel::Chromium:
    return QStringLiteral("chromium");
  }
  return QStringLiteral("chrome");
}

QVector<BrowserChannel> parseBrowserChannels(const QString &spec, bool *ok) {
  if (ok != nullptr) {
    *ok = true;
  }
  const QString trimmed = spec.trimmed().toLower();
  if (trimmed.isEmpty() || trimmed == QLatin1String("chrome")) {
    return {BrowserChannel::Chrome};
  }
  if (trimmed == QLatin1String("all")) {
    return {BrowserChannel::Chrome, BrowserChannel::Edge, BrowserChannel::Brave,
            BrowserChannel::Chromium};
  }
  QVector<BrowserChannel> channels;
  const QStringList parts = trimmed.split(QLatin1Char(','), Qt::KeepEmptyParts);
  for (const QString &part : parts) {
    const QString token = part.trimmed();
    BrowserChannel channel = BrowserChannel::Chrome;
    if (token == QLatin1String("chrome")) {
      channel = BrowserChannel::Chrome;
    } else if (token == QLatin1String("edge") ||
               token == QLatin1String("msedge")) {
      channel = BrowserChannel::Edge;
    } else if (token == QLatin1String("brave")) {
      channel = BrowserChannel::Brave;
    } else if (token == QLatin1String("chromium")) {
      channel = BrowserChannel::Chromium;
    } else {
      if (ok != nullptr) {
        *ok = false;
      }
      return {};
    }
    if (!channels.contains(channel)) {
      channels.append(channel);
    }
  }
  return channels;
}

ExtensionInstallConfig configForBrowserChannel(BrowserChannel channel,
                                               bool system_wide,
                                               const QString &host_exe_path) {
  ExtensionInstallConfig cfg;
  cfg.host_exe_path = host_exe_path;
  cfg.system_wide = system_wide;
#ifdef Q_OS_WIN
  // Windows registers each Chromium-family browser under its vendor-specific
  // NativeMessagingHosts registry subkey (HKCU for user, HKLM for --system).
  const QString host = QString::fromLatin1(kNativeHostName);
  switch (channel) {
  case BrowserChannel::Chrome:
    cfg.native_host_key_path =
        QStringLiteral("Software\\Google\\Chrome\\NativeMessagingHosts\\") +
        host;
    break;
  case BrowserChannel::Edge:
    cfg.native_host_key_path =
        QStringLiteral("Software\\Microsoft\\Edge\\NativeMessagingHosts\\") +
        host;
    break;
  case BrowserChannel::Brave:
    cfg.native_host_key_path =
        QStringLiteral(
            "Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\") +
        host;
    break;
  case BrowserChannel::Chromium:
    cfg.native_host_key_path =
        QStringLiteral("Software\\Chromium\\NativeMessagingHosts\\") + host;
    break;
  }
  // Machine-wide installs store the generated host manifest under %ProgramData%
  // unless an operator explicitly pinned CHROME_CONTROL_MCP_DATA_DIR.
  if (system_wide &&
      qEnvironmentVariable("CHROME_CONTROL_MCP_DATA_DIR").isEmpty()) {
    const QString program_data = qEnvironmentVariable("ProgramData");
    if (!program_data.isEmpty()) {
      cfg.data_dir = QDir::cleanPath(
          QDir(program_data).filePath(QStringLiteral("ChromeControlMCP")));
    }
  }
#elif defined(Q_OS_MACOS)
  // macOS reads native host manifests from /Library (--system) or the user's
  // ~/Library/Application Support vendor subdirectory.
  if (qEnvironmentVariable("CHROME_CONTROL_MCP_NATIVE_HOST_DIR").isEmpty()) {
    QString base = system_wide ? QStringLiteral("/Library")
                               : QStandardPaths::writableLocation(
                                     QStandardPaths::GenericDataLocation);
    if (base.isEmpty()) {
      base = QDir::homePath();
    }
    QString rel;
    switch (channel) {
    case BrowserChannel::Chrome:
      rel = QStringLiteral("Google/Chrome/NativeMessagingHosts");
      break;
    case BrowserChannel::Edge:
      rel = QStringLiteral("Microsoft Edge/NativeMessagingHosts");
      break;
    case BrowserChannel::Brave:
      rel = QStringLiteral("BraveSoftware/Brave-Browser/NativeMessagingHosts");
      break;
    case BrowserChannel::Chromium:
      rel = QStringLiteral("Chromium/NativeMessagingHosts");
      break;
    }
    cfg.native_host_manifest_dir = QDir::cleanPath(QDir(base).filePath(rel));
  }
#elif defined(Q_OS_LINUX)
  // Linux uses vendor-specific /etc directories for machine-wide registration
  // and XDG_CONFIG_HOME (~/.config) subdirectories for per-user installs.
  if (qEnvironmentVariable("CHROME_CONTROL_MCP_NATIVE_HOST_DIR").isEmpty()) {
    if (system_wide) {
      // System-wide native-messaging host manifests live under /etc.
      switch (channel) {
      case BrowserChannel::Chrome:
        cfg.native_host_manifest_dir =
            QStringLiteral("/etc/opt/chrome/native-messaging-hosts");
        break;
      case BrowserChannel::Edge:
        cfg.native_host_manifest_dir =
            QStringLiteral("/etc/opt/edge/native-messaging-hosts");
        break;
      case BrowserChannel::Brave:
        cfg.native_host_manifest_dir =
            QStringLiteral("/etc/brave/native-messaging-hosts");
        break;
      case BrowserChannel::Chromium:
        cfg.native_host_manifest_dir =
            QStringLiteral("/etc/chromium/native-messaging-hosts");
        break;
      }
    } else {
      QString base = QStandardPaths::writableLocation(
          QStandardPaths::GenericConfigLocation);
      if (base.isEmpty()) {
        base = QDir(QDir::homePath()).filePath(QStringLiteral(".config"));
      }
      QString rel;
      switch (channel) {
      case BrowserChannel::Chrome:
        rel = QStringLiteral("google-chrome/NativeMessagingHosts");
        break;
      case BrowserChannel::Edge:
        rel = QStringLiteral("microsoft-edge/NativeMessagingHosts");
        break;
      case BrowserChannel::Brave:
        rel =
            QStringLiteral("BraveSoftware/Brave-Browser/NativeMessagingHosts");
        break;
      case BrowserChannel::Chromium:
        rel = QStringLiteral("chromium/NativeMessagingHosts");
        break;
      }
      cfg.native_host_manifest_dir = QDir::cleanPath(QDir(base).filePath(rel));
    }
  }
#endif
  return cfg;
}

} // namespace chrome_control_mcp
