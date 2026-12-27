// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#pragma once

#include <QJsonArray>
#include <QJsonObject>
#include <QString>

/// @file mcp_tools.h
/// @brief Native, in-tree implementation of the desktop MCP tool surface.
///
/// Platform-specific desktop tools are backed by native operating-system APIs;
/// browser tools remain portable through Chrome's DevTools Protocol.
namespace chrome_control_mcp {

/// One tool invocation result. `text` is the (usually JSON) payload surfaced to
/// the model as MCP text content; `is_error` marks a failed call so the
/// transport sets the MCP `isError` flag rather than pretending success.
/// `image_base64` (with `image_mime`) is an optional binary image -- a browser
/// screenshot -- returned as an MCP `image` content block instead of a base64
/// blob buried in text; empty means the result is text only. `note` is what the
/// server adds about the call itself, sent as a text block of its own so that
/// `text` stays the JSON it was.
struct ToolResult {
  QString text;
  bool is_error{false};
  QString image_base64;
  QString image_mime;
  QString note{};
};

/// The static tool catalog returned by `tools/list`: one object per tool with
/// `name`, `description`, and a JSON-Schema `inputSchema`. Shape mirrors the
/// tools the external server advertised so the model sees a stable interface.
[[nodiscard]] QJsonArray toolCatalog();

/// Dispatch a `tools/call` by name. An unknown name yields an error ToolResult
/// (never a crash) so a mistaken model call degrades cleanly.
[[nodiscard]] ToolResult invokeTool(const QString &name,
                                    const QJsonObject &arguments);

/// browser_extension_status, with what the live connection says about the
/// running versions (BrowserControl::connectionVersions) under `running`.
/// invokeTool's own browser_extension_status, which has no connection to ask,
/// is this with an empty @p running, which leaves the field out.
[[nodiscard]] ToolResult browserExtensionStatus(const QJsonObject &running);

/// The tool that runs several others in one call. It is answered by the MCP
/// layer (mcp_dispatch.cpp), which holds each step to the policy that applies
/// to it alone.
inline constexpr QLatin1StringView kBatchTool{"browser_batch"};
/// The most steps one batch takes.
inline constexpr int kMaxBatchSteps = 25;

/// Server identity for `initialize.serverInfo`.
[[nodiscard]] QString serverName();
[[nodiscard]] QString serverVersion();

} // namespace chrome_control_mcp
