// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_bridge_security.h"

#include "chrome_control_mcp/error_out.h"
#include "chrome_control_mcp/native_ipc.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRandomGenerator>
#include <QStandardPaths>
#include <QStringList>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <vector>

#ifdef Q_OS_WIN
#include <sddl.h>
#else
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <system_error>
#include <unistd.h>
#endif

namespace chrome_control_mcp {

namespace {

constexpr int kNonceHexWidth = 16; // 64-bit nonce as zero-padded hex
constexpr int kHexBase = 16;

// Upper bound for a valid app_pid: the platform's native PID maximum (which
// also fits cleanly inside IEEE-754 double exact integers). Anything outside
// [1, kMaxPlatformPid] fails the record closed rather than wrapping when
// narrowed to DWORD or pid_t.
constexpr qint64 kMaxPlatformPid =
#ifdef Q_OS_WIN
    static_cast<qint64>(std::numeric_limits<DWORD>::max());
#else
    static_cast<qint64>(std::numeric_limits<pid_t>::max());
#endif
constexpr double kMaxAppPidDouble = static_cast<double>(kMaxPlatformPid);

// A well-formed rendezvous record (pipe_name, token, protocol, app_pid) is well
// under 1 KiB. Cap the read so a corrupt/oversized file cannot force an
// unbounded allocation before parse.
constexpr qint64 kMaxRendezvousRecordBytes = qint64{64} * 1024;

#ifdef Q_OS_WIN
QString lastError(const QString &api) {
  return QStringLiteral("%1 failed (GetLastError=%2)")
      .arg(api)
      .arg(GetLastError());
}
#endif

// Random 64-bit value as zero-padded hex, drawn from the OS CSPRNG.
QString randomHex64() {
  const quint64 value = QRandomGenerator::system()->generate64();
  return QStringLiteral("%1").arg(value, kNonceHexWidth, kHexBase,
                                  QLatin1Char('0'));
}

// The directory kBrowserBridgeRuntimeDirVariable names. Returns false when it
// is not set. When it is set but unusable, *path is empty and *error says why:
// it is used as given or not at all, because falling back to the shared
// location would pair this process with whichever browser answers there. It
// must be absolute -- Chrome starts the relay in a directory of its choosing.
bool runtimeDirectoryOverride(QString *path, QString *error) {
  const QString configured =
      qEnvironmentVariable(kBrowserBridgeRuntimeDirVariable);
  if (configured.isEmpty()) {
    return false;
  }
  if (QDir::isRelativePath(configured)) {
    path->clear();
    setError(error, QStringLiteral("%1 must be an absolute path, not \"%2\".")
                        .arg(QLatin1String(kBrowserBridgeRuntimeDirVariable),
                             configured));
    return true;
  }
  *path = QDir::cleanPath(configured);
  return true;
}

#ifndef Q_OS_WIN
QString errnoMessage(int err) {
  return QString::fromStdString(
      std::error_code(err, std::generic_category()).message());
}

QString bridgeRuntimeDirectory(QString *error) {
  QString configured;
  if (runtimeDirectoryOverride(&configured, error)) {
    return configured;
  }
  const QString suffix = QStringLiteral("ccmcp-%1").arg(geteuid());
  // Reserve room for "/bridge-<10-digit-pid>-<16-hex>.sock\0" (42 bytes) inside
  // sockaddr_un::sun_path (only 104 bytes on macOS).
  constexpr qsizetype kSocketFileReserve = 42;
  constexpr qsizetype kMaxDirBytes =
      static_cast<qsizetype>(sizeof(sockaddr_un::sun_path)) -
      kSocketFileReserve;
  const auto fits = [](const QString &dir) {
    return !dir.isEmpty() && QFile::encodeName(dir).size() <= kMaxDirBytes;
  };
  const QString base =
      QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation);
  if (!base.isEmpty()) {
    QString candidate = QDir::cleanPath(QDir(base).filePath(suffix));
    if (fits(candidate)) {
      return candidate;
    }
  }
  QString temp_candidate =
      QDir::cleanPath(QDir(QDir::tempPath()).filePath(suffix));
  if (fits(temp_candidate)) {
    return temp_candidate;
  }
  return QDir::cleanPath(QDir(QStringLiteral("/tmp")).filePath(suffix));
}

bool ensurePrivateDirectory(const QString &path, QString *error) {
  const QString clean = QDir::cleanPath(path);
  const QString parent = QFileInfo(clean).absolutePath();
  if (!parent.isEmpty() && parent != clean && !QDir().mkpath(parent)) {
    setError(
        error,
        QStringLiteral("Cannot create private runtime directory %1").arg(path));
    return false;
  }
  const QByteArray encoded = QFile::encodeName(clean);
  if (::mkdir(encoded.constData(), 0700) != 0 && errno != EEXIST) {
    setError(
        error,
        QStringLiteral("Cannot create private runtime directory %1").arg(path));
    return false;
  }
  // Open without following symlinks and verify ownership and mode on the
  // actual directory inode so a symlink or pre-created directory planted by
  // another user cannot capture our sockets or rendezvous tokens.
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg) -- POSIX open is variadic.
  const int dir_fd = ::open(encoded.constData(),
                            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  if (dir_fd < 0) {
    setError(
        error,
        QStringLiteral("Cannot open private runtime directory %1").arg(path));
    return false;
  }
  struct stat st{};
  if (::fstat(dir_fd, &st) != 0 || !S_ISDIR(st.st_mode)) {
    ::close(dir_fd);
    setError(error,
             QStringLiteral("Runtime path is not a private directory: %1")
                 .arg(path));
    return false;
  }
  if (st.st_uid != geteuid()) {
    ::close(dir_fd);
    setError(error,
             QStringLiteral("Runtime directory is not owned by this user: %1")
                 .arg(path));
    return false;
  }
  if ((st.st_mode & 0777) != 0700) {
    if (::fchmod(dir_fd, 0700) != 0 || ::fstat(dir_fd, &st) != 0 ||
        (st.st_mode & 0777) != 0700) {
      ::close(dir_fd);
      setError(error,
               QStringLiteral("Cannot secure private runtime directory %1")
                   .arg(path));
      return false;
    }
  }
  ::close(dir_fd);
  return true;
}
#endif

} // namespace

