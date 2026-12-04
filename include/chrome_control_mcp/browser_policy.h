// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#pragma once

#include <QJsonObject>
#include <QString>
#include <QStringList>
#include <QVector>

#include <cstdint>

/// @file browser_policy.h
/// @brief Enterprise policy enforcement and structured JSONL audit logging:
/// origin allowlist/denylist, granular tool allow/deny lists, update lockout,
/// and secret-redacted JSONL audit records.
namespace chrome_control_mcp {

/// One parsed origin pattern (e.g. "https://app.example.com",
/// "https://*.example.com", "http://localhost:*", "*://internal.corp").
struct OriginRule {
  QString raw;
  QString scheme; // "http", "https", or "*"
  QString host;   // lowercase host or "*.domain.tld"
  int port{
      -1}; // -1 = default port for scheme, 0 = wildcard port ("*"), >0 = exact
};

/// Server-side origin allowlist/denylist policy.
/// Denylist always wins over allowlist. Any malformed entry in either list
/// fails closed so a misconfigured policy never silently widens access.
struct OriginPolicy {
  QVector<OriginRule> allowed;
  QVector<OriginRule> blocked;
  bool has_allowlist{false};
  bool fail_closed{false};
  QString parse_error;

  [[nodiscard]] bool active() const {
    return has_allowlist || !blocked.isEmpty() || fail_closed;
  }

  /// Parse comma-separated pattern lists from environment variables or config.
  [[nodiscard]] static OriginPolicy parse(const QString &allowed_csv,
                                          const QString &blocked_csv);
  [[nodiscard]] static OriginPolicy fromEnvironment();

  /// Check whether @p raw_url is allowed by this policy. Returns an empty
  /// string when allowed, or a clear denial message explaining why it was
  /// blocked.
  [[nodiscard]] QString checkUrl(const QString &raw_url) const;

  /// Serialize active allow/deny patterns for forwarding to the extension.
  [[nodiscard]] QJsonObject toWireJson() const;
};

/// Granular tool allowlist/denylist (`CHROME_CONTROL_MCP_DENY_TOOLS` /
/// `CHROME_CONTROL_MCP_ALLOW_TOOLS`). Supports exact tool names and trailing
/// `*` prefix globs (e.g. `browser_update_*`). Denylist always wins over
/// allowlist; a non-empty allowlist with no valid entries fails closed.
struct ToolFilterPolicy {
  QStringList allow_patterns;
  QStringList deny_patterns;
  bool has_allowlist{false};
  bool fail_closed{false};

  [[nodiscard]] static ToolFilterPolicy parse(const QString &allow_csv,
                                              const QString &deny_csv);
  [[nodiscard]] static ToolFilterPolicy fromEnvironment();

  [[nodiscard]] bool isAllowed(const QString &tool_name) const;
};

/// Extract any target URL or origin argument carried by a tool call so the
/// server can enforce OriginPolicy before dispatching to the browser.
[[nodiscard]] QString extractToolTargetUrl(const QString &tool_name,
                                           const QJsonObject &arguments);

/// One structured audit event appended as compact JSONL when
/// `CHROME_CONTROL_MCP_AUDIT_LOG` is configured.
struct AuditRecord {
  QString client;
  QString tool;
  qint64 tab_id{0};
  QString origin;
  bool ok{true};
  QString error;
  qint64 duration_ms{0};
};

/// Append @p record as one compact JSON line to @p log_path (creating parent
/// directories if needed, refusing symlink targets, and enforcing 0600 file
/// permissions on POSIX). Returns true on success.
bool appendAuditRecord(const QString &log_path, const AuditRecord &record,
                       QString *error_out = nullptr);

} // namespace chrome_control_mcp
