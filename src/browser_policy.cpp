// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_policy.h"

#include "chrome_control_mcp/error_out.h"

#include <QByteArrayView>
#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QUrl>

#include <algorithm>
#include <mutex>

#ifndef Q_OS_WIN
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace chrome_control_mcp {
namespace {

constexpr int kMaxPatternLength = 256;
constexpr int kMaxOriginRules = 256;
constexpr int kMaxToolPatterns = 256;

int defaultPortForScheme(const QString &scheme) {
  if (scheme == QLatin1String("http")) {
    return 80;
  }
  if (scheme == QLatin1String("https")) {
    return 443;
  }
  return -1;
}

bool isValidHostSegment(const QString &host) {
  if (host.isEmpty() || host.size() > 253) {
    return false;
  }
  if (host == QLatin1String("*")) {
    return false; // bare "*" wildcard is too broad; require a domain or host
  }
  if (host.startsWith(QLatin1Char('[')) && host.endsWith(QLatin1Char(']'))) {
    static const QRegularExpression kIpv6(
        QStringLiteral("^\\[[0-9a-fA-F:.]+\\]$"));
    return kIpv6.match(host).hasMatch();
  }
  QString check = host;
  if (check.startsWith(QLatin1String("*."))) {
    check = check.mid(2);
    if (check.isEmpty() || !check.contains(QLatin1Char('.'))) {
      // Refuse "*.com" / single-label wildcard to avoid overly broad matches
      // while allowing "*.example.com" and "*.internal.corp".
      return false;
    }
  }
  static const QRegularExpression kHost(QStringLiteral(
      "^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*"
      "[a-z0-9])?)*$"));
  return kHost.match(check).hasMatch();
}

bool parseOriginRule(const QString &raw_token, OriginRule *out) {
  const QString token = raw_token.trimmed();
  if (token.isEmpty() || token.size() > kMaxPatternLength) {
    return false;
  }
  const qsizetype scheme_sep = token.indexOf(QLatin1String("://"));
  if (scheme_sep <= 0) {
    return false;
  }
  const QString scheme = token.left(scheme_sep).toLower();
  if (scheme != QLatin1String("http") && scheme != QLatin1String("https") &&
      scheme != QLatin1String("*")) {
    return false;
  }
  QString rest = token.mid(scheme_sep + 3);
  if (rest.endsWith(QLatin1Char('/'))) {
    rest.chop(1);
  }
  if (rest.isEmpty() || rest.contains(QLatin1Char('/')) ||
      rest.contains(QLatin1Char('?')) || rest.contains(QLatin1Char('#')) ||
      rest.contains(QLatin1Char('@'))) {
    return false;
  }
  QString host;
  int port = -1;
  if (rest.startsWith(QLatin1Char('['))) {
    const qsizetype close = rest.indexOf(QLatin1Char(']'));
    if (close < 0) {
      return false;
    }
    host = rest.left(close + 1).toLower();
    if (close + 1 < rest.size()) {
      if (rest.at(close + 1) != QLatin1Char(':')) {
        return false;
      }
      const QString port_str = rest.mid(close + 2);
      if (port_str == QLatin1String("*")) {
        port = 0;
      } else {
        bool ok = false;
        const int parsed = port_str.toInt(&ok);
        if (!ok || parsed < 1 || parsed > 65535) {
          return false;
        }
        port = parsed;
      }
    }
  } else {
    const qsizetype colon = rest.lastIndexOf(QLatin1Char(':'));
    if (colon >= 0) {
      host = rest.left(colon).toLower();
      const QString port_str = rest.mid(colon + 1);
      if (port_str == QLatin1String("*")) {
        port = 0;
      } else {
        bool ok = false;
        const int parsed = port_str.toInt(&ok);
        if (!ok || parsed < 1 || parsed > 65535) {
          return false;
        }
        port = parsed;
      }
    } else {
      host = rest.toLower();
    }
  }
  if (host.endsWith(QLatin1Char('.'))) {
    host.chop(1);
  }
  if (!isValidHostSegment(host)) {
    return false;
  }
  if (out != nullptr) {
    out->raw = token;
    out->scheme = scheme;
    out->host = host;
    out->port = port;
  }
  return true;
}

bool matchOriginRule(const OriginRule &rule, const QString &scheme,
                     const QString &host, int port) {
  if (rule.scheme != QLatin1String("*") && rule.scheme != scheme) {
    return false;
  }
  if (rule.host.startsWith(QLatin1String("*."))) {
    const QString suffix = rule.host.mid(1); // ".example.com"
    if (!host.endsWith(suffix) || host.size() <= suffix.size()) {
      return false;
    }
  } else if (rule.host != host) {
    return false;
  }
  if (rule.port == 0) {
    return true; // wildcard port
  }
  if (rule.port > 0) {
    return port == rule.port;
  }
  // Rule omitted port: match default port for the URL's scheme.
  return port == defaultPortForScheme(scheme);
}

QString normalizeUrlOriginParts(const QString &raw_url, QString *scheme_out,
                                QString *host_out, int *port_out) {
  const QString trimmed = raw_url.trimmed();
  if (trimmed.isEmpty()) {
    return {};
  }
  QString candidate = trimmed;
  if (!candidate.contains(QLatin1String("://"))) {
    candidate = QStringLiteral("https://") + candidate;
  }
  const QUrl url(candidate, QUrl::StrictMode);
  if (!url.isValid() || url.host().isEmpty()) {
    return {};
  }
  const QString scheme = url.scheme().toLower();
  if (scheme != QLatin1String("http") && scheme != QLatin1String("https")) {
    return {};
  }
  QString host = url.host().toLower();
  if (host.endsWith(QLatin1Char('.'))) {
    host.chop(1);
  }
  if (host.contains(QLatin1Char(':')) && !host.startsWith(QLatin1Char('['))) {
    host = QLatin1Char('[') + host + QLatin1Char(']');
  }
  const int port = url.port(defaultPortForScheme(scheme));
  if (scheme_out != nullptr) {
    *scheme_out = scheme;
  }
  if (host_out != nullptr) {
    *host_out = host;
  }
  if (port_out != nullptr) {
    *port_out = port;
  }
  const bool is_default = (port == defaultPortForScheme(scheme));
  return is_default ? QStringLiteral("%1://%2").arg(scheme, host)
                    : QStringLiteral("%1://%2:%3").arg(scheme, host).arg(port);
}

bool parseCsvRules(const QString &csv, QVector<OriginRule> *out,
                   QString *error_out) {
  const QString trimmed = csv.trimmed();
  if (trimmed.isEmpty()) {
    return true;
  }
  const QStringList parts = trimmed.split(QLatin1Char(','), Qt::KeepEmptyParts);
  if (parts.size() > kMaxOriginRules) {
    setError(error_out,
             QStringLiteral("Origin policy exceeds maximum of %1 rules")
                 .arg(kMaxOriginRules));
    return false;
  }
  for (const QString &part : parts) {
    OriginRule rule;
    if (!parseOriginRule(part, &rule)) {
      setError(error_out, QStringLiteral("Malformed origin policy rule: '%1'")
                              .arg(part.trimmed()));
      return false;
    }
    out->append(std::move(rule));
  }
  return true;
}

bool isValidToolPattern(const QString &token) {
  static const QRegularExpression kPattern(
      QStringLiteral("^[a-z][a-z0-9_]*\\*?$"));
  return token.size() <= 64 && kPattern.match(token).hasMatch();
}

bool toolMatchesPattern(const QString &tool_name, const QString &pattern) {
  if (pattern.endsWith(QLatin1Char('*'))) {
    return tool_name.startsWith(pattern.left(pattern.size() - 1));
  }
  return tool_name == pattern;
}

std::mutex &auditMutex() {
  static std::mutex kMutex;
  return kMutex;
}

} // namespace

OriginPolicy OriginPolicy::parse(const QString &allowed_csv,
                                 const QString &blocked_csv) {
  OriginPolicy policy;
  const bool has_allowed = !allowed_csv.trimmed().isEmpty();
  policy.has_allowlist = has_allowed;
  QString err;
  if (!parseCsvRules(allowed_csv, &policy.allowed, &err)) {
    policy.fail_closed = true;
    policy.parse_error = err;
    return policy;
  }
  if (!parseCsvRules(blocked_csv, &policy.blocked, &err)) {
    policy.fail_closed = true;
    policy.parse_error = err;
    return policy;
  }
  return policy;
}

OriginPolicy OriginPolicy::fromEnvironment() {
  return parse(qEnvironmentVariable("CHROME_CONTROL_MCP_ALLOWED_ORIGINS"),
               qEnvironmentVariable("CHROME_CONTROL_MCP_BLOCKED_ORIGINS"));
}

QString OriginPolicy::checkUrl(const QString &raw_url) const {
  if (!active()) {
    return {};
  }
  if (fail_closed) {
    return QStringLiteral(
               "Origin policy is misconfigured (%1); failing closed.")
        .arg(parse_error.isEmpty() ? QStringLiteral("invalid rule")
                                   : parse_error);
  }
  QString scheme;
  QString host;
  int port = -1;
  const QString origin =
      normalizeUrlOriginParts(raw_url, &scheme, &host, &port);
  if (origin.isEmpty()) {
    return QStringLiteral(
               "Origin policy blocked URL '%1': only valid http(s) origins are "
               "permitted.")
        .arg(raw_url.left(128));
  }
  const auto matches = [&](const OriginRule &rule) {
    return matchOriginRule(rule, scheme, host, port);
  };
  if (std::any_of(blocked.cbegin(), blocked.cend(), matches)) {
    return QStringLiteral(
               "Origin '%1' is blocked by CHROME_CONTROL_MCP_BLOCKED_ORIGINS.")
        .arg(origin);
  }
  if (has_allowlist &&
      !std::any_of(allowed.cbegin(), allowed.cend(), matches)) {
    return QStringLiteral("Origin '%1' is not permitted by "
                          "CHROME_CONTROL_MCP_ALLOWED_ORIGINS.")
        .arg(origin);
  }
  return {};
}

QJsonObject OriginPolicy::toWireJson() const {
  if (!active()) {
    return {};
  }
  QJsonArray allow_arr;
  for (const OriginRule &rule : allowed) {
    allow_arr.append(rule.raw);
  }
  QJsonArray deny_arr;
  for (const OriginRule &rule : blocked) {
    deny_arr.append(rule.raw);
  }
  QJsonObject obj;
  if (has_allowlist) {
    obj.insert(QStringLiteral("allowed"), allow_arr);
  }
  if (!deny_arr.isEmpty()) {
    obj.insert(QStringLiteral("blocked"), deny_arr);
  }
  if (fail_closed) {
    obj.insert(QStringLiteral("fail_closed"), true);
  }
  return obj;
}

ToolFilterPolicy ToolFilterPolicy::parse(const QString &allow_csv,
                                         const QString &deny_csv) {
  ToolFilterPolicy policy;
  const QString allow_trimmed = allow_csv.trimmed();
  if (!allow_trimmed.isEmpty()) {
    policy.has_allowlist = true;
    const QStringList parts =
        allow_trimmed.split(QLatin1Char(','), Qt::KeepEmptyParts);
    if (parts.size() > kMaxToolPatterns) {
      policy.fail_closed = true;
      return policy;
    }
    for (const QString &raw : parts) {
      const QString token = raw.trimmed().toLower();
      if (!isValidToolPattern(token)) {
        policy.fail_closed = true;
        return policy;
      }
      policy.allow_patterns.append(token);
    }
  }
  const QString deny_trimmed = deny_csv.trimmed();
  if (!deny_trimmed.isEmpty()) {
    const QStringList parts =
        deny_trimmed.split(QLatin1Char(','), Qt::KeepEmptyParts);
    if (parts.size() > kMaxToolPatterns) {
      policy.fail_closed = true;
      return policy;
    }
    for (const QString &raw : parts) {
      const QString token = raw.trimmed().toLower();
      if (!isValidToolPattern(token)) {
        policy.fail_closed = true;
        return policy;
      }
      policy.deny_patterns.append(token);
    }
  }
  return policy;
}

ToolFilterPolicy ToolFilterPolicy::fromEnvironment() {
  return parse(qEnvironmentVariable("CHROME_CONTROL_MCP_ALLOW_TOOLS"),
               qEnvironmentVariable("CHROME_CONTROL_MCP_DENY_TOOLS"));
}

bool ToolFilterPolicy::isAllowed(const QString &tool_name) const {
  if (fail_closed) {
    return false;
  }
  const QString name = tool_name.trimmed().toLower();
  if (std::any_of(
          deny_patterns.cbegin(), deny_patterns.cend(),
          [&name](const QString &p) { return toolMatchesPattern(name, p); })) {
    return false;
  }
  if (has_allowlist) {
    return std::any_of(
        allow_patterns.cbegin(), allow_patterns.cend(),
        [&name](const QString &p) { return toolMatchesPattern(name, p); });
  }
  return true;
}

QString extractToolTargetUrl(const QString &tool_name,
                             const QJsonObject &arguments) {
  if (tool_name == QLatin1String("browser_navigate") ||
      tool_name == QLatin1String("browser_new_tab") ||
      tool_name == QLatin1String("browser_window") ||
      tool_name == QLatin1String("browser_cookies") ||
      tool_name == QLatin1String("browser_download")) {
    const QString url =
        arguments.value(QStringLiteral("url")).toString().trimmed();
    if (!url.isEmpty()) {
      return url;
    }
  }
  if (tool_name == QLatin1String("browser_permission") ||
      tool_name == QLatin1String("browser_http_auth")) {
    const QString origin =
        arguments.value(QStringLiteral("origin")).toString().trimmed();
    if (!origin.isEmpty()) {
      return origin;
    }
  }
  return {};
}

bool appendAuditRecord(const QString &log_path, const AuditRecord &record,
                       QString *error_out) {
  const QString cleaned = QDir::cleanPath(log_path.trimmed());
  if (cleaned.isEmpty()) {
    return false;
  }
  // Build one compact JSONL audit event, normalizing any target URL down to its
  // scheme://host[:port] origin so query tokens or paths are never logged.
  QJsonObject entry{
      {QStringLiteral("ts"),
       QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs)},
      {QStringLiteral("pid"),
       static_cast<qint64>(QCoreApplication::applicationPid())},
      {QStringLiteral("tool"), record.tool},
      {QStringLiteral("ok"), record.ok},
      {QStringLiteral("duration_ms"), record.duration_ms},
  };
  if (!record.client.isEmpty()) {
    entry.insert(QStringLiteral("client"), record.client);
  }
  if (record.tab_id > 0) {
    entry.insert(QStringLiteral("tab_id"), record.tab_id);
  }
  if (!record.origin.isEmpty()) {
    QString scheme;
    QString host;
    int port = -1;
    const QString normalized =
        normalizeUrlOriginParts(record.origin, &scheme, &host, &port);
    if (!normalized.isEmpty()) {
      entry.insert(QStringLiteral("origin"), normalized);
    }
  }
  if (!record.error.isEmpty()) {
    entry.insert(QStringLiteral("error"), record.error.left(512));
  }
  QByteArray line = QJsonDocument(entry).toJson(QJsonDocument::Compact);
  line.append('\n');

  // Serialize under an in-process mutex so concurrent callers never interleave
  // partial JSON lines, creating missing parent directories first.
  const std::scoped_lock lock(auditMutex());
  const QFileInfo info(cleaned);
  const QDir parent = info.dir();
  if (!parent.exists() && !QDir().mkpath(parent.absolutePath())) {
    setError(error_out, QStringLiteral("Cannot create audit log directory %1")
                            .arg(parent.absolutePath()));
    return false;
  }
#ifdef Q_OS_WIN
  // Refuse symlink or junction targets so a local attacker cannot redirect
  // audit appends onto an arbitrary file.
  if (info.isSymLink() || info.isJunction()) {
    setError(error_out, QStringLiteral("Refusing to append to symlinked audit "
                                       "log: %1")
                            .arg(cleaned));
    return false;
  }
  QFile file(cleaned);
  if (!file.open(QIODevice::WriteOnly | QIODevice::Append)) {
    setError(error_out, file.errorString());
    return false;
  }
  const bool written = file.write(line) == line.size() && file.flush();
  file.close();
  if (!written) {
    setError(error_out, QStringLiteral("Audit log write failed"));
    return false;
  }
  return true;
#else
  // Open atomically without following symlinks, verify the descriptor is a
  // regular file, clamp permissions to 0600, and write the full line cleanly.
  const QByteArray native = QFile::encodeName(cleaned);
  int flags = O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC;
#ifdef O_NOFOLLOW
  flags |= O_NOFOLLOW;
#endif
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg) -- POSIX open is variadic.
  const int fd = ::open(native.constData(), flags, 0600);
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  if (fd < 0) {
    setError(error_out, QStringLiteral("Cannot open audit log %1 (errno=%2)")
                            .arg(cleaned)
                            .arg(errno));
    return false;
  }
  struct stat st{};
  if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
    ::close(fd);
    setError(error_out,
             QStringLiteral("Audit log target is not a regular file"));
    return false;
  }
  (void)::fchmod(fd, 0600);
  QByteArrayView remaining(line);
  while (!remaining.isEmpty()) {
    const ssize_t n = ::write(fd, remaining.data(),
                              static_cast<std::size_t>(remaining.size()));
    if (n <= 0) {
      if (n < 0 && errno == EINTR) {
        continue;
      }
      ::close(fd);
      setError(error_out, QStringLiteral("Audit log write failed"));
      return false;
    }
    remaining = remaining.sliced(static_cast<qsizetype>(n));
  }
  ::close(fd);
  return true;
#endif
}

} // namespace chrome_control_mcp