// Only the Windows branch writes through @p error; elsewhere it is unused, and
// misc-const-correctness would have the pointee const on that platform alone.
// NOLINTNEXTLINE(misc-const-correctness)
QString currentUserSidString(QString *error) {
#ifdef Q_OS_WIN
  HANDLE token = nullptr;
  if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token) == FALSE) {
    setError(error, lastError(QStringLiteral("OpenProcessToken")));
    return {};
  }
  DWORD needed = 0;
  if (GetTokenInformation(token, TokenUser, nullptr, 0, &needed) == FALSE &&
      (GetLastError() != ERROR_INSUFFICIENT_BUFFER || needed == 0)) {
    setError(error, lastError(QStringLiteral("GetTokenInformation")));
    CloseHandle(token);
    return {};
  }
  std::vector<std::uint64_t> buffer((needed + sizeof(std::uint64_t) - 1) /
                                    sizeof(std::uint64_t));
  QString result;
  if (GetTokenInformation(token, TokenUser, buffer.data(), needed, &needed) !=
      FALSE) {
    const auto *user = reinterpret_cast<const TOKEN_USER *>(buffer.data());
    LPWSTR sid_string = nullptr;
    if (ConvertSidToStringSidW(user->User.Sid, &sid_string) != FALSE) {
      result = QString::fromWCharArray(sid_string);
      LocalFree(sid_string);
    } else {
      setError(error, lastError(QStringLiteral("ConvertSidToStringSid")));
    }
  } else {
    setError(error, lastError(QStringLiteral("GetTokenInformation")));
  }
  CloseHandle(token);
  return result;
#else
  Q_UNUSED(error);
  return QString::number(geteuid());
#endif
}

QString browserBridgePipeName(QString *error) {
#ifdef Q_OS_WIN
  const QString sid = currentUserSidString(error);
  if (sid.isEmpty()) {
    return {};
  }
  DWORD session = 0;
  if (ProcessIdToSessionId(GetCurrentProcessId(), &session) == FALSE) {
    setError(error, lastError(QStringLiteral("ProcessIdToSessionId")));
    return {};
  }
  return QStringLiteral("\\\\.\\pipe\\ChromeControlMCP_BrowserBridge_%1_%2_%3")
      .arg(sid)
      .arg(session)
      .arg(randomHex64());
#else
  const QString directory = bridgeRuntimeDirectory(error);
  if (directory.isEmpty() || !ensurePrivateDirectory(directory, error)) {
    return {};
  }
  return QDir(directory).filePath(
      QStringLiteral("bridge-%1-%2.sock").arg(getpid()).arg(randomHex64()));
#endif
}

