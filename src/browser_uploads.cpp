// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_uploads.h"

#include "chrome_control_mcp/error_out.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QMimeDatabase>
#include <QMimeType>

#include <algorithm>
#include <limits>
#include <mutex>
#include <vector>

#ifdef Q_OS_WIN
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <system_error>
#include <unistd.h>
#ifdef Q_OS_MACOS
#include <sys/param.h>
#endif
#endif

namespace chrome_control_mcp::browser {

#ifndef Q_OS_WIN
namespace {
QString errnoMessage(int err) {
  return QString::fromStdString(
      std::error_code(err, std::generic_category()).message());
}
} // namespace
#endif

struct UploadHandle {
#ifdef Q_OS_WIN
  HANDLE handle{INVALID_HANDLE_VALUE};
  std::mutex mutex;

  explicit UploadHandle(HANDLE h) : handle(h) {}
  ~UploadHandle() {
    if (handle != INVALID_HANDLE_VALUE && handle != nullptr) {
      CloseHandle(handle);
    }
  }
#else
  int fd{-1};

  explicit UploadHandle(int descriptor) : fd(descriptor) {}
  ~UploadHandle() {
    if (fd >= 0) {
      ::close(fd);
    }
  }
#endif

  UploadHandle(const UploadHandle &) = delete;
  UploadHandle &operator=(const UploadHandle &) = delete;
  UploadHandle(UploadHandle &&) = delete;
  UploadHandle &operator=(UploadHandle &&) = delete;

