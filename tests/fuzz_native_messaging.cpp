// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// libFuzzer entry point exercising the C++ untrusted-input parsers:
// Chrome Native Messaging framing, MCP JSON-RPC 2.0 line decoding, and the
// browser tool contract validators (navigation URLs, filenames, regex search).

#include "chrome_control_mcp/browser_contract.h"
#include "chrome_control_mcp/mcp_jsonrpc.h"
#include "chrome_control_mcp/native_messaging.h"

#include <QByteArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QString>

#include <algorithm>
#include <cstddef>
#include <cstdint>

namespace {

constexpr size_t kMaxFuzzInputBytes = 64 * 1024;

} // namespace

extern "C" int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
  if (data == nullptr || size == 0) {
    return 0;
  }
  const size_t bounded = std::min(size, kMaxFuzzInputBytes);
  const QByteArray raw(reinterpret_cast<const char *>(data),
                       static_cast<qsizetype>(bounded));

  // 1. Native messaging wire framing and JSON object decoding.
  const chrome_control_mcp::NativeFrame frame =
      chrome_control_mcp::parseFrame(raw);
  if (frame.status == chrome_control_mcp::NativeFrame::Status::Ok) {
    (void)chrome_control_mcp::encodeFrame(frame.message);
  }
  QJsonObject body_object;
  QString body_error;
  (void)chrome_control_mcp::parseFrameBody(raw, &body_object, &body_error);

  // 2. MCP stdio JSON-RPC 2.0 line parser.
  QString rpc_error;
  (void)chrome_control_mcp::mcp::parseJsonLine(raw, &rpc_error);

  // 3. Browser contract validators for untrusted tool arguments.
  const QString text = QString::fromUtf8(raw);
  const QJsonObject empty_refs;
  (void)chrome_control_mcp::browser::buildExtensionCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{{QStringLiteral("url"), text}}, empty_refs);
  (void)chrome_control_mcp::browser::buildExtensionCommand(
      QStringLiteral("browser_download"),
      QJsonObject{
          {QStringLiteral("url"), QStringLiteral("https://example.com")},
          {QStringLiteral("filename"), text}},
      empty_refs);
  (void)chrome_control_mcp::browser::buildExtensionCommand(
      QStringLiteral("browser_record_start"),
      QJsonObject{{QStringLiteral("filename"), text}}, empty_refs);

  chrome_control_mcp::browser::FindQuery query;
  (void)chrome_control_mcp::browser::findQueryFrom(
      QJsonObject{{QStringLiteral("regex"), text}}, &query);

  // Also feed arbitrary decoded JSON objects into buildExtensionCommand.
  const QJsonDocument doc = QJsonDocument::fromJson(raw);
  if (doc.isObject()) {
    (void)chrome_control_mcp::browser::buildExtensionCommand(
        QStringLiteral("browser_click"), doc.object(), empty_refs);
  }
  return 0;
}