QString generateBridgeToken() {
  return randomHex64() + randomHex64(); // 128-bit
}

namespace {

// Records are named for the process that published them, so two servers never
// contend for one filename and neither has to overwrite the other to advertise.
constexpr char kRendezvousPrefix[] = "browser_bridge-";
constexpr char kRendezvousSuffix[] = ".json";

// The directory holding every rendezvous record and, off Windows, the sockets
// beside them. Empty on failure, with @p error set.
QString rendezvousDirectory(QString *error) {
#ifdef Q_OS_WIN
  QString configured;
  if (runtimeDirectoryOverride(&configured, error)) {
    // Used as given or not at all: falling back to the shared location would
    // pair this process with whichever browser answers there.
    return configured;
  }
  QString base = qEnvironmentVariable("LOCALAPPDATA");
  if (base.isEmpty()) {
    base =
        QStandardPaths::writableLocation(QStandardPaths::GenericConfigLocation);
  }
  if (base.isEmpty()) {
    setError(error, QStringLiteral("Cannot determine a per-user directory for "
                                   "bridge rendezvous records."));
    return {};
  }
  return QDir(base).filePath(QStringLiteral("ChromeControlMCP"));
#else
  return bridgeRuntimeDirectory(error);
#endif
}

} // namespace

QString browserBridgeRendezvousPath(QString *error) {
  const QString directory = rendezvousDirectory(error);
  if (directory.isEmpty()) {
    return {};
  }
  return QDir::cleanPath(
      QDir(directory).filePath(QString::fromLatin1(kRendezvousPrefix) +
                               QString::number(currentProcessId()) +
                               QString::fromLatin1(kRendezvousSuffix)));
}

QStringList browserBridgeRendezvousRecords(QString *error) {
  const QString directory = rendezvousDirectory(error);
  if (directory.isEmpty()) {
    return {};
  }
  return browserBridgeRendezvousRecordsIn(directory);
}

qint64 rendezvousRecordPid(const QString &path) {
  const QString name = QFileInfo(path).fileName();
  const QString prefix = QString::fromLatin1(kRendezvousPrefix);
  const QString suffix = QString::fromLatin1(kRendezvousSuffix);
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) {
    return 0;
  }
  const QString digits =
      name.mid(prefix.size(), name.size() - prefix.size() - suffix.size());
  if (digits.isEmpty() || digits.at(0) < QLatin1Char('1') ||
      digits.at(0) > QLatin1Char('9')) {
    return 0;
  }
  if (std::any_of(digits.cbegin(), digits.cend(), [](QChar ch) {
        return ch < QLatin1Char('0') || ch > QLatin1Char('9');
      })) {
    return 0;
  }
  bool ok = false;
  const qlonglong pid = digits.toLongLong(&ok);
  // A pid of 0 is the "not a record" answer, so a file literally named for pid
  // 0 -- or for something that is not a canonical positive PID -- reports 0.
  return ok && pid > 0 && pid <= kMaxPlatformPid ? static_cast<qint64>(pid) : 0;
}

QStringList browserBridgeRendezvousRecordsIn(const QString &directory) {
  if (directory.isEmpty()) {
    return {};
  }
  const QDir folder(directory);
  if (!folder.exists()) {
    return {}; // nothing published yet is not a failure
  }
  const QString pattern = QString::fromLatin1(kRendezvousPrefix) +
                          QStringLiteral("*") +
                          QString::fromLatin1(kRendezvousSuffix);
  QStringList paths;
  // Newest first. With one server there is one record; when there are several,
  // the most recently published is the one a relay with no other instruction
  // should reach for first.
  const QFileInfoList entries = folder.entryInfoList(
      {pattern}, QDir::Files | QDir::NoSymLinks, QDir::Time);
  paths.reserve(entries.size());
  for (const QFileInfo &entry : entries) {
    paths.append(QDir::cleanPath(entry.absoluteFilePath()));
  }
  return paths;
}