  bool readAt(qint64 offset, qint64 max_bytes, QByteArray *out,
              const QString &name, QString *error) {
    out->clear();
    if (max_bytes <= 0) {
      return true;
    }
    if (max_bytes > std::numeric_limits<int>::max()) {
      setError(error,
               QStringLiteral("Cannot read %1: chunk too large.").arg(name));
      return false;
    }
    QByteArray buffer(static_cast<qsizetype>(max_bytes), Qt::Uninitialized);
    qint64 total = 0;
#ifdef Q_OS_WIN
    const std::lock_guard<std::mutex> lock(mutex);
    LARGE_INTEGER pos{};
    pos.QuadPart = offset;
    if (SetFilePointerEx(handle, pos, nullptr, FILE_BEGIN) == FALSE) {
      setError(error, QStringLiteral("Cannot read %1: seek failed (err=%2)")
                          .arg(name)
                          .arg(GetLastError()));
      return false;
    }
    while (total < max_bytes) {
      DWORD got = 0;
      const DWORD chunk = static_cast<DWORD>(max_bytes - total);
      if (ReadFile(handle, buffer.data() + total, chunk, &got, nullptr) ==
          FALSE) {
        const DWORD err = GetLastError();
        if (err == ERROR_HANDLE_EOF) {
          break;
        }
        setError(error, QStringLiteral("Cannot read %1: read failed (err=%2)")
                            .arg(name)
                            .arg(err));
        return false;
      }
      if (got == 0) {
        break;
      }
      total += static_cast<qint64>(got);
    }
#else
    while (total < max_bytes) {
      const ssize_t got = ::pread(fd, buffer.data() + total,
                                  static_cast<size_t>(max_bytes - total),
                                  static_cast<off_t>(offset + total));
      if (got < 0) {
        if (errno == EINTR) {
          continue;
        }
        setError(error, QStringLiteral("Cannot read %1: %2")
                            .arg(name, errnoMessage(errno)));
        return false;
      }
      if (got == 0) {
        break;
      }
      total += static_cast<qint64>(got);
    }
#endif
    buffer.truncate(static_cast<qsizetype>(total));
    *out = std::move(buffer);
    return true;
  }
};

namespace {

// The separator an operator writes between roots: what the platform already
// uses for lists of paths, so the variable reads like PATH does.
constexpr QChar rootsSeparator() {
#ifdef Q_OS_WIN
  return QLatin1Char(';');
#else
  return QLatin1Char(':');
#endif
}

#ifdef Q_OS_WIN
QString physicalPathOfHandle(HANDLE handle) {
  const DWORD needed = GetFinalPathNameByHandleW(
      handle, nullptr, 0, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  if (needed == 0) {
    return {};
  }
  std::vector<wchar_t> buffer(needed);
  const DWORD written = GetFinalPathNameByHandleW(
      handle, buffer.data(), needed, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  if (written == 0 || written >= needed) {
    return {};
  }
  QString path =
      QString::fromWCharArray(buffer.data(), static_cast<int>(written));
  if (path.startsWith(QLatin1String("\\\\?\\UNC\\"), Qt::CaseInsensitive)) {
    path = QStringLiteral("//") + path.mid(8);
  } else if (path.startsWith(QLatin1String("\\\\?\\"))) {
    path = path.mid(4);
  }
  return QDir::cleanPath(QDir::fromNativeSeparators(path));
}

// Resolve every symlink AND NTFS directory junction along @p path via the OS
// kernel. QFileInfo::canonicalFilePath() does not follow NTFS junctions, so a
// junction inside an allowed upload root would otherwise escape confinement.
QString canonicalUploadPath(const QString &path) {
  const std::wstring wide = QDir::toNativeSeparators(path).toStdWString();
  HANDLE handle = CreateFileW(
      wide.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
  if (handle == INVALID_HANDLE_VALUE) {
    return {};
  }
  const QString resolved = physicalPathOfHandle(handle);
  CloseHandle(handle);
  return resolved;
}
#else
QString canonicalUploadPath(const QString &path) {
  return QFileInfo(path).canonicalFilePath();
}

QString canonicalPathOfDescriptor(int fd, const QString &fallback_path,
                                  const struct stat &opened_stat) {
  QString candidate;
#ifdef Q_OS_LINUX
  const QString proc_link = QStringLiteral("/proc/self/fd/%1").arg(fd);
  const QString target = QFileInfo(proc_link).symLinkTarget();
  if (!target.isEmpty() && !target.endsWith(QLatin1String(" (deleted)"))) {
    candidate = QFileInfo(target).canonicalFilePath();
  }
#elif defined(Q_OS_MACOS)
  char path_buf[MAXPATHLEN] = {0};
  // NOLINTNEXTLINE(cppcoreguidelines-pro-type-vararg) -- POSIX fcntl is
  // variadic.
  if (::fcntl(fd, F_GETPATH, path_buf) == 0 && path_buf[0] != '\0') {
    candidate = QFileInfo(QFile::decodeName(path_buf)).canonicalFilePath();
  }
#endif
  if (candidate.isEmpty()) {
    candidate = QFileInfo(fallback_path).canonicalFilePath();
  }
  if (candidate.isEmpty()) {
    return {};
  }
  struct stat path_stat{};
  if (::stat(QFile::encodeName(candidate).constData(), &path_stat) != 0 ||
      path_stat.st_dev != opened_stat.st_dev ||
      path_stat.st_ino != opened_stat.st_ino) {
    return {};
  }
  return candidate;
}
#endif

// A directory prefix test that cannot be fooled by a name that merely starts
// with the root's characters: "C:/work-secrets" is not inside "C:/work".
bool insideRoot(const QString &canonical_path, const QString &root) {
  const QString canonical_root = canonicalUploadPath(root);
  if (canonical_root.isEmpty()) {
    return false; // a root that does not exist admits nothing
  }
  const QString resolved_target = canonicalUploadPath(canonical_path);
  const QString target =
      resolved_target.isEmpty()
          ? QDir::cleanPath(QDir::fromNativeSeparators(canonical_path))
          : resolved_target;
  const Qt::CaseSensitivity sensitivity =
#ifdef Q_OS_WIN
      Qt::CaseInsensitive;
#else
      Qt::CaseSensitive;
#endif
  if (target.compare(canonical_root, sensitivity) == 0) {
    return true;
  }
  QString prefix = canonical_root;
  if (!prefix.endsWith(QLatin1Char('/'))) {
    prefix.append(QLatin1Char('/'));
  }
  return target.startsWith(prefix, sensitivity);
}

// Open one regular file, pin its OS handle to prevent TOCTOU swaps, verify
// confinement inside CHROME_CONTROL_MCP_UPLOAD_ROOTS, and enforce size bounds.
bool planSingleUploadFile(const QString &path, const QString &name,
                          const QString &rel_path, const QString &roots,
                          qint64 max_bytes, const QString &over_cap,
                          const QString &tool, UploadSource *out,
                          QString *error) {
  QString canonical;
  qint64 size = 0;
  std::shared_ptr<UploadHandle> handle;
#ifdef Q_OS_WIN
  const std::wstring wide = QDir::toNativeSeparators(path).toStdWString();
  HANDLE raw_handle =
      CreateFileW(wide.c_str(), GENERIC_READ,
                  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                  nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (raw_handle == INVALID_HANDLE_VALUE) {
    *error = QStringLiteral("Cannot read %1: error %2")
                 .arg(path)
                 .arg(GetLastError());
    return false;
  }
  handle = std::make_shared<UploadHandle>(raw_handle);
  BY_HANDLE_FILE_INFORMATION file_info{};
  LARGE_INTEGER file_size{};
  if (GetFileType(raw_handle) != FILE_TYPE_DISK ||
      GetFileInformationByHandle(raw_handle, &file_info) == FALSE ||
      (file_info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0 ||
      GetFileSizeEx(raw_handle, &file_size) == FALSE ||
      file_size.QuadPart < 0) {
    *error = QStringLiteral("No such file: %1").arg(path);
    return false;
  }
  canonical = physicalPathOfHandle(raw_handle);
  if (canonical.isEmpty()) {
    *error = QStringLiteral("No such file: %1").arg(path);
    return false;
  }
  size = static_cast<qint64>(file_size.QuadPart);
#else
  const QByteArray encoded = QFile::encodeName(path);
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg) -- POSIX open is variadic.
  int fd = ::open(encoded.constData(), O_RDONLY | O_CLOEXEC | O_NONBLOCK);
  while (fd < 0 && errno == EINTR) {
    fd = ::open(encoded.constData(), O_RDONLY | O_CLOEXEC | O_NONBLOCK);
  }
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  if (fd < 0) {
    *error =
        QStringLiteral("Cannot read %1: %2").arg(path, errnoMessage(errno));
    return false;
  }
  handle = std::make_shared<UploadHandle>(fd);
  struct stat st{};
  if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0) {
    *error = QStringLiteral("No such file: %1").arg(path);
    return false;
  }
  canonical = canonicalPathOfDescriptor(fd, path, st);
  if (canonical.isEmpty()) {
    *error = QStringLiteral("No such file: %1").arg(path);
    return false;
  }
  size = static_cast<qint64>(st.st_size);
#endif
  if (!uploadPathAllowed(canonical, roots)) {
    *error = QStringLiteral(
                 "That file is outside CHROME_CONTROL_MCP_UPLOAD_ROOTS: %1")
                 .arg(canonical);
    return false;
  }
  if (size > max_bytes) {
    *error = QStringLiteral("%1 is %2 bytes; %3 carries at most %4.%5")
                 .arg(canonical)
                 .arg(size)
                 .arg(tool)
                 .arg(max_bytes)
                 .arg(over_cap.isEmpty() ? QString()
                                         : QStringLiteral(" ") + over_cap);
    return false;
  }
  *out = {.path = canonical,
          .name = name,
          .rel_path = rel_path,
          .mime = uploadMimeForName(name),
          .size = size,
          .handle = std::move(handle)};
  return true;
}

constexpr int kMaxFolderUploadDepth = 16;

struct DirWalkFrame {
  QString path;
  QString rel_prefix;
  int depth{0};
};

// Expand one directory iteratively (no recursion, no symlink/junction escape)
// into verified UploadSource entries preserving webkitRelativePath relative to
// the chosen directory name.
bool expandUploadDirectory(const QString &root_dir_path,
                           const QString &root_rel_prefix, const QString &roots,
                           qint64 max_bytes, const QString &over_cap,
                           const QString &tool, QVector<UploadSource> *out,
                           QString *error) {
  QVector<DirWalkFrame> stack;
  stack.append({root_dir_path, root_rel_prefix, 0});
  while (!stack.isEmpty()) {
    const DirWalkFrame current = stack.takeLast();
    if (current.depth > kMaxFolderUploadDepth) {
      *error =
          QStringLiteral("%1 folder nesting exceeds maximum depth of %2: %3")
              .arg(tool)
              .arg(kMaxFolderUploadDepth)
              .arg(current.path);
      return false;
    }
    const QString canonical_dir = canonicalUploadPath(current.path);
    if (canonical_dir.isEmpty()) {
      *error = QStringLiteral("No such folder: %1").arg(current.path);
      return false;
    }
    if (QDir(canonical_dir).isRoot()) {
      *error = QStringLiteral("%1 refuses to upload a filesystem root: %2")
                   .arg(tool, canonical_dir);
      return false;
    }
    if (!uploadPathAllowed(canonical_dir, roots)) {
      *error = QStringLiteral(
                   "That folder is outside CHROME_CONTROL_MCP_UPLOAD_ROOTS: %1")
                   .arg(canonical_dir);
      return false;
    }
    const QDir dir(canonical_dir);
    const QFileInfoList entries = dir.entryInfoList(
        QDir::Files | QDir::Dirs | QDir::NoDotAndDotDot | QDir::NoSymLinks,
        QDir::Name);
    QVector<DirWalkFrame> subdirs;
    for (const QFileInfo &entry : entries) {
      if (entry.isSymLink()) {
        continue;
      }
      const QString entry_name = entry.fileName();
      const QString child_rel =
          current.rel_prefix + QLatin1Char('/') + entry_name;
      if (entry.isDir()) {
        // Confirm canonical child dir is actually inside the walked root
        // (guards against NTFS directory junctions that Qt does not flag as
        // symlinks).
        const QString canonical_path = canonicalUploadPath(entry.filePath());
        const QString &root = canonical_dir;
        if (canonical_path.isEmpty() || !insideRoot(canonical_path, root)) {
          continue;
        }
        subdirs.append({canonical_path, child_rel, current.depth + 1});
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (out->size() >= kMaxFolderUploadFiles) {
        *error = QStringLiteral("%1 folder upload carries at most %2 files.")
                     .arg(tool)
                     .arg(kMaxFolderUploadFiles);
        return false;
      }
      UploadSource source;
      if (!planSingleUploadFile(entry.filePath(), entry_name, child_rel, roots,
                                max_bytes, over_cap, tool, &source, error)) {
        return false;
      }
      out->append(std::move(source));
    }
    // Push subdirectories in reverse so LIFO traversal visits them in sorted
    // name order, matching recursive pre-order enumeration.
    for (qsizetype i = subdirs.size() - 1; i >= 0; --i) {
      stack.append(std::move(subdirs[i]));
    }
  }
  return true;
}

} // namespace

bool uploadPathAllowed(const QString &canonical_path, const QString &roots) {
  const QString trimmed = roots.trimmed();
  if (trimmed.isEmpty()) {
    return true; // no restriction configured
  }
  const QStringList entries =
      trimmed.split(rootsSeparator(), Qt::SkipEmptyParts);
  return std::ranges::any_of(entries, [&canonical_path](const QString &entry) {
    const QString root = entry.trimmed();
    return !root.isEmpty() && insideRoot(canonical_path, root);
  });
}

QString uploadMimeForName(const QString &name) {
  static const QMimeDatabase database;
  const QMimeType type =
      database.mimeTypeForFile(name, QMimeDatabase::MatchExtension);
  if (!type.isValid() || type.isDefault()) {
    return QString();
  }
  return type.name();
}

UploadCap uploadCapFromValue(const QString &value) {
  UploadCap cap;
  const QString trimmed = value.trimmed();
  if (trimmed.isEmpty()) {
    return cap; // unset: the default
  }
  bool whole = false;
  const int mib = trimmed.toInt(&whole);
  if (whole && mib >= 1 && mib <= kMaxUploadCapMiB) {
    cap.bytes = static_cast<qint64>(mib) * 1024 * 1024;
    return cap;
  }
  // Not understood: the bound from before the cap existed, never a larger one
  // or none, and the refusal says why.
  cap.bytes = kMaxUploadFileBytes;
  cap.problem =
      QStringLiteral("CHROME_CONTROL_MCP_UPLOAD_MAX_MB is \"%1\", which is not "
                     "a whole number of MiB from 1 to %2, so the 16 MiB bound "
                     "applies")
          .arg(trimmed.left(32))
          .arg(kMaxUploadCapMiB);
  return cap;
}

UploadPlan planUploadFiles(const QStringList &paths, const QString &roots,
                           qint64 max_bytes, const QString &over_cap,
                           const QString &tool) {
  UploadPlan plan;
  if (paths.isEmpty()) {
    plan.error = QStringLiteral("%1 needs at least one path.").arg(tool);
    return plan;
  }
  if (paths.size() > kMaxUploadFiles) {
    plan.error = QStringLiteral("%1 takes at most %2 files.")
                     .arg(tool)
                     .arg(kMaxUploadFiles);
    return plan;
  }
  const bool allow_dirs = tool == QLatin1String("browser_upload");
  for (const QString &raw : paths) {
    const QString path = raw.trimmed();
    const QFileInfo info(path);
    // Absolute only: a relative path would resolve against whatever directory
    // this server happens to run in, which the caller cannot see and did not
    // choose.
    if (!info.isAbsolute()) {
      plan.error =
          QStringLiteral("%1 needs an absolute path: %2").arg(tool, path);
      return plan;
    }
    if (allow_dirs && info.exists() && info.isDir()) {
      const QString root_name =
          info.fileName().isEmpty() ? QDir(path).dirName() : info.fileName();
      const qsizetype before = plan.files.size();
      if (!expandUploadDirectory(path, root_name, roots, max_bytes, over_cap,
                                 tool, &plan.files, &plan.error)) {
        return plan;
      }
      if (plan.files.size() == before) {
        plan.error =
            QStringLiteral("Folder has no files to upload: %1").arg(path);
        return plan;
      }
      continue;
    }
    if (!info.exists() || !info.isFile()) {
      plan.error = QStringLiteral("No such file: %1").arg(path);
      return plan;
    }
    UploadSource source;
    if (!planSingleUploadFile(path, info.fileName(), QString(), roots,
                              max_bytes, over_cap, tool, &source,
                              &plan.error)) {
      return plan;
    }
    plan.files.append(std::move(source));
  }
  plan.ok = true;
  return plan;
}

UploadPieceReader::UploadPieceReader(const UploadSource &source)
    : handle_(source.handle), file_(source.path), name_(source.name),
      size_(source.size),
      total_(static_cast<int>(std::max<qint64>(
          1, (source.size + kUploadPieceBytes - 1) / kUploadPieceBytes))) {}

bool UploadPieceReader::next(QString *base64, QString *error) {
  if (base64 == nullptr) {
    setError(error, QStringLiteral("Upload output buffer is null."));
    return false;
  }
  if (sent_ >= total_) {
    setError(error, QStringLiteral("%1 has no more pieces.").arg(name_));
    return false;
  }
  const qint64 want = std::min(kUploadPieceBytes, size_ - read_);
  const bool last = sent_ + 1 == total_;
  // On the last piece, ask for one extra byte: getting it means the file grew
  // past the size that was checked, and getting fewer than `want` means it
  // shrank. Either way this is no longer the file that was checked.
  const qint64 probe = last ? want + 1 : want;
  QByteArray piece;
  if (handle_) {
    if (!handle_->readAt(read_, probe, &piece, name_, error)) {
      return false;
    }
  } else {
    if (!file_.isOpen() && !file_.open(QIODevice::ReadOnly)) {
      setError(
          error,
          QStringLiteral("Cannot read %1: %2").arg(name_, file_.errorString()));
      return false;
    }
    if (!file_.seek(read_)) {
      setError(
          error,
          QStringLiteral("Cannot read %1: %2").arg(name_, file_.errorString()));
      return false;
    }
    piece = file_.read(probe);
  }
  if (piece.size() != want) {
    setError(error,
             QStringLiteral("%1 changed while it was being sent; nothing was "
                            "assigned.")
                 .arg(name_));
    return false;
  }
  read_ += piece.size();
  ++sent_;
  *base64 = QString::fromLatin1(piece.toBase64());
  return true;
}

UploadBatch readUploadFiles(const QStringList &paths, const QString &roots,
                            const QString &tool, qint64 max_bytes,
                            const QString &over_cap) {
  UploadBatch batch;
  const UploadPlan plan =
      planUploadFiles(paths, roots, max_bytes, over_cap, tool);
  if (!plan.ok) {
    batch.error = plan.error;
    return batch;
  }
  for (const UploadSource &source : plan.files) {
    UploadPieceReader reader(source);
    UploadFile upload;
    upload.name = source.name;
    upload.rel_path = source.rel_path;
    upload.mime = source.mime;
    upload.size = source.size;
    upload.chunks.reserve(reader.total());
    for (int i = 0; i < reader.total(); ++i) {
      QString chunk;
      if (!reader.next(&chunk, &batch.error)) {
        return batch;
      }
      upload.chunks.append(std::move(chunk));
    }
    batch.files.append(std::move(upload));
  }
  batch.ok = true;
  return batch;
}

} // namespace chrome_control_mcp::browser
