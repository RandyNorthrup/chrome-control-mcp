// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/install_layout.h"

#include "chrome_control_mcp/browser_extension_installer.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QStandardPaths>
#include <QVersionNumber>

#ifdef Q_OS_WIN
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
// FSCTL_SET_REPARSE_POINT, which windows.h alone does not declare.
#include <winioctl.h>

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>
#else
#include <cerrno>
// rename() is declared in <cstdio>, not <unistd.h>; relying on the latter to
// pull it in transitively builds on some libcs and not others.
#include <cstdio>
#include <string>
#include <system_error>

#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <array>
#include <chrono>
#include <thread>
#include <utility>

namespace chrome_control_mcp {
namespace {

// Windows compares paths case-insensitively, so a directory named "Current" is
// the same directory as "current" there and a different one everywhere else.
// Recognizing the layout has to follow the platform's own rule or an install
// under a differently-cased path would look unmanaged.
Qt::CaseSensitivity pathCaseSensitivity() {
#ifdef Q_OS_WIN
  return Qt::CaseInsensitive;
#else
  return Qt::CaseSensitive;
#endif
}

bool sameDirectoryName(const QString &name, const char *expected) {
  return name.compare(QLatin1String(expected), pathCaseSensitivity()) == 0;
}

QString cleaned(const QString &path) {
  if (path.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(
      QFileInfo(QDir::fromNativeSeparators(path)).absoluteFilePath());
}

// The directory containing @p path, as text only, or an empty string once the
// walk reaches a filesystem root and there is no parent left to name.
QString parentPath(const QString &path) {
  const QString parent = QFileInfo(path).path();
  if (parent.isEmpty() || parent == path) {
    return {};
  }
  return QDir::cleanPath(parent);
}

bool isWindowsReservedDeviceName(const QString &name) {
  const qsizetype dot = name.indexOf(QLatin1Char('.'));
  const QString stem = (dot >= 0 ? name.left(dot) : name).toUpper();
  static constexpr std::array<const char *, 22> kReserved = {
      "CON",  "PRN",  "AUX",  "NUL",  "COM1", "COM2", "COM3", "COM4",
      "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3",
      "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"};
  return std::any_of(
      kReserved.begin(), kReserved.end(),
      [&stem](const char *device) { return stem == QLatin1String(device); });
}

struct ParsedVersion {
  QVersionNumber number;
  QString suffix;
  QString raw;
};

ParsedVersion parseVersionKey(const QString &raw) {
  qsizetype suffix_index = 0;
  QVersionNumber number = QVersionNumber::fromString(raw, &suffix_index);
  return ParsedVersion{
      .number = std::move(number),
      .suffix = raw.mid(suffix_index),
      .raw = raw,
  };
}

} // namespace

InstallLayout InstallLayout::forRoot(const QString &root) {
  if (root.isEmpty()) {
    return {};
  }
  const QString clean = cleaned(root);
  const QDir directory(clean);
  return InstallLayout{
      .root = clean,
      .current = QDir::cleanPath(directory.filePath(
          QString::fromLatin1(kInstallCurrentDirectoryName))),
      .versions = QDir::cleanPath(directory.filePath(
          QString::fromLatin1(kInstallVersionsDirectoryName)))};
}

InstallLayout InstallLayout::resolved(const QString &executable_path) {
  const QString override_root =
      qEnvironmentVariable(kInstallRootEnvironmentVariable);
  if (!override_root.isEmpty()) {
    return forRoot(override_root);
  }
  const QString inferred = installRootForExecutable(executable_path);
  if (!inferred.isEmpty()) {
    return forRoot(inferred);
  }
  return forRoot(defaultInstallRoot());
}

QString InstallLayout::versionDirectory(const QString &version) const {
  if (versions.isEmpty() || !isSafeVersionName(version)) {
    return {};
  }
  return QDir::cleanPath(QDir(versions).filePath(version));
}

QString defaultInstallRoot() {
  QString base =
      QStandardPaths::writableLocation(QStandardPaths::GenericDataLocation);
  if (base.isEmpty()) {
    base = QDir::homePath();
  }
  if (base.isEmpty()) {
    return {};
  }
#ifdef Q_OS_WIN
  // %LOCALAPPDATA%\Programs is where per-user, non-elevated applications
  // install on Windows; following it keeps the install out of the roaming
  // profile and out of Program Files, so no update ever needs elevation.
  return QDir::cleanPath(
      QDir(base).filePath(QStringLiteral("Programs/ChromeControlMCP")));
#else
  // Linux and macOS have no equivalent convention, so the install sits under
  // the same per-user data directory this program already writes to, in its own
  // subdirectory so program files and program data never mix.
  return QDir::cleanPath(
      QDir(base).filePath(QStringLiteral("ChromeControlMCP/app")));
#endif
}

bool isSafeVersionName(const QString &name) {
  if (name.isEmpty() || name.size() > 64) {
    return false;
  }
  // A leading dot is reserved (rules out ".", ".." and updater scratch dirs),
  // a trailing dot aliases another name on Windows, ".." can never appear
  // inside a version label, and Windows reserved device names (CON, NUL, ...)
  // cannot safely name directories.
  if (name.startsWith(QLatin1Char('.')) || name.endsWith(QLatin1Char('.')) ||
      name.contains(QLatin1String("..")) || isWindowsReservedDeviceName(name)) {
    return false;
  }
  const QChar first = name.at(0);
  if (first.unicode() > 0x7F || !first.isLetterOrNumber()) {
    return false;
  }
  return std::all_of(name.cbegin(), name.cend(), [](const QChar character) {
    const bool allowed =
        character.isLetterOrNumber() || character == QLatin1Char('.') ||
        character == QLatin1Char('-') || character == QLatin1Char('_');
    return allowed && character.isPrint() && character.unicode() <= 0x7F;
  });
}

QString installRootForExecutable(const QString &executable_path) {
  if (executable_path.isEmpty()) {
    return {};
  }
  // Walk the path as text. QDir::cd and QDir::cdUp consult the filesystem and
  // refuse a directory that does not exist, which would make this answer depend
  // on whether the install happens to be mounted -- the one thing a pure
  // path-shape question must not depend on.
  const QString directory = parentPath(cleaned(executable_path));
  if (directory.isEmpty()) {
    return {};
  }
  if (sameDirectoryName(QFileInfo(directory).fileName(),
                        kInstallCurrentDirectoryName)) {
    const QString root = parentPath(directory);
    return parentPath(root).isEmpty() ? QString{} : root;
  }
  // A launch through `current/` can be reported by the operating system as the
  // versioned directory the link resolved to, so that shape names the same
  // install and must be recognized too.
  if (!isSafeVersionName(QFileInfo(directory).fileName())) {
    return {};
  }
  const QString parent = parentPath(directory);
  if (parent.isEmpty() || !sameDirectoryName(QFileInfo(parent).fileName(),
                                             kInstallVersionsDirectoryName)) {
    return {};
  }
  const QString root = parentPath(parent);
  return parentPath(root).isEmpty() ? QString{} : root;
}

QString stableExecutablePath(const QString &executable_path) {
  const QString root = installRootForExecutable(executable_path);
  if (root.isEmpty()) {
    return executable_path;
  }
  const InstallLayout layout = InstallLayout::forRoot(root);
  return QDir::cleanPath(
      QDir(layout.current)
          .filePath(QFileInfo(cleaned(executable_path)).fileName()));
}

QString installedExecutableName() {
#ifdef Q_OS_WIN
  return QStringLiteral("chrome_control_mcp.exe");
#else
  return QStringLiteral("chrome_control_mcp");
#endif
}

QString currentExecutable(const InstallLayout &layout) {
  if (layout.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(
      QDir(layout.current).filePath(installedExecutableName()));
}

QString currentExtensionDirectory(const InstallLayout &layout) {
  if (layout.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(
      QDir(layout.current)
          .filePath(QString::fromLatin1(kBrowserExtensionDirectoryName)));
}

QStringList installedVersions(const InstallLayout &layout) {
  if (layout.isEmpty()) {
    return {};
  }
  const QDir directory(layout.versions);
  if (!directory.exists()) {
    return {};
  }
  const QStringList raw_names = directory.entryList(
      QDir::Dirs | QDir::NoDotAndDotDot | QDir::NoSymLinks, QDir::NoSort);
  QList<ParsedVersion> parsed;
  parsed.reserve(raw_names.size());
  for (const QString &name : raw_names) {
    if (isSafeVersionName(name)) {
      parsed.append(parseVersionKey(name));
    }
  }
  // Version order, not lexical order: sorting "1.10.0" as text puts it below
  // "1.9.0", and a final release ("1.16.0") ranks newer than its prerelease
  // ("1.16.0-rc.1").
  std::sort(parsed.begin(), parsed.end(),
            [](const ParsedVersion &left, const ParsedVersion &right) {
              if (left.number != right.number) {
                return right.number < left.number;
              }
              const bool left_final = left.suffix.isEmpty();
              const bool right_final = right.suffix.isEmpty();
              if (left_final != right_final) {
                return left_final;
              }
              return left.raw > right.raw;
            });
  QStringList names;
  names.reserve(parsed.size());
  for (ParsedVersion &entry : parsed) {
    names.append(std::move(entry.raw));
  }
  return names;
}

QString currentLinkTarget(const InstallLayout &layout) {
  if (layout.isEmpty()) {
    return {};
  }
  const QFileInfo info(layout.current);
#ifdef Q_OS_WIN
  if (info.isJunction()) {
    return QDir::cleanPath(QDir::fromNativeSeparators(info.junctionTarget()));
  }
#endif
  if (!info.isSymLink()) {
    return {};
  }
  return QDir::cleanPath(QDir::fromNativeSeparators(info.symLinkTarget()));
}

QString currentVersion(const InstallLayout &layout) {
  const QString target = currentLinkTarget(layout);
  if (target.isEmpty()) {
    return {};
  }
  if (parentPath(target).compare(layout.versions, pathCaseSensitivity()) != 0) {
    return {};
  }
  const QString name = QFileInfo(target).fileName();
  return isSafeVersionName(name) ? name : QString{};
}

namespace {

#ifdef Q_OS_WIN

// The user-mode Windows SDK does not publish the reparse-point layout, so the
// mount-point (junction) form is spelled out here. A junction is used rather
// than a symbolic link because creating a symbolic link on Windows needs either
// administrator rights or Developer Mode, and requiring either would make
// updating a privileged operation.
struct MountPointReparseBuffer {
  DWORD ReparseTag;
  WORD ReparseDataLength;
  WORD Reserved;
  WORD SubstituteNameOffset;
  WORD SubstituteNameLength;
  WORD PrintNameOffset;
  WORD PrintNameLength;
  wchar_t PathBuffer[1];
};

// Bytes preceding the span that ReparseDataLength measures: the tag, the
// length itself, and the reserved word.
constexpr DWORD kReparseHeaderBytes = 8;
// The four WORD offsets and lengths that precede PathBuffer and are counted by
// ReparseDataLength.
constexpr WORD kMountPointFixedBytes = 8;
// NTFS caps reparse data buffers at 16 KiB (MAXIMUM_REPARSE_DATA_BUFFER_SIZE).
constexpr size_t kMaxReparseBufferBytes = 16384;

static_assert(offsetof(MountPointReparseBuffer, PathBuffer) ==
                  kReparseHeaderBytes + kMountPointFixedBytes,
              "MountPointReparseBuffer header layout mismatch");

QString lastWindowsError(const QString &action) {
  const DWORD code = GetLastError();
  return QStringLiteral("%1 failed (Windows error %2)")
      .arg(action)
      .arg(static_cast<qulonglong>(code));
}

bool writeJunction(const QString &link, const QString &target, QString *error) {
  const std::wstring link_native =
      QDir::toNativeSeparators(link).toStdWString();
  std::wstring target_native = QDir::toNativeSeparators(target).toStdWString();
  if (target_native.starts_with(L"\\\\?\\")) {
    target_native.erase(0, 4);
  }
  if (target_native.starts_with(L"\\\\")) {
    if (error != nullptr) {
      *error = QStringLiteral("Refusing to point the current link at a UNC "
                              "path: %1")
                   .arg(QDir::toNativeSeparators(target));
    }
    return false;
  }
  // A junction stores an NT object path as its substitute name; the print name
  // is the ordinary path tools show the user.
  const std::wstring substitute = L"\\??\\" + target_native;

  const size_t path_characters =
      substitute.size() + 1 + target_native.size() + 1;
  if (path_characters >
      (kMaxReparseBufferBytes - kReparseHeaderBytes - kMountPointFixedBytes) /
          sizeof(wchar_t)) {
    if (error != nullptr) {
      *error = QStringLiteral("Target path is too long for an NTFS junction");
    }
    return false;
  }
  const size_t path_bytes = path_characters * sizeof(wchar_t);
  const size_t data_length_size = kMountPointFixedBytes + path_bytes;
  if (data_length_size > std::numeric_limits<WORD>::max() ||
      kReparseHeaderBytes + data_length_size > kMaxReparseBufferBytes) {
    if (error != nullptr) {
      *error = QStringLiteral("Target path exceeds reparse buffer limit");
    }
    return false;
  }
  const auto data_length = static_cast<WORD>(data_length_size);
  const DWORD total_bytes = kReparseHeaderBytes + data_length;

  if (CreateDirectoryW(link_native.c_str(), nullptr) == 0) {
    if (error != nullptr) {
      *error = lastWindowsError(QStringLiteral("Creating the current link"));
    }
    return false;
  }

  std::vector<std::byte> storage(total_bytes, std::byte{0});
  MountPointReparseBuffer header{};
  header.ReparseTag = IO_REPARSE_TAG_MOUNT_POINT;
  header.ReparseDataLength = data_length;
  header.Reserved = 0;
  header.SubstituteNameOffset = 0;
  header.SubstituteNameLength =
      static_cast<WORD>(substitute.size() * sizeof(wchar_t));
  header.PrintNameOffset =
      static_cast<WORD>((substitute.size() + 1) * sizeof(wchar_t));
  header.PrintNameLength =
      static_cast<WORD>(target_native.size() * sizeof(wchar_t));
  std::memcpy(storage.data(), &header,
              offsetof(MountPointReparseBuffer, PathBuffer));
  std::memcpy(storage.data() + offsetof(MountPointReparseBuffer, PathBuffer),
              substitute.data(), substitute.size() * sizeof(wchar_t));
  std::memcpy(storage.data() + offsetof(MountPointReparseBuffer, PathBuffer) +
                  (substitute.size() + 1) * sizeof(wchar_t),
              target_native.data(), target_native.size() * sizeof(wchar_t));

  HANDLE handle = CreateFileW(
      link_native.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  if (handle == INVALID_HANDLE_VALUE) {
    if (error != nullptr) {
      *error = lastWindowsError(QStringLiteral("Opening the current link"));
    }
    RemoveDirectoryW(link_native.c_str());
    return false;
  }

  DWORD returned = 0;
  const BOOL ok =
      DeviceIoControl(handle, FSCTL_SET_REPARSE_POINT, storage.data(),
                      total_bytes, nullptr, 0, &returned, nullptr);
  if (ok == 0 && error != nullptr) {
    *error = lastWindowsError(QStringLiteral("Pointing the current link"));
  }
  CloseHandle(handle);
  if (ok == 0) {
    RemoveDirectoryW(link_native.c_str());
    return false;
  }
  return true;
}

bool removeReparseOrFileLink(const std::wstring &native) {
  const DWORD attrs = GetFileAttributesW(native.c_str());
  if (attrs == INVALID_FILE_ATTRIBUTES) {
    return true;
  }
  if ((attrs & FILE_ATTRIBUTE_DIRECTORY) != 0) {
    return RemoveDirectoryW(native.c_str()) != 0;
  }
  return DeleteFileW(native.c_str()) != 0;
}

#endif // Q_OS_WIN

#ifndef Q_OS_WIN
// std::strerror shares one buffer across threads, so two failures racing in a
// long-lived server can each read the other's message. std::generic_category
// resolves an errno through the thread-safe path the standard library provides
// for exactly this.
QString describeErrno(int value) {
  return QString::fromStdString(std::generic_category().message(value));
}

void tightenDirectoryPermissions(const QString &path) {
  const QByteArray encoded = QFile::encodeName(path);
  struct stat st{};
  if (::lstat(encoded.constData(), &st) == 0 && S_ISDIR(st.st_mode) &&
      st.st_uid == ::geteuid()) {
    (void)::chmod(encoded.constData(), S_IRWXU);
  }
}
#endif

// Refuse to touch a current entry that is a real directory rather than a link.
// That is a hand-made install or an extraction into the wrong place, and its
// contents are not this code to delete.
bool currentIsReplaceable(const InstallLayout &layout, QString *error) {
  const QFileInfo info(layout.current);
  if (!info.exists() && !info.isSymLink()) {
    return true; // Nothing there yet, not even a dangling link.
  }
#ifdef Q_OS_WIN
  if (info.isJunction()) {
    return true;
  }
#endif
  if (info.isSymLink()) {
    return true;
  }
  if (error != nullptr) {
    *error = QStringLiteral("%1 exists and is not a link; move it aside before "
                            "installing into this root")
                 .arg(QDir::toNativeSeparators(layout.current));
  }
  return false;
}

// How long to pause between attempts while waiting out a concurrent installer.
constexpr int kInstallLockRetryMs = 50;

QString installLockPath(const InstallLayout &layout) {
  return QDir::cleanPath(
      QDir(layout.root).filePath(QString::fromLatin1(kInstallLockFileName)));
}

// The reason every mutating function gives when it is called without the lock.
// It is a programming error rather than a user-facing condition, so it names
// the function that refused instead of suggesting a remedy.
QString notLockedError(const char *what) {
  return QStringLiteral(
             "%1 requires the install lock for this root; refusing to run "
             "without it")
      .arg(QLatin1String(what));
}

bool isScratchDirectoryName(const QString &name) {
  return name.startsWith(QLatin1String(".removing-")) ||
         name.startsWith(QLatin1String(".discard-")) ||
         name.startsWith(QLatin1String(".staging-")) ||
         name.startsWith(QLatin1String(".adopting-"));
}

} // namespace

InstallLock::~InstallLock() { release(); }

InstallLock::InstallLock(InstallLock &&other) noexcept
    : root_(std::move(other.root_)),
#ifdef Q_OS_WIN
      handle_(other.handle_)
#else
      descriptor_(other.descriptor_)
#endif
{
  // Leave the source holding nothing: two objects that both believed they held
  // the lock would release it twice, and the second release would drop a lock
  // some later acquire had since taken.
  other.root_.clear();
#ifdef Q_OS_WIN
  other.handle_ = nullptr;
#else
  other.descriptor_ = -1;
#endif
}

InstallLock &InstallLock::operator=(InstallLock &&other) noexcept {
  if (this != &other) {
    release();
    root_ = std::move(other.root_);
    other.root_.clear();
#ifdef Q_OS_WIN
    handle_ = other.handle_;
    other.handle_ = nullptr;
#else
    descriptor_ = other.descriptor_;
    other.descriptor_ = -1;
#endif
  }
  return *this;
}

bool InstallLock::held() const {
#ifdef Q_OS_WIN
  return handle_ != nullptr;
#else
  return descriptor_ >= 0;
#endif
}

bool InstallLock::guards(const InstallLayout &layout) const {
  return held() && !layout.isEmpty() &&
         layout.root.compare(root_, pathCaseSensitivity()) == 0;
}

void InstallLock::release() {
#ifdef Q_OS_WIN
  if (handle_ != nullptr) {
    CloseHandle(static_cast<HANDLE>(handle_));
    handle_ = nullptr;
  }
#else
  if (descriptor_ >= 0) {
    // Closing the descriptor already drops the flock; unlocking first keeps
    // the intent on the page and costs nothing.
    (void)::flock(descriptor_, LOCK_UN);
    ::close(descriptor_);
    descriptor_ = -1;
  }
#endif
  root_.clear();
}

InstallLock InstallLock::acquire(const InstallLayout &layout, int wait_ms,
                                 QString *error) {
  InstallLock lock;
  if (layout.isEmpty()) {
    if (error != nullptr) {
      *error = QStringLiteral("No install root to lock");
    }
    return lock;
  }
  const bool root_existed = QFileInfo::exists(layout.root);
  if (!QDir().mkpath(layout.root)) {
    if (error != nullptr) {
      *error = QStringLiteral("Could not create the install root at %1")
                   .arg(QDir::toNativeSeparators(layout.root));
    }
    return lock;
  }
#ifndef Q_OS_WIN
  if (!root_existed) {
    tightenDirectoryPermissions(layout.root);
  }
#else
  Q_UNUSED(root_existed);
#endif
  const QString path = installLockPath(layout);
  const auto deadline = std::chrono::steady_clock::now() +
                        std::chrono::milliseconds(std::max(0, wait_ms));
#ifdef Q_OS_WIN
  const std::wstring native = QDir::toNativeSeparators(path).toStdWString();
  while (true) {
    // Share nothing: the open handle IS the lock, so a second opener -- in
    // this process or any other -- is refused until it is closed, and the
    // operating system closes it if the holder dies. Refuse reparse points so
    // a planted symlink cannot redirect the lock file.
    HANDLE handle = CreateFileW(
        native.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_ALWAYS,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (handle != INVALID_HANDLE_VALUE) {
      BY_HANDLE_FILE_INFORMATION info{};
      constexpr DWORD kDisallowedLockAttributes =
          static_cast<DWORD>(FILE_ATTRIBUTE_REPARSE_POINT) |
          static_cast<DWORD>(FILE_ATTRIBUTE_DIRECTORY);
      if (GetFileInformationByHandle(handle, &info) == 0 ||
          (info.dwFileAttributes & kDisallowedLockAttributes) != 0) {
        CloseHandle(handle);
        if (error != nullptr) {
          *error = QStringLiteral("Refusing a non-regular install lock at %1")
                       .arg(QDir::toNativeSeparators(path));
        }
        return lock;
      }
      lock.root_ = layout.root;
      lock.handle_ = handle;
      return lock;
    }
    // Only a sharing violation means someone else holds it. Anything else is a
    // real failure to report rather than to wait out.
    if (GetLastError() != ERROR_SHARING_VIOLATION) {
      if (error != nullptr) {
        *error = lastWindowsError(QStringLiteral("Opening the install lock"));
      }
      return lock;
    }
    const auto now = std::chrono::steady_clock::now();
    if (now >= deadline) {
      break;
    }
    const auto remaining =
        std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now);
    std::this_thread::sleep_for(
        std::min(remaining, std::chrono::milliseconds(kInstallLockRetryMs)));
  }
#else
  const QByteArray native = QFile::encodeName(path);
  // POSIX open is variadic, and the mode argument is required whenever O_CREAT
  // is set. There is no non-variadic spelling of it: creat() fixes the flags to
  // O_WRONLY|O_TRUNC, which would truncate a lock file another process holds.
  // O_NOFOLLOW ensures a planted symlink at .install.lock is never followed.
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg)
  const int descriptor = ::open(
      native.constData(), O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  if (descriptor < 0) {
    const int failure = errno;
    if (error != nullptr) {
      *error = QStringLiteral("Could not open the install lock at %1: %2")
                   .arg(QDir::toNativeSeparators(path), describeErrno(failure));
    }
    return lock;
  }
  struct stat st{};
  if (::fstat(descriptor, &st) != 0 || !S_ISREG(st.st_mode)) {
    ::close(descriptor);
    if (error != nullptr) {
      *error = QStringLiteral("Refusing a non-regular install lock at %1")
                   .arg(QDir::toNativeSeparators(path));
    }
    return lock;
  }
  while (true) {
    // flock is tied to the open file description, not to the process, so this
    // serializes two threads of one process exactly as it does two processes,
    // and the kernel releases it if the holder dies.
    if (::flock(descriptor, LOCK_EX | LOCK_NB) == 0) {
      lock.root_ = layout.root;
      lock.descriptor_ = descriptor;
      return lock;
    }
    const int failure = errno;
    if (failure == EINTR) {
      continue;
    }
    if (failure != EWOULDBLOCK) {
      ::close(descriptor);
      if (error != nullptr) {
        *error =
            QStringLiteral("Could not take the install lock at %1: %2")
                .arg(QDir::toNativeSeparators(path), describeErrno(failure));
      }
      return lock;
    }
    const auto now = std::chrono::steady_clock::now();
    if (now >= deadline) {
      ::close(descriptor);
      break;
    }
    const auto remaining =
        std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now);
    std::this_thread::sleep_for(
        std::min(remaining, std::chrono::milliseconds(kInstallLockRetryMs)));
  }
#endif
  if (error != nullptr) {
    *error = QStringLiteral(
                 "Another Chrome Control MCP install is in progress at %1. "
                 "Wait for it to finish and try again.")
                 .arg(QDir::toNativeSeparators(layout.root));
  }
  return lock;
}

bool pointCurrentAtVersion(const InstallLock &lock, const InstallLayout &layout,
                           const QString &version, QString *error) {
  if (layout.isEmpty()) {
    if (error != nullptr) {
      *error = QStringLiteral("No install root to point at");
    }
    return false;
  }
  if (!lock.guards(layout)) {
    if (error != nullptr) {
      *error = notLockedError("Repointing the current link");
    }
    return false;
  }
  const QString target = layout.versionDirectory(version);
  if (target.isEmpty()) {
    if (error != nullptr) {
      *error = QStringLiteral("Refusing to point the current link at an unsafe "
                              "version name: %1")
                   .arg(version);
    }
    return false;
  }
  const QFileInfo target_info(target);
#ifdef Q_OS_WIN
  const bool target_is_link =
      target_info.isSymLink() || target_info.isJunction();
#else
  const bool target_is_link = target_info.isSymLink();
#endif
  if (!target_info.isDir() || target_is_link) {
    if (error != nullptr) {
      *error = QStringLiteral("Version %1 is not installed at %2")
                   .arg(version, QDir::toNativeSeparators(target));
    }
    return false;
  }
  if (!currentIsReplaceable(layout, error)) {
    return false;
  }
  if (!QDir().mkpath(layout.root)) {
    if (error != nullptr) {
      *error = QStringLiteral("Could not create the install root at %1")
                   .arg(QDir::toNativeSeparators(layout.root));
    }
    return false;
  }

#ifdef Q_OS_WIN
  // Build the new junction beside the old one, park the previous link instead
  // of deleting it upfront, move the staged junction into place, and roll back
  // the parked link if the move fails. That keeps `current` reachable even if
  // MoveFileW fails transiently (e.g. due to antivirus scanning).
  const QString staged = layout.current + QStringLiteral(".swap");
  const QString parked = layout.current + QStringLiteral(".prev");
  const std::wstring staged_native =
      QDir::toNativeSeparators(staged).toStdWString();
  const std::wstring parked_native =
      QDir::toNativeSeparators(parked).toStdWString();
  const std::wstring link_native =
      QDir::toNativeSeparators(layout.current).toStdWString();

  RemoveDirectoryW(staged_native.c_str()); // A crash may have left one behind.
  if (!writeJunction(staged, target, error)) {
    return false;
  }

  const QFileInfo existing(layout.current);
  const bool had_existing =
      existing.isJunction() || existing.isSymLink() || existing.exists();
  if (had_existing) {
    removeReparseOrFileLink(parked_native);
    if (MoveFileW(link_native.c_str(), parked_native.c_str()) == 0) {
      if (error != nullptr) {
        *error = lastWindowsError(
            QStringLiteral("Parking the previous current link"));
      }
      RemoveDirectoryW(staged_native.c_str());
      return false;
    }
  }
  if (MoveFileW(staged_native.c_str(), link_native.c_str()) == 0) {
    const QString move_error =
        lastWindowsError(QStringLiteral("Moving the new current link into "
                                        "place; it is staged at %1")
                             .arg(QDir::toNativeSeparators(staged)));
    if (had_existing) {
      // Restore the previous link so the install remains usable.
      (void)MoveFileW(parked_native.c_str(), link_native.c_str());
    }
    if (error != nullptr) {
      *error = move_error;
    }
    return false;
  }
  if (had_existing) {
    (void)removeReparseOrFileLink(parked_native);
  }
  return true;
#else
  // POSIX can replace a symbolic link atomically: build the new one beside it
  // and rename over the old, so a reader sees either the previous version or
  // the new one and never a missing link.
  const QString staged = layout.current + QStringLiteral(".swap");
  const QByteArray staged_native = QFile::encodeName(staged);
  const QByteArray target_native = QFile::encodeName(target);
  const QByteArray current_native = QFile::encodeName(layout.current);
  ::unlink(staged_native.constData());
  if (::symlink(target_native.constData(), staged_native.constData()) != 0) {
    const int failure = errno;
    if (error != nullptr) {
      *error = QStringLiteral("Creating the current link failed: %1")
                   .arg(describeErrno(failure));
    }
    return false;
  }
  if (::rename(staged_native.constData(), current_native.constData()) != 0) {
    const int failure = errno;
    if (error != nullptr) {
      *error = QStringLiteral("Pointing the current link failed: %1")
                   .arg(describeErrno(failure));
    }
    ::unlink(staged_native.constData());
    return false;
  }
  return true;
#endif
}

int pruneInstalledVersions(const InstallLock &lock, const InstallLayout &layout,
                           const QString &keep_version, int keep_recent) {
  if (layout.isEmpty() || !lock.guards(layout)) {
    return 0;
  }
  QDir versions_directory(layout.versions);
  // Sweep leftover dot-prefixed scratch directories from prior interrupted
  // updates or prunes (while holding the install lock, no other update runs).
  const QStringList hidden_entries = versions_directory.entryList(
      QDir::Dirs | QDir::Hidden | QDir::NoDotAndDotDot | QDir::NoSymLinks,
      QDir::NoSort);
  for (const QString &entry : hidden_entries) {
    if (isScratchDirectoryName(entry)) {
      (void)QDir(versions_directory.filePath(entry)).removeRecursively();
    }
  }

  const QString active_version = currentVersion(layout);
  const auto matchesKept = [&](const QString &name) {
    return (!keep_version.isEmpty() &&
            name.compare(keep_version, pathCaseSensitivity()) == 0) ||
           (!active_version.isEmpty() &&
            name.compare(active_version, pathCaseSensitivity()) == 0);
  };
  QStringList candidates = installedVersions(layout);
  candidates.erase(
      std::remove_if(candidates.begin(), candidates.end(), matchesKept),
      candidates.end());
  const qsizetype keep =
      std::max(qsizetype{0}, static_cast<qsizetype>(keep_recent));
  if (candidates.size() <= keep) {
    return 0;
  }
  int removed = 0;
  for (qsizetype i = keep; i < candidates.size(); ++i) {
    const QString &name = candidates.at(i);
    // Renaming the directory first is the busy test. A directory holding a file
    // some process still has open cannot be renamed on Windows, so a version
    // still in use is skipped whole rather than half-deleted; on POSIX the
    // rename always succeeds and unlinking an open file is safe anyway.
    // The parked name starts with a dot so a prune that cannot finish leaves
    // behind something installedVersions will not mistake for a version.
    QString parked = QStringLiteral(".removing-") + name;
    if (QFileInfo::exists(versions_directory.filePath(parked))) {
      parked += QStringLiteral("-%1").arg(static_cast<qint64>(
          std::chrono::steady_clock::now().time_since_epoch().count()));
    }
    if (!versions_directory.rename(name, parked)) {
      continue;
    }
    if (QDir(versions_directory.filePath(parked)).removeRecursively()) {
      ++removed;
    }
  }
  return removed;
}

} // namespace chrome_control_mcp