bool writeRendezvousRecord(const QString &path, const RendezvousRecord &record,
                           QString *error) {
  const QFileInfo info(path);
  const QString dir = info.absolutePath();
#ifdef Q_OS_WIN
  if (!QDir().mkpath(dir)) {
    setError(error, QStringLiteral("Cannot create directory %1").arg(dir));
    return false;
  }
#else
  if (!ensurePrivateDirectory(dir, error)) {
    return false;
  }
#endif
  const QJsonObject object{{QStringLiteral("pipe_name"), record.pipe_name},
                           {QStringLiteral("token"), record.token},
                           {QStringLiteral("protocol"), record.protocol},
                           {QStringLiteral("app_pid"), record.app_pid}};
  const QByteArray bytes = QJsonDocument(object).toJson(QJsonDocument::Compact);

  // Write to a sibling temp file whose name does not match
  // browser_bridge-*.json and atomically rename into place. On POSIX the file
  // is created with mode 0600 and O_NOFOLLOW from the start, eliminating both
  // the brief 0644 token window and partial-write races with concurrent
  // readers/sweepers.
  const QString temp_path =
      QDir(dir).filePath(QStringLiteral(".browser_bridge-%1-%2.tmp")
                             .arg(currentProcessId())
                             .arg(randomHex64()));
#ifdef Q_OS_WIN
  const std::wstring wide_temp =
      QDir::toNativeSeparators(temp_path).toStdWString();
  const std::wstring wide_target =
      QDir::toNativeSeparators(path).toStdWString();
  HANDLE handle = CreateFileW(wide_temp.c_str(), GENERIC_WRITE, 0, nullptr,
                              CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (handle == INVALID_HANDLE_VALUE) {
    setError(error, QStringLiteral("Cannot open %1 for writing: error %2")
                        .arg(path)
                        .arg(GetLastError()));
    return false;
  }
  qsizetype written_total = 0;
  bool write_ok = true;
  while (written_total < bytes.size()) {
    DWORD chunk_written = 0;
    const DWORD to_write = static_cast<DWORD>(bytes.size() - written_total);
    if (WriteFile(handle, bytes.constData() + written_total, to_write,
                  &chunk_written, nullptr) == FALSE ||
        chunk_written == 0) {
      write_ok = false;
      break;
    }
    written_total += static_cast<qsizetype>(chunk_written);
  }
  const DWORD write_err = write_ok ? 0 : GetLastError();
  CloseHandle(handle);
  if (!write_ok) {
    DeleteFileW(wide_temp.c_str());
    setError(
        error,
        QStringLiteral("Cannot write %1: error %2").arg(path).arg(write_err));
    return false;
  }
  if (MoveFileExW(wide_temp.c_str(), wide_target.c_str(),
                  MOVEFILE_REPLACE_EXISTING) == FALSE) {
    const DWORD move_err = GetLastError();
    DeleteFileW(wide_temp.c_str());
    setError(error,
             QStringLiteral("Cannot install rendezvous record %1: error %2")
                 .arg(path)
                 .arg(move_err));
    return false;
  }
  return true;
#else
  const QByteArray encoded_temp = QFile::encodeName(temp_path);
  const QByteArray encoded_target = QFile::encodeName(path);
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg) -- POSIX open is variadic.
  const int fd =
      ::open(encoded_temp.constData(),
             O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  if (fd < 0) {
    setError(error, QStringLiteral("Cannot open %1 for writing: %2")
                        .arg(path, errnoMessage(errno)));
    return false;
  }
  qsizetype written_total = 0;
  bool write_ok = true;
  while (written_total < bytes.size()) {
    const ssize_t n =
        ::write(fd, bytes.constData() + written_total,
                static_cast<size_t>(bytes.size() - written_total));
    if (n < 0) {
      if (errno == EINTR) {
        continue;
      }
      write_ok = false;
      break;
    }
    if (n == 0) {
      write_ok = false;
      break;
    }
    written_total += static_cast<qsizetype>(n);
  }
  const int write_errno = write_ok ? 0 : errno;
  if (::close(fd) != 0 && write_ok) {
    write_ok = false;
  }
  if (!write_ok) {
    ::unlink(encoded_temp.constData());
    setError(error, QStringLiteral("Cannot write %1: %2")
                        .arg(path, errnoMessage(write_errno != 0 ? write_errno
                                                                 : errno)));
    return false;
  }
  if (::rename(encoded_temp.constData(), encoded_target.constData()) != 0) {
    const int rename_errno = errno;
    ::unlink(encoded_temp.constData());
    setError(error, QStringLiteral("Cannot secure rendezvous record %1: %2")
                        .arg(path, errnoMessage(rename_errno)));
    return false;
  }
  return true;
#endif
}

bool readRendezvousRecord(const QString &path, RendezvousRecord *out,
                          QString *error) {
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly)) {
    setError(
        error,
        QStringLiteral("Cannot open %1: %2").arg(path, file.errorString()));
    return false;
  }
  // Bound the read: an over-cap file is a corrupt/hostile record, not our own
  // writer's output.
  const QByteArray raw = file.read(kMaxRendezvousRecordBytes + 1);
  if (raw.size() > kMaxRendezvousRecordBytes) {
    setError(error, QStringLiteral("Rendezvous record is too large."));
    return false;
  }
  QJsonParseError parse_error;
  const QJsonDocument doc = QJsonDocument::fromJson(raw, &parse_error);
  if (parse_error.error != QJsonParseError::NoError || !doc.isObject()) {
    setError(error, QStringLiteral("Malformed rendezvous record: %1")
                        .arg(parse_error.errorString()));
    return false;
  }
  const QJsonObject object = doc.object();
  out->pipe_name = object.value(QStringLiteral("pipe_name")).toString();
  out->token = object.value(QStringLiteral("token")).toString();
  out->protocol = object.value(QStringLiteral("protocol")).toInt();
  // app_pid must be a positive integer within the platform's native PID range:
  // casting a NaN/negative/overflow double straight to qint64 or narrowing to
  // DWORD/pid_t is UB or wraps to an unrelated PID.
  const QJsonValue pid_value = object.value(QStringLiteral("app_pid"));
  const double pid_raw = pid_value.toDouble(-1.0);
  if (!pid_value.isDouble() || !std::isfinite(pid_raw) || pid_raw < 1.0 ||
      pid_raw > kMaxAppPidDouble ||
      std::abs(pid_raw - std::trunc(pid_raw)) > 0.0) {
    setError(error,
             QStringLiteral("Rendezvous record has an invalid app_pid."));
    return false;
  }
  out->app_pid = static_cast<qint64>(pid_raw);
  return true;
}

