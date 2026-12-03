// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/updater.h"

#include "chrome_control_mcp/browser_extension_installer.h"
#include "chrome_control_mcp/error_out.h"

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QProcess>
#include <QRegularExpression>
#include <QSslConfiguration>
#include <QStandardPaths>
#include <QStringList>
#include <QTimer>
#include <QVersionNumber>

#ifndef Q_OS_WIN
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <chrono>
#include <memory>
#include <utility>

#ifndef CHROME_CONTROL_MCP_VERSION
#define CHROME_CONTROL_MCP_VERSION "0.0.0"
#endif

namespace chrome_control_mcp {
namespace {

constexpr char kDefaultApiBase[] = "https://api.github.com";
constexpr char kDefaultRepository[] = "RandyNorthrup/chrome-control-mcp";
constexpr char kChecksumsAssetName[] = "SHA256SUMS.txt";

// Separate bounds per payload class: release JSON and SHA256SUMS are tiny text
// responses held in RAM, whereas release archives stream to disk.
constexpr qint64 kMaxReleaseJsonBytes = qint64{1} * 1024 * 1024;
constexpr qint64 kMaxChecksumsBytes = qint64{64} * 1024;
constexpr qint64 kMaxDownloadBytes = qint64{256} * 1024 * 1024;
constexpr int kMaxRedirects = 5;

// Archive extraction shells out to the system tar, which reads both the zip
// this project ships on Windows and the gzipped tar it ships elsewhere. Give it
// a bound: a hostile archive must not be able to hold the server open forever.
constexpr int kExtractTimeoutMs = 180000;
constexpr int kMaxArchiveEntries = 5000;

struct StagingCleanup {
  QString path;
  ~StagingCleanup() {
    if (!path.isEmpty()) {
      (void)QDir(path).removeRecursively();
    }
  }
  StagingCleanup(const StagingCleanup &) = delete;
  StagingCleanup &operator=(const StagingCleanup &) = delete;
  StagingCleanup(StagingCleanup &&) = delete;
  StagingCleanup &operator=(StagingCleanup &&) = delete;
  explicit StagingCleanup(QString p) : path(std::move(p)) {}
};

Qt::CaseSensitivity pathCase() {
#ifdef Q_OS_WIN
  return Qt::CaseInsensitive;
#else
  return Qt::CaseSensitive;
#endif
}

bool isSameOrSubpath(const QString &candidate, const QString &root) {
  const QString clean_candidate = QDir::cleanPath(candidate);
  const QString clean_root = QDir::cleanPath(root);
  if (clean_candidate.compare(clean_root, pathCase()) == 0) {
    return true;
  }
  const QString prefix = clean_root.endsWith(QLatin1Char('/'))
                             ? clean_root
                             : clean_root + QLatin1Char('/');
  return clean_candidate.startsWith(prefix, pathCase());
}

bool isValidRepositorySlug(const QString &repo) {
  static const QRegularExpression kRepoPattern(
      QStringLiteral("^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$"));
  return kRepoPattern.match(repo).hasMatch();
}

bool isSafeHttpsUrl(const QUrl &url) {
  return url.isValid() && url.scheme() == QLatin1String("https") &&
         !url.host().isEmpty() && url.userInfo().isEmpty();
}

QString platformPackageName() {
#if defined(Q_OS_WIN) && (defined(_M_X64) || defined(__x86_64__))
  return QStringLiteral("windows-x64");
#elif defined(Q_OS_MACOS)
#if defined(__aarch64__) || defined(_M_ARM64)
  return QStringLiteral("macos-arm64");
#elif defined(__x86_64__) || defined(_M_X64)
  return QStringLiteral("macos-x64");
#else
  return {};
#endif
#elif defined(Q_OS_LINUX) && defined(__x86_64__)
  return QStringLiteral("linux-x64");
#else
  return {};
#endif
}

QString platformArchiveSuffix() {
#if defined(Q_OS_WIN)
  return QStringLiteral(".zip");
#else
  return QStringLiteral(".tar.gz");
#endif
}

QString userAgent() {
  return QStringLiteral("chrome-control-mcp/%1")
      .arg(QString::fromLatin1(CHROME_CONTROL_MCP_VERSION));
}

QString versionFromTag(const QString &tag) {
  return tag.startsWith(QLatin1Char('v')) ? tag.mid(1) : tag;
}

UpdateApplyResult applyFailure(const QString &error) {
  UpdateApplyResult result;
  result.ok = false;
  result.error = error;
  return result;
}

UpdateCheckResult checkFailure(const UpdaterConfig &config,
                               const QString &error) {
  UpdateCheckResult result;
  result.ok = false;
  result.error = error;
  result.current_version = config.current_version;
  return result;
}

// One bounded HTTPS GET, run to completion on a local event loop because the
// MCP server itself is synchronous and has no loop of its own.
//
// @param sink when non-null, response bytes are streamed to it rather than
//        collected, so a release archive never has to be held in memory.
// @param hasher when non-null, receives every chunk as it streams in.
bool fetchUrl(QNetworkAccessManager &manager, const QUrl &url,
              const UpdaterConfig &config, const QByteArray &accept,
              qint64 max_bytes, QIODevice *sink, QByteArray *collected,
              QCryptographicHash *hasher, QString *error) {
  if (!isSafeHttpsUrl(url)) {
    // Plain HTTP, empty host, or embedded credentials would let an attacker
    // choose which build gets installed or redirect credentials.
    setError(error, QStringLiteral("Refusing an unsafe release URL: %1")
                        .arg(url.toString()));
    return false;
  }
  if (collected != nullptr) {
    collected->clear();
  }

  QNetworkRequest request(url);
  request.setHeader(QNetworkRequest::UserAgentHeader, userAgent());
  request.setRawHeader("Accept", accept);
  // Release assets answer with a redirect to a storage host. Following only
  // no-less-safe redirects keeps every hop on HTTPS, with a bounded hop count.
  request.setAttribute(QNetworkRequest::RedirectPolicyAttribute,
                       QNetworkRequest::NoLessSafeRedirectPolicy);
  request.setMaximumRedirectsAllowed(kMaxRedirects);
  QSslConfiguration ssl = QSslConfiguration::defaultConfiguration();
  ssl.setProtocol(QSsl::TlsV1_2OrLater);
  request.setSslConfiguration(ssl);

  std::unique_ptr<QNetworkReply> reply(manager.get(request));
  QEventLoop loop;
  QTimer timer;
  timer.setSingleShot(true);
  QElapsedTimer total_elapsed;
  total_elapsed.start();
  const qint64 hard_deadline_ms =
      std::max<qint64>(static_cast<qint64>(config.timeout_ms) * 5, 300000);

  bool timed_out = false;
  bool too_large = false;
  bool write_failed = false;
  bool bad_redirect = false;
  qint64 received = 0;

  const auto drain = [&]() {
    if (too_large || write_failed || timed_out || bad_redirect) {
      return;
    }
    const QVariant content_length =
        reply->header(QNetworkRequest::ContentLengthHeader);
    if (content_length.isValid() && content_length.toLongLong() > max_bytes) {
      too_large = true;
      reply->abort();
      return;
    }
    const QByteArray chunk = reply->readAll();
    if (chunk.isEmpty()) {
      return;
    }
    received += chunk.size();
    if (received > max_bytes) {
      too_large = true;
      reply->abort();
      return;
    }
    if (hasher != nullptr) {
      hasher->addData(chunk);
    }
    if (sink != nullptr) {
      // A short write means the disk refused the bytes. Without this the
      // download runs to completion and fails its checksum, reporting a
      // corrupt release when the real answer is that it could not be stored.
      if (sink->write(chunk) != chunk.size()) {
        write_failed = true;
        reply->abort();
        return;
      }
    } else if (collected != nullptr) {
      collected->append(chunk);
    }
    if (total_elapsed.elapsed() >= hard_deadline_ms) {
      timed_out = true;
      reply->abort();
      return;
    }
    // Progress is proof of life up to the overall hard transfer ceiling.
    const qint64 remaining = hard_deadline_ms - total_elapsed.elapsed();
    timer.start(static_cast<int>(
        std::min<qint64>(config.timeout_ms, std::max<qint64>(1, remaining))));
  };

  QObject::connect(&timer, &QTimer::timeout, reply.get(),
                   [&timed_out, raw = reply.get()]() {
                     timed_out = true;
                     raw->abort();
                   });
  QObject::connect(reply.get(), &QNetworkReply::redirected, reply.get(),
                   [&bad_redirect, raw = reply.get()](const QUrl &target) {
                     if (!isSafeHttpsUrl(target)) {
                       bad_redirect = true;
                       raw->abort();
                     }
                   });
  QObject::connect(reply.get(), &QNetworkReply::readyRead, reply.get(), drain);
  QObject::connect(reply.get(), &QNetworkReply::finished, &loop,
                   &QEventLoop::quit);

  timer.start(config.timeout_ms);
  if (!reply->isFinished()) {
    loop.exec();
  }
  timer.stop();
  drain();

  const QNetworkReply::NetworkError network_error = reply->error();
  const int status =
      reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
  const QString network_message = reply->errorString();
  reply.reset();

  if (bad_redirect) {
    setError(error, QStringLiteral("Release request redirected to an unsafe "
                                   "URL: %1")
                        .arg(url.toString()));
    return false;
  }
  if (write_failed) {
    setError(error, QStringLiteral("Could not write the release to disk; it "
                                   "may be full. The download was stopped."));
    return false;
  }
  if (too_large) {
    setError(error, QStringLiteral("Release download exceeded %1 bytes and was "
                                   "stopped")
                        .arg(max_bytes));
    return false;
  }
  if (timed_out) {
    setError(error, QStringLiteral("Release request timed out after %1 ms: %2")
                        .arg(config.timeout_ms)
                        .arg(url.toString()));
    return false;
  }
  if (network_error != QNetworkReply::NoError) {
    setError(error, QStringLiteral("Release request failed (%1): %2")
                        .arg(network_message, url.toString()));
    return false;
  }
  if (status < 200 || status >= 300) {
    setError(error, QStringLiteral("Release host answered HTTP %1 for %2")
                        .arg(status)
                        .arg(url.toString()));
    return false;
  }
  return true;
}

bool fetchBytes(QNetworkAccessManager &manager, const QUrl &url,
                const UpdaterConfig &config, const QByteArray &accept,
                qint64 max_bytes, QByteArray *out, QString *error) {
  return fetchUrl(manager, url, config, accept, max_bytes, nullptr, out,
                  nullptr, error);
}

bool fetchToFileAndHash(QNetworkAccessManager &manager, const QUrl &url,
                        const UpdaterConfig &config, const QString &path,
                        QString *sha256_out, QString *error) {
  QFile file(path);
  if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
    setError(error, QStringLiteral("Could not write the download to %1")
                        .arg(QDir::toNativeSeparators(path)));
    return false;
  }
  QCryptographicHash hasher(QCryptographicHash::Sha256);
  bool ok = fetchUrl(manager, url, config,
                     QByteArrayLiteral("application/octet-stream"),
                     kMaxDownloadBytes, &file, nullptr, &hasher, error);
  if (ok && (!file.flush() || file.error() != QFileDevice::NoError)) {
    setError(error, QStringLiteral("Could not flush the download to %1")
                        .arg(QDir::toNativeSeparators(path)));
    ok = false;
  }
  file.close();
  if (!ok) {
    file.remove();
    return false;
  }
  if (sha256_out != nullptr) {
    *sha256_out = QString::fromLatin1(hasher.result().toHex());
  }
  return true;
}

// The tar to unpack with. Windows has shipped bsdtar at a known path since
// Windows 10 1803, and naming it beats searching PATH: a developer machine can
// easily have a POSIX tar from another toolchain first on PATH, and those read
// a Windows absolute path as a remote host specification.
QString tarProgram() {
#ifdef Q_OS_WIN
  QString system_tar = QDir::cleanPath(
      QDir(qEnvironmentVariable("SystemRoot", QStringLiteral("C:/Windows")))
          .filePath(QStringLiteral("System32/tar.exe")));
  if (QFileInfo(system_tar).isExecutable()) {
    return system_tar;
  }
  return {};
#else
  for (const char *candidate : {"/usr/bin/tar", "/bin/tar"}) {
    QString path = QString::fromLatin1(candidate);
    if (QFileInfo(path).isExecutable()) {
      return path;
    }
  }
  return QStandardPaths::findExecutable(QStringLiteral("tar"));
#endif
}

bool archiveEntryPathIsSafe(const QString &raw_entry) {
  QString entry = raw_entry;
  if (entry.endsWith(QLatin1Char('\r'))) {
    entry.chop(1);
  }
  if (entry.isEmpty()) {
    return true;
  }
  if (entry.startsWith(QLatin1Char('/')) ||
      entry.startsWith(QLatin1Char('\\'))) {
    return false;
  }
  if (entry.size() >= 2 && entry.at(0).isLetter() &&
      entry.at(1) == QLatin1Char(':')) {
    return false;
  }
  if (std::any_of(entry.cbegin(), entry.cend(), [](QChar ch) {
        return ch.unicode() < 0x20 || ch == QLatin1Char('\\');
      })) {
    return false;
  }
  const QStringList parts = entry.split(QLatin1Char('/'));
  return !parts.contains(QStringLiteral(".."));
}

bool inspectArchiveEntries(const QString &tar, const QString &working_directory,
                           const QString &archive_name, QString *error) {
  QProcess list_process;
  list_process.setProgram(tar);
  list_process.setWorkingDirectory(working_directory);
  list_process.setStandardInputFile(QProcess::nullDevice());
  list_process.setArguments({QStringLiteral("-tf"), archive_name});
  list_process.start();
  if (!list_process.waitForStarted(kExtractTimeoutMs)) {
    setError(error,
             QStringLiteral("Could not start '%1' to inspect the release")
                 .arg(QDir::toNativeSeparators(tar)));
    return false;
  }
  if (!list_process.waitForFinished(kExtractTimeoutMs)) {
    list_process.kill();
    list_process.waitForFinished(5000);
    setError(error, QStringLiteral("Inspecting the release archive timed out"));
    return false;
  }
  if (list_process.exitStatus() != QProcess::NormalExit ||
      list_process.exitCode() != 0) {
    setError(error, QStringLiteral("Inspecting the release archive failed: %1")
                        .arg(QString::fromLocal8Bit(
                                 list_process.readAllStandardError())
                                 .trimmed()));
    return false;
  }
  const QString listing =
      QString::fromUtf8(list_process.readAllStandardOutput());
  const QStringList lines = listing.split(QLatin1Char('\n'));
  int count = 0;
  for (const QString &line : lines) {
    if (line.trimmed().isEmpty()) {
      continue;
    }
    ++count;
    if (count > kMaxArchiveEntries) {
      setError(error,
               QStringLiteral("Release archive contains too many entries"));
      return false;
    }
    if (!archiveEntryPathIsSafe(line)) {
      setError(
          error,
          QStringLiteral("Refusing unsafe archive entry path: %1").arg(line));
      return false;
    }
  }
  return count > 0;
}

bool verifyExtractedTree(const QString &extraction_root, QString *error) {
  const QString canonical_root = QFileInfo(extraction_root).canonicalFilePath();
  if (canonical_root.isEmpty()) {
    setError(error, QStringLiteral("Extracted directory does not exist"));
    return false;
  }
  QList<QString> pending;
  pending.append(canonical_root);
  while (!pending.isEmpty()) {
    const QString dir = pending.takeLast();
    const QFileInfoList entries =
        QDir(dir).entryInfoList(QDir::Files | QDir::Dirs | QDir::Hidden |
                                QDir::System | QDir::NoDotAndDotDot);
    for (const QFileInfo &entry : entries) {
      const QString full = entry.absoluteFilePath();
#ifdef Q_OS_WIN
      const bool is_link = entry.isSymLink() || entry.isJunction();
#else
      const bool is_link = entry.isSymLink();
#endif
      if (is_link) {
#ifdef Q_OS_MACOS
        // macOS Qt frameworks use internal relative symlinks; allow only links
        // that resolve strictly inside the extracted tree.
        const QString resolved = entry.canonicalFilePath();
        if (resolved.isEmpty() || !isSameOrSubpath(resolved, canonical_root)) {
          setError(error,
                   QStringLiteral("Refusing archive symlink escaping root: %1")
                       .arg(entry.fileName()));
          return false;
        }
        continue;
#else
        setError(error, QStringLiteral("Refusing symlink inside archive: %1")
                            .arg(entry.fileName()));
        return false;
#endif
      }
      if (entry.isDir()) {
        pending.append(full);
        continue;
      }
      if (!entry.isFile()) {
        setError(error,
                 QStringLiteral("Refusing non-regular file in archive: %1")
                     .arg(entry.fileName()));
        return false;
      }
    }
  }
  return true;
}

// Unpack @p archive_name into @p destination_name, both named relative to
// @p working_directory. Relative names are not a convenience here: an absolute
// Windows path handed to a POSIX-flavoured tar is parsed as `host:path` and the
// unpack fails trying to reach a machine called C.
bool extractArchive(const QString &working_directory,
                    const QString &archive_name,
                    const QString &destination_name, QString *error) {
  const QString tar = tarProgram();
  if (tar.isEmpty()) {
    setError(
        error,
        QStringLiteral("No 'tar' program was found; it is needed to unpack the "
                       "release archive. Windows 10 1803 and later ship one, "
                       "as do Linux and macOS."));
    return false;
  }
  if (!inspectArchiveEntries(tar, working_directory, archive_name, error)) {
    return false;
  }
  QProcess process;
  process.setProgram(tar);
  process.setWorkingDirectory(working_directory);
  process.setStandardInputFile(QProcess::nullDevice());
#ifdef Q_OS_WIN
  const QStringList arguments{QStringLiteral("-xf"), archive_name,
                              QStringLiteral("-C"), destination_name};
#else
  const QStringList arguments{QStringLiteral("--no-same-owner"),
                              QStringLiteral("-xf"), archive_name,
                              QStringLiteral("-C"), destination_name};
#endif
  process.setArguments(arguments);
  process.setProcessChannelMode(QProcess::MergedChannels);
  process.start();
  if (!process.waitForStarted(kExtractTimeoutMs)) {
    setError(error, QStringLiteral("Could not start '%1' to unpack the release")
                        .arg(QDir::toNativeSeparators(tar)));
    return false;
  }
  if (!process.waitForFinished(kExtractTimeoutMs)) {
    process.kill();
    process.waitForFinished(5000);
    setError(error,
             QStringLiteral("Unpacking the release did not finish within %1 ms")
                 .arg(kExtractTimeoutMs));
    return false;
  }
  if (process.exitStatus() != QProcess::NormalExit || process.exitCode() != 0) {
    setError(error,
             QStringLiteral("Unpacking the release with %1 failed: %2")
                 .arg(QDir::toNativeSeparators(tar),
                      QString::fromLocal8Bit(process.readAll()).trimmed()));
    return false;
  }
  const QString extraction_path =
      QDir::cleanPath(QDir(working_directory).filePath(destination_name));
  return verifyExtractedTree(extraction_path, error);
}

// A release archive holds one top-level directory named after the package. Use
// it when it is there, and fall back to the extraction directory itself so an
// archive packed without that wrapper still installs.
QString extractedReleaseRoot(const QString &extraction_directory) {
  const QDir directory(extraction_directory);
  const QStringList children =
      directory.entryList(QDir::Dirs | QDir::NoDotAndDotDot | QDir::NoSymLinks);
  const QStringList files = directory.entryList(
      QDir::Files | QDir::NoDotAndDotDot | QDir::NoSymLinks);
  if (children.size() == 1 && files.isEmpty()) {
    const QString candidate =
        QDir::cleanPath(directory.filePath(children.first()));
    const QFileInfo info(candidate);
    if (info.isDir() && !info.isSymLink()) {
      return candidate;
    }
  }
  return QDir::cleanPath(extraction_directory);
}

// Copy a directory tree file by file. Qt has no recursive copy, and the two
// alternatives are both wrong here: a move would tear the source out from under
// a running process, and shelling out to a platform copy tool would add a
// dependency for something this small.
//
// Preserves internal relative symlinks (needed for macOS Qt .framework bundles)
// without traversing outside @p source, avoids symlink cycles, and skips
// non-regular special files (FIFOs/sockets).
bool copyDirectory(const QString &source, const QString &destination,
                   QString *error) {
  const QString canonical_source = QFileInfo(source).canonicalFilePath();
  if (canonical_source.isEmpty()) {
    setError(error, QStringLiteral("Source directory does not exist: %1")
                        .arg(QDir::toNativeSeparators(source)));
    return false;
  }
  QList<std::pair<QString, QString>> pending;
  pending.append({canonical_source, destination});
  while (!pending.isEmpty()) {
    const auto [from, to] = pending.takeLast();
    if (!QDir().mkpath(to)) {
      setError(error, QStringLiteral("Could not create %1")
                          .arg(QDir::toNativeSeparators(to)));
      return false;
    }
    const QFileInfoList entries = QDir(from).entryInfoList(
        QDir::Files | QDir::Dirs | QDir::NoDotAndDotDot | QDir::Hidden);
    for (const QFileInfo &entry : entries) {
      const QString target =
          QDir::cleanPath(QDir(to).filePath(entry.fileName()));
#ifdef Q_OS_WIN
      const bool is_link = entry.isSymLink() || entry.isJunction();
#else
      const bool is_link = entry.isSymLink();
#endif
      if (is_link) {
#ifndef Q_OS_WIN
        const QString resolved = entry.canonicalFilePath();
        if (resolved.isEmpty() ||
            !isSameOrSubpath(resolved, canonical_source)) {
          continue;
        }
        const QByteArray raw_src = QFile::encodeName(entry.absoluteFilePath());
        std::string link_buf(4096, '\0');
        const ssize_t n =
            ::readlink(raw_src.constData(), link_buf.data(), link_buf.size());
        if (n <= 0 || static_cast<size_t>(n) >= link_buf.size()) {
          continue;
        }
        link_buf.resize(static_cast<size_t>(n));
        if (!link_buf.empty() && link_buf.front() == '/') {
          continue;
        }
        const QByteArray raw_dst = QFile::encodeName(target);
        (void)::unlink(raw_dst.constData());
        if (::symlink(link_buf.c_str(), raw_dst.constData()) != 0) {
          setError(error, QStringLiteral("Could not preserve symlink %1")
                              .arg(QDir::toNativeSeparators(target)));
          return false;
        }
#endif
        continue;
      }
      if (entry.isDir()) {
        pending.append({entry.absoluteFilePath(), target});
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      QFile::remove(target);
      if (!QFile::copy(entry.absoluteFilePath(), target)) {
        setError(error,
                 QStringLiteral("Could not copy %1 to %2")
                     .arg(QDir::toNativeSeparators(entry.absoluteFilePath()),
                          QDir::toNativeSeparators(target)));
        return false;
      }
    }
  }
  return true;
}

} // namespace

UpdaterConfig UpdaterConfig::withDefaults(UpdaterConfig config) {
  if (config.api_base_url.isEmpty()) {
    config.api_base_url = QString::fromLatin1(kDefaultApiBase);
  }
  while (config.api_base_url.endsWith(QLatin1Char('/'))) {
    config.api_base_url.chop(1);
  }
  if (config.repository.isEmpty()) {
    config.repository = QString::fromLatin1(kDefaultRepository);
  }
  if (config.current_version.isEmpty()) {
    config.current_version = QString::fromLatin1(CHROME_CONTROL_MCP_VERSION);
  }
  if (config.executable_path.isEmpty()) {
    config.executable_path =
        QDir::cleanPath(QCoreApplication::applicationFilePath());
  }
  if (config.layout.isEmpty()) {
    config.layout = InstallLayout::resolved(config.executable_path);
  }
  if (config.timeout_ms <= 0) {
    config.timeout_ms = 60000;
  }
  return config;
}

QString releaseAssetName(const QString &version) {
  const QString package = platformPackageName();
  if (version.isEmpty() || package.isEmpty()) {
    return {};
  }
  return QStringLiteral("chrome-control-mcp-v%1-%2%3")
      .arg(version, package, platformArchiveSuffix());
}

QString checksumForAsset(const QString &sums_text, const QString &asset_name) {
  if (asset_name.isEmpty()) {
    return {};
  }
  QString found;
  const QStringList lines = sums_text.split(QLatin1Char('\n'));
  for (const QString &raw_line : lines) {
    const QString line = raw_line.trimmed();
    if (line.isEmpty()) {
      continue;
    }
    const qsizetype separator = line.indexOf(QLatin1Char(' '));
    if (separator <= 0) {
      continue;
    }
    QString name = line.mid(separator).trimmed();
    // sha256sum writes "hash  name" for text mode and "hash *name" for binary.
    if (name.startsWith(QLatin1Char('*'))) {
      name = name.mid(1);
    }
    if (name != asset_name) {
      continue;
    }
    const QString hash = line.left(separator).trimmed().toLower();
    static constexpr qsizetype kSha256HexLength = 64;
    if (hash.size() != kSha256HexLength) {
      return {};
    }
    const bool hexadecimal =
        std::all_of(hash.cbegin(), hash.cend(), [](const QChar character) {
          return (character >= QLatin1Char('0') &&
                  character <= QLatin1Char('9')) ||
                 (character >= QLatin1Char('a') &&
                  character <= QLatin1Char('f'));
        });
    if (!hexadecimal) {
      return {};
    }
    if (!found.isEmpty() && found != hash) {
      return {};
    }
    found = hash;
  }
  return found;
}

bool isNewerVersion(const QString &candidate, const QString &current) {
  qsizetype candidate_suffix_at = 0;
  qsizetype current_suffix_at = 0;
  const QVersionNumber candidate_version =
      QVersionNumber::fromString(candidate, &candidate_suffix_at);
  const QVersionNumber current_version =
      QVersionNumber::fromString(current, &current_suffix_at);
  if (candidate_version.isNull() || current_version.isNull()) {
    return false;
  }
  const QString candidate_suffix = candidate.mid(candidate_suffix_at);
  const QString current_suffix = current.mid(current_suffix_at);
  // Reject non-SemVer trailing garbage (anything other than empty or "-...").
  if ((!candidate_suffix.isEmpty() &&
       !candidate_suffix.startsWith(QLatin1Char('-'))) ||
      (!current_suffix.isEmpty() &&
       !current_suffix.startsWith(QLatin1Char('-')))) {
    return false;
  }
  if (candidate_version != current_version) {
    return current_version < candidate_version;
  }
  // Same numeric core: a stable release is newer than a pre-release.
  if (candidate_suffix.isEmpty() && !current_suffix.isEmpty()) {
    return true;
  }
  if (!candidate_suffix.isEmpty() && current_suffix.isEmpty()) {
    return false;
  }
  return candidate_suffix > current_suffix;
}

UpdateCheckResult checkForUpdate(const UpdaterConfig &config) {
  const UpdaterConfig resolved = UpdaterConfig::withDefaults(config);
  if (!isValidRepositorySlug(resolved.repository)) {
    return checkFailure(resolved,
                        QStringLiteral("Invalid release repository slug: %1")
                            .arg(resolved.repository));
  }
  const QUrl url(QStringLiteral("%1/repos/%2/releases/latest")
                     .arg(resolved.api_base_url, resolved.repository));
  QNetworkAccessManager manager;
  QByteArray body;
  QString error;
  if (!fetchBytes(manager, url, resolved,
                  QByteArrayLiteral("application/vnd.github+json"),
                  kMaxReleaseJsonBytes, &body, &error)) {
    return checkFailure(resolved, error);
  }

  QJsonParseError parse_error{};
  const QJsonDocument document = QJsonDocument::fromJson(body, &parse_error);
  if (parse_error.error != QJsonParseError::NoError || !document.isObject()) {
    return checkFailure(
        resolved, QStringLiteral("Release metadata was not valid JSON: %1")
                      .arg(parse_error.errorString()));
  }
  const QJsonObject release = document.object();
  const QString tag = release.value(QStringLiteral("tag_name")).toString();
  const QString version = versionFromTag(tag);
  if (!isSafeVersionName(version)) {
    return checkFailure(
        resolved,
        QStringLiteral("Release tag %1 is not a usable version").arg(tag));
  }

  UpdateCheckResult result;
  result.ok = true;
  result.current_version = resolved.current_version;
  result.latest_version = version;
  result.update_available = isNewerVersion(version, resolved.current_version);
  const QUrl notes(release.value(QStringLiteral("html_url")).toString());
  if (isSafeHttpsUrl(notes)) {
    result.notes_url = notes.toString();
  }
  return result;
}

UpdateApplyResult installStagedRelease(const InstallLock &lock,
                                       const UpdaterConfig &config,
                                       const QString &version,
                                       const QString &staged_directory) {
  const UpdaterConfig resolved = UpdaterConfig::withDefaults(config);
  if (!isSafeVersionName(version)) {
    return applyFailure(
        QStringLiteral("Refusing to install an unsafe version name: %1")
            .arg(version));
  }
  if (!QFileInfo(staged_directory).isDir()) {
    return applyFailure(QStringLiteral("Nothing staged at %1")
                            .arg(QDir::toNativeSeparators(staged_directory)));
  }
  const InstallLayout &layout = resolved.layout;
  if (!lock.guards(layout)) {
    return applyFailure(
        QStringLiteral("Installing a staged release requires the install lock "
                       "for this root; refusing to run without it"));
  }
  if (!QDir().mkpath(layout.versions)) {
    return applyFailure(QStringLiteral("Could not create %1")
                            .arg(QDir::toNativeSeparators(layout.versions)));
  }

  const QString previous_version = currentVersion(layout);
  const QString target = layout.versionDirectory(version);
  const QFileInfo target_info(target);
  QString backup;
  if (target_info.exists()) {
    QDir versions_dir(layout.versions);
    backup =
        QStringLiteral(".discard-%1-%2")
            .arg(version)
            .arg(static_cast<qint64>(
                std::chrono::steady_clock::now().time_since_epoch().count()));
    if (!versions_dir.rename(version, backup)) {
      return applyFailure(
          QStringLiteral("Version %1 is already installed and is in use, so it "
                         "cannot be replaced. Close the running server and try "
                         "again.")
              .arg(version));
    }
  }
  if (!QDir().rename(staged_directory, target)) {
    if (!backup.isEmpty()) {
      (void)QDir(layout.versions).rename(backup, version);
    }
    return applyFailure(
        QStringLiteral("Could not move the staged release into %1. The staging "
                       "directory and the install must be on the same volume.")
            .arg(QDir::toNativeSeparators(target)));
  }

  QString link_error;
  if (!pointCurrentAtVersion(lock, layout, version, &link_error)) {
    // Move the new version back out and restore any prior backup so an
    // unlinked directory does not remain behind.
    if (!QDir().rename(target, staged_directory)) {
      (void)QDir(target).removeRecursively();
    }
    if (!backup.isEmpty()) {
      (void)QDir(layout.versions).rename(backup, version);
    }
    return applyFailure(link_error);
  }
  if (!backup.isEmpty()) {
    (void)QDir(QDir(layout.versions).filePath(backup)).removeRecursively();
  }

  UpdateApplyResult result;
  result.ok = true;
  result.previous_version = previous_version;
  result.installed_version = version;
  result.executable_path = currentExecutable(layout);
  result.extension_path = currentExtensionDirectory(layout);
  // The running process keeps the files it already opened. The new version is
  // what the client will launch next time, not what is answering right now.
  result.restart_required = version != resolved.current_version;
  result.pruned_versions = pruneInstalledVersions(
      lock, layout, version, resolved.keep_recent_versions);
  return result;
}

UpdateApplyResult adoptRunningInstall(const UpdaterConfig &config) {
  const UpdaterConfig resolved = UpdaterConfig::withDefaults(config);
  const QString version = resolved.current_version;
  if (!isSafeVersionName(version)) {
    return applyFailure(
        QStringLiteral("This build reports version %1, which cannot name a "
                       "directory, so it cannot be installed.")
            .arg(version));
  }
  const QString source =
      QDir::cleanPath(QFileInfo(resolved.executable_path).absolutePath());
  if (!QFileInfo(QDir(source).filePath(installedExecutableName())).isFile()) {
    return applyFailure(
        QStringLiteral("%1 does not hold %2")
            .arg(QDir::toNativeSeparators(source), installedExecutableName()));
  }
  const InstallLayout &layout = resolved.layout;
  if (isSameOrSubpath(source, layout.root) ||
      isSameOrSubpath(layout.root, source)) {
    return applyFailure(
        QStringLiteral("This copy overlaps the install root at %1")
            .arg(QDir::toNativeSeparators(layout.root)));
  }
  // Everything from here reads the tree and then changes it, so one lock spans
  // the whole of it -- including the copy, whose reserved directory name would
  // otherwise be shared with a second adoption running at the same time.
  QString lock_error;
  const InstallLock lock =
      InstallLock::acquire(layout, kInstallLockWaitMs, &lock_error);
  if (!lock.held()) {
    return applyFailure(lock_error);
  }
  if (!QDir().mkpath(layout.versions)) {
    return applyFailure(QStringLiteral("Could not create %1")
                            .arg(QDir::toNativeSeparators(layout.versions)));
  }

  // A newer version is already current -- an update applied through
  // browser_update_apply, or a newer build installed by hand. This path runs
  // on every editor start with whatever build the VS Code extension bundles,
  // and it used to repoint the link at that build regardless: opening an
  // editor silently rolled the update back, and left Chrome loading an
  // extension the relay it now launched no longer spoke to. An older build
  // leaves a newer one in place and says which one stays current.
  const QString installed_version = currentVersion(layout);
  if (isNewerVersion(installed_version, version) &&
      QFileInfo(QDir(layout.current).filePath(installedExecutableName()))
          .isFile()) {
    UpdateApplyResult kept;
    kept.ok = true;
    kept.unchanged = true;
    kept.newer_installed = true;
    kept.adopted_from = source;
    kept.previous_version = installed_version;
    kept.installed_version = installed_version;
    kept.executable_path = currentExecutable(layout);
    kept.extension_path = currentExtensionDirectory(layout);
    return kept;
  }

  // This version is already installed and already current. Copying it again
  // would be pure work, and this path runs on every editor start for the VS
  // Code extension, so say so instead.
  const QString existing = layout.versionDirectory(version);
  if (QFileInfo(QDir(existing).filePath(installedExecutableName())).isFile() &&
      installed_version == version) {
    UpdateApplyResult unchanged;
    unchanged.ok = true;
    unchanged.adopted = true;
    unchanged.unchanged = true;
    unchanged.adopted_from = source;
    unchanged.previous_version = version;
    unchanged.installed_version = version;
    unchanged.executable_path = currentExecutable(layout);
    unchanged.extension_path = currentExtensionDirectory(layout);
    unchanged.restart_required = true;
    return unchanged;
  }

  // Build the copy under a reserved name and hand the finished tree to the same
  // install step a downloaded release uses, so a copy interrupted halfway never
  // becomes a version the link can point at.
  const QString staging = QDir::cleanPath(
      QDir(layout.versions)
          .filePath(QStringLiteral(".adopting-%1").arg(version)));
  if (QFileInfo::exists(staging) && !QDir(staging).removeRecursively()) {
    return applyFailure(
        QStringLiteral("Could not clear previous staging directory at %1")
            .arg(QDir::toNativeSeparators(staging)));
  }
  const StagingCleanup cleanup(staging);
  QString error;
  if (!copyDirectory(source, staging, &error)) {
    return applyFailure(error);
  }

  UpdateApplyResult result =
      installStagedRelease(lock, resolved, version, staging);
  if (result.ok) {
    result.adopted = true;
    result.adopted_from = source;
    // The client is still launching the old path, so it has to be repointed
    // once even though the version did not change.
    result.restart_required = true;
  }
  return result;
}

UpdateApplyResult applyUpdate(const UpdaterConfig &config) {
  const UpdaterConfig resolved = UpdaterConfig::withDefaults(config);
  const UpdateCheckResult check = checkForUpdate(resolved);
  if (!check.ok) {
    return applyFailure(check.error);
  }
  if (!check.update_available) {
    UpdateApplyResult result;
    result.ok = true;
    result.unchanged = true;
    result.previous_version = currentVersion(resolved.layout);
    result.installed_version = resolved.current_version;
    result.executable_path = stableExecutablePath(resolved.executable_path);
    result.extension_path = currentExtensionDirectory(resolved.layout);
    result.restart_required = false;
    return result;
  }

  const QString version = check.latest_version;
  const QString asset_name = releaseAssetName(version);
  if (asset_name.isEmpty()) {
    return applyFailure(QStringLiteral(
        "No prebuilt release archive is published for this platform and CPU "
        "architecture; build from source to update."));
  }
  const QString download_base =
      QStringLiteral("https://github.com/%1/releases/download/v%2")
          .arg(resolved.repository, version);
  const QUrl asset_url(QStringLiteral("%1/%2").arg(download_base, asset_name));
  const QUrl checksums_url(QStringLiteral("%1/%2").arg(
      download_base, QString::fromLatin1(kChecksumsAssetName)));

  // Stage inside the install's own versions directory so the finished release
  // is moved, not copied, onto the volume it will live on.
  const InstallLayout &layout = resolved.layout;
  // The lock covers the download too. Two updaters fetching the same version
  // would share one staging directory name and overwrite each other's partial
  // archive, and the checksum that proved the first download would then be
  // checked against the second. Serializing costs a second updater a fast,
  // explicit refusal; the work it wanted is already under way.
  QString lock_error;
  const InstallLock lock =
      InstallLock::acquire(layout, kInstallLockWaitMs, &lock_error);
  if (!lock.held()) {
    return applyFailure(lock_error);
  }

  // Re-check disk state under the lock to prevent concurrent duplicate installs
  // or downgrading a newer version that is already installed on disk.
  const QString installed_on_disk = currentVersion(layout);
  if (!installed_on_disk.isEmpty() &&
      !isNewerVersion(version, installed_on_disk) &&
      QFileInfo(QDir(layout.current).filePath(installedExecutableName()))
          .isFile()) {
    UpdateApplyResult unchanged;
    unchanged.ok = true;
    unchanged.unchanged = true;
    unchanged.newer_installed = isNewerVersion(installed_on_disk, version);
    unchanged.previous_version = installed_on_disk;
    unchanged.installed_version = installed_on_disk;
    unchanged.executable_path = currentExecutable(layout);
    unchanged.extension_path = currentExtensionDirectory(layout);
    unchanged.restart_required = installed_on_disk != resolved.current_version;
    return unchanged;
  }

  if (!QDir().mkpath(layout.versions)) {
    return applyFailure(QStringLiteral("Could not create %1")
                            .arg(QDir::toNativeSeparators(layout.versions)));
  }
  const QString staging = QDir::cleanPath(
      QDir(layout.versions)
          .filePath(QStringLiteral(".staging-%1").arg(version)));
  if (QFileInfo::exists(staging) && !QDir(staging).removeRecursively()) {
    return applyFailure(
        QStringLiteral("Could not clear previous staging directory at %1")
            .arg(QDir::toNativeSeparators(staging)));
  }
  if (!QDir().mkpath(staging)) {
    return applyFailure(QStringLiteral("Could not create the staging directory "
                                       "at %1")
                            .arg(QDir::toNativeSeparators(staging)));
  }
  const StagingCleanup cleanup(staging);

  QNetworkAccessManager manager;
  QString error;
  QByteArray sums;
  if (!fetchBytes(manager, checksums_url, resolved,
                  QByteArrayLiteral("text/plain"), kMaxChecksumsBytes, &sums,
                  &error)) {
    return applyFailure(error);
  }
  const QString expected =
      checksumForAsset(QString::fromUtf8(sums), asset_name);
  if (expected.isEmpty()) {
    return applyFailure(
        QStringLiteral("Release %1 publishes no SHA-256 for %2, so the "
                       "download cannot be verified and was not installed.")
            .arg(version, asset_name));
  }

  const QString archive = QDir::cleanPath(QDir(staging).filePath(asset_name));
  QString actual;
  if (!fetchToFileAndHash(manager, asset_url, resolved, archive, &actual,
                          &error)) {
    return applyFailure(error);
  }
  if (actual != expected) {
    return applyFailure(
        QStringLiteral("The downloaded %1 does not match the SHA-256 published "
                       "with release v%2 and was discarded.")
            .arg(asset_name, version));
  }

  const QString extraction =
      QDir::cleanPath(QDir(staging).filePath(QStringLiteral("unpacked")));
  if (!QDir().mkpath(extraction)) {
    return applyFailure(QStringLiteral("Could not create %1")
                            .arg(QDir::toNativeSeparators(extraction)));
  }
  if (!extractArchive(staging, asset_name, QStringLiteral("unpacked"),
                      &error)) {
    return applyFailure(error);
  }

  const QString release_root = extractedReleaseRoot(extraction);
  const QFileInfo extracted_exe(
      QDir(release_root).filePath(installedExecutableName()));
  if (!extracted_exe.isFile() || extracted_exe.isSymLink()) {
    return applyFailure(
        QStringLiteral("The release archive did not contain %1, so nothing was "
                       "installed.")
            .arg(installedExecutableName()));
  }

  UpdateApplyResult result =
      installStagedRelease(lock, resolved, version, release_root);
  if (result.ok) {
    result.restart_required = true;
  }
  return result;
}

} // namespace chrome_control_mcp