#ifdef Q_OS_WIN
bool buildBridgePipeSecurity(SECURITY_ATTRIBUTES *attributes,
                             PSECURITY_DESCRIPTOR *descriptor, QString *error) {
  const QString sid = currentUserSidString(error);
  if (sid.isEmpty()) {
    return false;
  }
  // DACL: PROTECTED (no inherited ACEs), GENERIC_ALL to this user SID + SYSTEM
  // only. SACL: Medium mandatory-integrity label, NO_READ_UP | NO_WRITE_UP -- a
  // below-Medium process (e.g. a sandboxed browser renderer, the real
  // injection-to-local vector) cannot open the pipe for read OR write, so it
  // can neither drive it nor occupy the single instance. NR is essential: with
  // NW alone a low-IL subject could still open for read and wedge the sole pipe
  // instance (denial of service).
  const QString sddl =
      QStringLiteral("D:P(A;;GA;;;%1)(A;;GA;;;SY)S:(ML;;NRNW;;;ME)").arg(sid);
  PSECURITY_DESCRIPTOR sd = nullptr;
  if (ConvertStringSecurityDescriptorToSecurityDescriptorW(
          reinterpret_cast<LPCWSTR>(sddl.utf16()), SDDL_REVISION_1, &sd,
          nullptr) == FALSE) {
    setError(error,
             lastError(QStringLiteral(
                 "ConvertStringSecurityDescriptorToSecurityDescriptor")));
    return false;
  }
  attributes->nLength = sizeof(*attributes);
  attributes->bInheritHandle = FALSE;
  attributes->lpSecurityDescriptor = sd;
  *descriptor = sd;
  return true;
}
#endif

QString bridgeImageMismatchText(const QString &server_image, qint64 server_pid,
                                const QString &own_image) {
  if (server_image.isEmpty()) {
    return QStringLiteral("The bridge is served by process %1, which this "
                          "relay cannot read (it may have exited).")
        .arg(server_pid);
  }
  return QStringLiteral(
             "The bridge is served by %1, but this relay is %2. Chrome starts "
             "the executable named in its native-messaging registration, so "
             "re-register from the server you are running: call "
             "browser_extension_install on it.")
      .arg(server_image, own_image);
}

} // namespace chrome_control_mcp
