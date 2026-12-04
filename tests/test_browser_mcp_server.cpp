// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_control.h"
#include "chrome_control_mcp/browser_extension_installer.h"
#include "chrome_control_mcp/browser_policy.h"
#include "chrome_control_mcp/mcp_dispatch.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <QTemporaryDir>
#include <QtTest/QtTest>

using namespace chrome_control_mcp;

namespace {

QJsonObject request(const QString &method, const QJsonValue &id,
                    const QJsonObject &params = {}) {
  QJsonObject value{{QStringLiteral("jsonrpc"), QStringLiteral("2.0")},
                    {QStringLiteral("method"), method}};
  if (!id.isUndefined()) {
    value.insert(QStringLiteral("id"), id);
  }
  if (!params.isEmpty()) {
    value.insert(QStringLiteral("params"), params);
  }
  return value;
}

QJsonObject toolCall(const QString &name,
                     const QJsonValue &arguments = QJsonObject{}) {
  return request(QStringLiteral("tools/call"), 3,
                 QJsonObject{{QStringLiteral("name"), name},
                             {QStringLiteral("arguments"), arguments}});
}

QSet<QString> catalogNames(const QJsonObject &response) {
  QSet<QString> names;
  const QJsonArray tools = response.value(QStringLiteral("result"))
                               .toObject()
                               .value(QStringLiteral("tools"))
                               .toArray();
  for (const QJsonValue &value : tools) {
    names.insert(value.toObject().value(QStringLiteral("name")).toString());
  }
  return names;
}

} // namespace

class BrowserMcpServerTests : public QObject {
  Q_OBJECT

private slots:
  void initializeReportsStandaloneIdentity();
  void initializeNegotiatesSupportedProtocolVersions();
  void allToolsCarryConsistentMcp2025Annotations();
  void progressNotificationAndCooperativeCancellationWork();
  void initializeCarriesClientAgnosticInstructions();
  void initializeHandsTheSanitizedClientNameToBrowserControl();
  void releaseIsAdvertisedAndNotReadOnly();
  void fullCatalogContainsEveryBrowserAndInstallerTool();
  void coreToolsetFiltersCatalogAndCalls();
  void readOnlyCatalogFiltersMutatingTools();
  void readOnlyRefusesAPresentationScreenshot();
  void catalogStaysWithinItsBudgetAndStable();
  void updateToolsAreServedNativelyNotThroughTheBridge();
  void notificationGetsNoResponse();
  void malformedEnvelopeIsRejected();
  void nonObjectArgumentsAreRejected();
  void installerStatusReturnsMcpContent();
  void imageResultUsesMcpImageBlock();
  void noticeIsABlockOfItsOwnAfterTheReply();
  void extensionStatusSaysWhatChromeIsRunning();
  void redactionHandlesEscapedJsonAndCompoundSecretKeys();
  void batch6_originToolUpdatePoliciesAuditLogAndMultiBrowser();
};

void BrowserMcpServerTests::initializeReportsStandaloneIdentity() {
  const auto response = handleRequest(request(QStringLiteral("initialize"), 1));
  QVERIFY(response.has_value());
  const QJsonObject result =
      response->value(QStringLiteral("result")).toObject();
  QCOMPARE(result.value(QStringLiteral("protocolVersion")).toString(),
           QStringLiteral("2025-06-18"));
  QCOMPARE(result.value(QStringLiteral("serverInfo"))
               .toObject()
               .value(QStringLiteral("name"))
               .toString(),
           QStringLiteral("chrome-control-mcp"));
}

void BrowserMcpServerTests::initializeNegotiatesSupportedProtocolVersions() {
  for (const QString &version :
       {QStringLiteral("2025-06-18"), QStringLiteral("2025-03-26"),
        QStringLiteral("2024-11-05")}) {
    const auto response = handleRequest(
        request(QStringLiteral("initialize"), 1,
                QJsonObject{{QStringLiteral("protocolVersion"), version}}));
    QVERIFY(response.has_value());
    QCOMPARE(response->value(QStringLiteral("result"))
                 .toObject()
                 .value(QStringLiteral("protocolVersion"))
                 .toString(),
             version);
  }
  // An unrecognized/future client version falls back to our latest supported
  // revision (2025-06-18).
  const auto future =
      handleRequest(request(QStringLiteral("initialize"), 1,
                            QJsonObject{{QStringLiteral("protocolVersion"),
                                         QStringLiteral("2099-01-01")}}));
  QVERIFY(future.has_value());
  QCOMPARE(future->value(QStringLiteral("result"))
               .toObject()
               .value(QStringLiteral("protocolVersion"))
               .toString(),
           QStringLiteral("2025-06-18"));
}

void BrowserMcpServerTests::allToolsCarryConsistentMcp2025Annotations() {
  BrowserControl browser;
  const auto response =
      handleRequest(request(QStringLiteral("tools/list"), 2), &browser);
  QVERIFY(response.has_value());
  const QJsonArray tools = response->value(QStringLiteral("result"))
                               .toObject()
                               .value(QStringLiteral("tools"))
                               .toArray();
  QCOMPARE(tools.size(), 56);
  for (const QJsonValue entry : tools) {
    const QJsonObject tool = entry.toObject();
    const QString name = tool.value(QStringLiteral("name")).toString();
    QVERIFY2(tool.value(QStringLiteral("annotations")).isObject(),
             qPrintable(name));
    const QJsonObject ann =
        tool.value(QStringLiteral("annotations")).toObject();
    QVERIFY2(!ann.value(QStringLiteral("title")).toString().isEmpty(),
             qPrintable(name));
    QVERIFY2(ann.value(QStringLiteral("readOnlyHint")).isBool(),
             qPrintable(name));
    QVERIFY2(ann.value(QStringLiteral("destructiveHint")).isBool(),
             qPrintable(name));
    QVERIFY2(ann.value(QStringLiteral("idempotentHint")).isBool(),
             qPrintable(name));
    QVERIFY2(ann.value(QStringLiteral("openWorldHint")).isBool(),
             qPrintable(name));
    const bool read_only = mcpToolIsReadOnly(name);
    QCOMPARE(ann.value(QStringLiteral("readOnlyHint")).toBool(), read_only);
    if (read_only) {
      QCOMPARE(ann.value(QStringLiteral("destructiveHint")).toBool(), false);
      QCOMPARE(ann.value(QStringLiteral("idempotentHint")).toBool(), true);
    }
  }
}

void BrowserMcpServerTests::
    progressNotificationAndCooperativeCancellationWork() {
  const QJsonObject notif =
      makeProgressNotification(QJsonValue(QStringLiteral("tok-9")), 3.0, 10.0,
                               QStringLiteral("Uploading report.pdf (3/10)"));
  QCOMPARE(notif.value(QStringLiteral("jsonrpc")).toString(),
           QStringLiteral("2.0"));
  QCOMPARE(notif.value(QStringLiteral("method")).toString(),
           QStringLiteral("notifications/progress"));
  const QJsonObject params = notif.value(QStringLiteral("params")).toObject();
  QCOMPARE(params.value(QStringLiteral("progressToken")).toString(),
           QStringLiteral("tok-9"));
  QCOMPARE(params.value(QStringLiteral("progress")).toDouble(), 3.0);
  QCOMPARE(params.value(QStringLiteral("total")).toDouble(), 10.0);
  QCOMPARE(params.value(QStringLiteral("message")).toString(),
           QStringLiteral("Uploading report.pdf (3/10)"));

  // Optional total and message are omitted when absent.
  const QJsonObject bare = makeProgressNotification(QJsonValue(7), 5000.0);
  const QJsonObject bare_params =
      bare.value(QStringLiteral("params")).toObject();
  QCOMPARE(bare_params.value(QStringLiteral("progressToken")).toInt(), 7);
  QVERIFY(!bare_params.contains(QStringLiteral("total")));
  QVERIFY(!bare_params.contains(QStringLiteral("message")));

  // A cancelled call suppresses its JSON-RPC response per MCP 2025.
  McpCallContext ctx;
  ctx.cancelled = std::make_shared<std::atomic<bool>>(true);
  const auto suppressed = handleRequest(
      toolCall(QStringLiteral("browser_update_status")), nullptr, {}, ctx);
  QVERIFY(!suppressed.has_value());
}

// MCP `instructions` reach whatever client connects, so they say how the tools
// fit together when agents share the server or the browser -- and name no
// client, because any of them may be the one reading.
void BrowserMcpServerTests::initializeCarriesClientAgnosticInstructions() {
  const auto response = handleRequest(request(QStringLiteral("initialize"), 1));
  QVERIFY(response.has_value());
  const QString instructions = response->value(QStringLiteral("result"))
                                   .toObject()
                                   .value(QStringLiteral("instructions"))
                                   .toString();
  QVERIFY(!instructions.isEmpty());
  for (const QString &needed : {
           QStringLiteral("browser_new_tab"),
           QStringLiteral("tab_id"),
           QStringLiteral("bound to the tab"),
           QStringLiteral("agent"),
           QStringLiteral("refused"),
           QStringLiteral("browser_upload"),
           QStringLiteral("browser_clipboard"),
           QStringLiteral("never the system clipboard"),
           // A version notice is for the user, who alone can act on it.
           QStringLiteral("tell the user what it says"),
           // Which Chrome profile a tab opens in is the agent's to choose.
           QStringLiteral("browser_new_tab's profile"),
           QStringLiteral("browser_release"),
           QStringLiteral("handed back"),
           // Find before a whole snapshot: the cheap way to an element.
           QStringLiteral("browser_find"),
           QStringLiteral("keep_open:true"),
       }) {
    QVERIFY2(instructions.contains(needed), qPrintable(needed));
  }
  // The cheapest look first: find an element by name, see the layout in a
  // screenshot, and take a whole snapshot only when the structure is needed.
  const qsizetype find = instructions.indexOf(QStringLiteral("browser_find"));
  const qsizetype screenshot =
      instructions.indexOf(QStringLiteral("browser_screenshot"));
  const qsizetype snapshot = instructions.indexOf(
      QStringLiteral("a whole browser_snapshot only when"));
  QVERIFY(find >= 0);
  QVERIFY(screenshot > find);
  QVERIFY(snapshot > screenshot);
  for (const QString &client : {
           QStringLiteral("Claude"),
           QStringLiteral("Codex"),
           QStringLiteral("Copilot"),
           QStringLiteral("Cursor"),
           QStringLiteral("Anthropic"),
           QStringLiteral("OpenAI"),
       }) {
    QVERIFY2(!instructions.contains(client, Qt::CaseInsensitive),
             qPrintable(client));
  }
  // Claude Code cuts server instructions at 4,096 characters.
  QVERIFY(instructions.size() <= 4096);
}

// clientInfo.name titles the tab group the extension marks this session's tabs
// with, so it is captured at initialize -- through the same sanitizer the
// frames use -- and a re-initialize without one clears it.
void BrowserMcpServerTests::
    initializeHandsTheSanitizedClientNameToBrowserControl() {
  BrowserControl browser;
  QVERIFY(browser.clientName().isEmpty());
  const auto named = handleRequest(
      request(QStringLiteral("initialize"), 1,
              QJsonObject{{QStringLiteral("clientInfo"),
                           QJsonObject{{QStringLiteral("name"),
                                        QStringLiteral("\u0007 my-client\n "
                                                       "with a name far too "
                                                       "long to keep")},
                                       {QStringLiteral("version"),
                                        QStringLiteral("1")}}}}),
      &browser);
  QVERIFY(named.has_value());
  QCOMPARE(browser.clientName(),
           QStringLiteral("my-client with a name far too lo"));

  const auto unnamed = handleRequest(
      request(QStringLiteral("initialize"), 2,
              QJsonObject{{QStringLiteral("clientInfo"),
                           QJsonObject{{QStringLiteral("name"), 42}}}}),
      &browser);
  QVERIFY(unnamed.has_value());
  QVERIFY(browser.clientName().isEmpty());
}

void BrowserMcpServerTests::releaseIsAdvertisedAndNotReadOnly() {
  QVERIFY(!mcpToolIsReadOnly(QStringLiteral("browser_release")));
  BrowserControl browser;
  const auto full =
      handleRequest(request(QStringLiteral("tools/list"), 2), &browser);
  QVERIFY(full.has_value());
  QVERIFY(catalogNames(*full).contains(QStringLiteral("browser_release")));

  McpServerPolicy policy;
  policy.read_only_profile = true;
  const auto readOnly =
      handleRequest(request(QStringLiteral("tools/list"), 3), &browser, policy);
  QVERIFY(readOnly.has_value());
  QVERIFY(!catalogNames(*readOnly).contains(QStringLiteral("browser_release")));
  const auto refused = handleRequest(
      toolCall(QStringLiteral("browser_release")), &browser, policy);
  QVERIFY(refused.has_value());
  QCOMPARE(refused->value(QStringLiteral("error"))
               .toObject()
               .value(QStringLiteral("code"))
               .toInt(),
           -32602);
}

// A client keeps the catalog as part of every prompt and caches it as a
// prefix, so it is held to a byte budget -- 1.11.1's was 44,965 bytes for 53
// tools; 1.12.0 cut it to 43,500; 1.15.0 raised it to 46,000 for
// browser_fill_form, if_changed and the snapshot an action can return -- and
// must be the same bytes every time it is listed.
void BrowserMcpServerTests::catalogStaysWithinItsBudgetAndStable() {
  BrowserControl browser;
  const auto first =
      handleRequest(request(QStringLiteral("tools/list"), 2), &browser);
  const auto second =
      handleRequest(request(QStringLiteral("tools/list"), 3), &browser);
  QVERIFY(first.has_value() && second.has_value());
  const QByteArray listed = QJsonDocument(first->value(QStringLiteral("result"))
                                              .toObject()
                                              .value(QStringLiteral("tools"))
                                              .toArray())
                                .toJson(QJsonDocument::Compact);
  const QByteArray again = QJsonDocument(second->value(QStringLiteral("result"))
                                             .toObject()
                                             .value(QStringLiteral("tools"))
                                             .toArray())
                               .toJson(QJsonDocument::Compact);
  QCOMPARE(listed, again);
  QVERIFY2(listed.size() <= 46000, qPrintable(QString::number(listed.size())));
}

void BrowserMcpServerTests::fullCatalogContainsEveryBrowserAndInstallerTool() {
  BrowserControl browser;
  const auto response =
      handleRequest(request(QStringLiteral("tools/list"), 2), &browser);
  QVERIFY(response.has_value());
  const QSet<QString> names = catalogNames(*response);
  QCOMPARE(names.size(), 56);
  for (const QString &expected : {
           QStringLiteral("browser_navigate"),
           QStringLiteral("browser_snapshot"),
           QStringLiteral("browser_frames"),
           QStringLiteral("browser_click"),
           QStringLiteral("browser_type"),
           QStringLiteral("browser_screenshot"),
           QStringLiteral("browser_tabs"),
           QStringLiteral("browser_download"),
           QStringLiteral("browser_cookies"),
           QStringLiteral("browser_print"),
           QStringLiteral("browser_extension_install"),
           QStringLiteral("browser_extension_uninstall"),
           QStringLiteral("browser_extension_status"),
           QStringLiteral("browser_update_status"),
           QStringLiteral("browser_update_check"),
           QStringLiteral("browser_update_apply"),
       }) {
    QVERIFY2(names.contains(expected), qPrintable(expected));
  }
}

void BrowserMcpServerTests::updateToolsAreServedNativelyNotThroughTheBridge() {
  // browser_update_* shares the browser_ prefix but needs no browser. Routed to
  // the bridge it would answer "browser not connected" for a question about
  // this program's own install -- which is exactly when someone reaches for it.
  BrowserControl browser;
  const auto response = handleRequest(
      toolCall(QStringLiteral("browser_update_status")), &browser);
  QVERIFY(response.has_value());
  const QJsonObject result =
      response->value(QStringLiteral("result")).toObject();
  QVERIFY(!result.value(QStringLiteral("isError")).toBool());
  const QString text = result.value(QStringLiteral("content"))
                           .toArray()
                           .at(0)
                           .toObject()
                           .value(QStringLiteral("text"))
                           .toString();
  const QJsonObject facts = QJsonDocument::fromJson(text.toUtf8()).object();
  QVERIFY(facts.contains(QStringLiteral("install_root")));
  QVERIFY(facts.contains(QStringLiteral("installed_versions")));
  QCOMPARE(facts.value(QStringLiteral("version")).toString(), serverVersion());
}

void BrowserMcpServerTests::coreToolsetFiltersCatalogAndCalls() {
  BrowserControl browser;
  McpServerPolicy core_policy;
  core_policy.core_toolset = true;
  const auto response = handleRequest(request(QStringLiteral("tools/list"), 20),
                                      &browser, core_policy);
  QVERIFY(response.has_value());
  const QSet<QString> names = catalogNames(*response);
  QCOMPARE(names.size(), 22);
  QVERIFY(names.contains(QStringLiteral("browser_navigate")));
  QVERIFY(names.contains(QStringLiteral("browser_find")));
  QVERIFY(names.contains(QStringLiteral("browser_snapshot")));
  QVERIFY(names.contains(QStringLiteral("browser_click")));
  QVERIFY(names.contains(QStringLiteral("browser_fill_form")));
  QVERIFY(names.contains(QStringLiteral("browser_release")));
  QVERIFY(!names.contains(QStringLiteral("browser_cookies")));
  QVERIFY(!names.contains(QStringLiteral("browser_emulate")));
  QVERIFY(!names.contains(QStringLiteral("browser_record_start")));

  const auto refused = handleRequest(
      toolCall(QStringLiteral("browser_emulate")), &browser, core_policy);
  QVERIFY(refused.has_value());
  QCOMPARE(refused->value(QStringLiteral("error"))
               .toObject()
               .value(QStringLiteral("code"))
               .toInt(),
           -32602);

  // Core + read_only intersects cleanly to the 6 core read-only tools.
  core_policy.read_only_profile = true;
  const auto ro_core = handleRequest(request(QStringLiteral("tools/list"), 21),
                                     &browser, core_policy);
  QVERIFY(ro_core.has_value());
  const QSet<QString> ro_names = catalogNames(*ro_core);
  QCOMPARE(ro_names.size(), 6);
  QVERIFY(ro_names.contains(QStringLiteral("browser_find")));
  QVERIFY(ro_names.contains(QStringLiteral("browser_snapshot")));
  QVERIFY(ro_names.contains(QStringLiteral("browser_read")));
  QVERIFY(ro_names.contains(QStringLiteral("browser_screenshot")));
  QVERIFY(ro_names.contains(QStringLiteral("browser_tabs")));
  QVERIFY(ro_names.contains(QStringLiteral("browser_wait_for")));
}

void BrowserMcpServerTests::readOnlyCatalogFiltersMutatingTools() {
  BrowserControl browser;
  McpServerPolicy policy;
  policy.read_only_profile = true;
  const auto response =
      handleRequest(request(QStringLiteral("tools/list"), 2), &browser, policy);
  QVERIFY(response.has_value());
  const QSet<QString> names = catalogNames(*response);
  QCOMPARE(names.size(), 16);
  QVERIFY(names.contains(QStringLiteral("browser_snapshot")));
  QVERIFY(names.contains(QStringLiteral("browser_find")));
  QVERIFY(names.contains(QStringLiteral("browser_frames")));
  QVERIFY(names.contains(QStringLiteral("browser_extension_status")));
  QVERIFY(names.contains(QStringLiteral("browser_update_check")));
  QVERIFY(names.contains(QStringLiteral("browser_update_status")));
  // Reporting what the page already said and already fetched changes nothing
  // about the page, so both belong in a profile whose whole promise is that it
  // cannot.
  QVERIFY(names.contains(QStringLiteral("browser_console")));
  QVERIFY(names.contains(QStringLiteral("browser_network")));
  QVERIFY(!names.contains(QStringLiteral("browser_click")));
  QVERIFY(!names.contains(QStringLiteral("browser_extension_install")));
  // Installing a release is a mutating, process-replacing action, so the
  // read-only profile must hide it even though its two companions are safe.
  QVERIFY(!names.contains(QStringLiteral("browser_update_apply")));
  const auto refused = handleRequest(toolCall(QStringLiteral("browser_click")),
                                     &browser, policy);
  QVERIFY(refused.has_value());
  QCOMPARE(refused->value(QStringLiteral("error"))
               .toObject()
               .value(QStringLiteral("code"))
               .toInt(),
           -32602);
}

void BrowserMcpServerTests::notificationGetsNoResponse() {
  const auto response = handleRequest(request(
      QStringLiteral("notifications/initialized"), QJsonValue::Undefined));
  QVERIFY(!response.has_value());
}

void BrowserMcpServerTests::malformedEnvelopeIsRejected() {
  QJsonObject malformed{
      {QStringLiteral("jsonrpc"), QStringLiteral("1.0")},
      {QStringLiteral("id"), 8},
      {QStringLiteral("method"), QStringLiteral("tools/list")}};
  const auto response = handleRequest(malformed);
  QVERIFY(response.has_value());
  QCOMPARE(response->value(QStringLiteral("error"))
               .toObject()
               .value(QStringLiteral("code"))
               .toInt(),
           -32600);
}

void BrowserMcpServerTests::nonObjectArgumentsAreRejected() {
  const auto response = handleRequest(toolCall(
      QStringLiteral("browser_extension_status"), QStringLiteral("bad")));
  QVERIFY(response.has_value());
  QCOMPARE(response->value(QStringLiteral("error"))
               .toObject()
               .value(QStringLiteral("code"))
               .toInt(),
           -32602);
}

void BrowserMcpServerTests::installerStatusReturnsMcpContent() {
  const auto response =
      handleRequest(toolCall(QStringLiteral("browser_extension_status")));
  QVERIFY(response.has_value());
  const QJsonObject result =
      response->value(QStringLiteral("result")).toObject();
  QCOMPARE(result.value(QStringLiteral("isError")).toBool(true), false);
  const QJsonArray content = result.value(QStringLiteral("content")).toArray();
  QCOMPARE(content.size(), 1);
  const QJsonObject payload =
      QJsonDocument::fromJson(content.first()
                                  .toObject()
                                  .value(QStringLiteral("text"))
                                  .toString()
                                  .toUtf8())
          .object();
  QCOMPARE(payload.value(QStringLiteral("extension_id")).toString(),
           QString::fromLatin1(kBrowserExtensionId));
  // The Chrome Web Store build has an id of its own; both are reported so a
  // user can tell which one is installed.
  QCOMPARE(payload.value(QStringLiteral("store_extension_id")).toString(),
           QString::fromLatin1(kStoreExtensionId));
  QVERIFY(payload.contains(QStringLiteral("state")));
}

void BrowserMcpServerTests::imageResultUsesMcpImageBlock() {
  const QJsonObject result =
      toolCallResult({.text = QStringLiteral("captured"),
                      .is_error = false,
                      .image_base64 = QStringLiteral("YWJj"),
                      .image_mime = QStringLiteral("image/png")});
  const QJsonArray content = result.value(QStringLiteral("content")).toArray();
  QCOMPARE(content.size(), 2);
  QCOMPARE(content.first().toObject().value(QStringLiteral("type")).toString(),
           QStringLiteral("image"));
  QCOMPARE(content.last().toObject().value(QStringLiteral("text")).toString(),
           QStringLiteral("captured"));
}

void BrowserMcpServerTests::noticeIsABlockOfItsOwnAfterTheReply() {
  const ToolResult reply{.text = QStringLiteral("{\"ok\":true}"),
                         .is_error = false,
                         .image_base64 = {},
                         .image_mime = {}};
  // No notice: exactly the one block it always was.
  const QJsonArray plain =
      toolCallResult(reply).value(QStringLiteral("content")).toArray();
  QCOMPARE(plain.size(), 1);

  // A notice comes last and on its own, so the reply's JSON still parses.
  const QJsonObject told =
      toolCallResult(reply, QStringLiteral("Note: reload the extension."));
  const QJsonArray content = told.value(QStringLiteral("content")).toArray();
  QCOMPARE(content.size(), 2);
  QVERIFY(QJsonDocument::fromJson(content.first()
                                      .toObject()
                                      .value(QStringLiteral("text"))
                                      .toString()
                                      .toUtf8())
              .isObject());
  QCOMPARE(content.last().toObject().value(QStringLiteral("type")).toString(),
           QStringLiteral("text"));
  QCOMPARE(content.last().toObject().value(QStringLiteral("text")).toString(),
           QStringLiteral("Note: reload the extension."));
  QCOMPARE(told.value(QStringLiteral("isError")).toBool(true), false);
}

void BrowserMcpServerTests::extensionStatusSaysWhatChromeIsRunning() {
  // With a browser facade, the status asks the connection -- here, none yet.
  BrowserControl browser;
  const auto response = handleRequest(
      toolCall(QStringLiteral("browser_extension_status")), &browser);
  QVERIFY(response.has_value());
  const QJsonObject payload =
      QJsonDocument::fromJson(response->value(QStringLiteral("result"))
                                  .toObject()
                                  .value(QStringLiteral("content"))
                                  .toArray()
                                  .first()
                                  .toObject()
                                  .value(QStringLiteral("text"))
                                  .toString()
                                  .toUtf8())
          .object();
  QVERIFY(payload.contains(QStringLiteral("state")));
  const QJsonObject running =
      payload.value(QStringLiteral("running")).toObject();
  QCOMPARE(running.value(QStringLiteral("connected")).toBool(true), false);
  QCOMPARE(running.value(QStringLiteral("connections")).toInt(-1), 0);
  QCOMPARE(running.value(QStringLiteral("server_version")).toString(),
           QString::fromLatin1(kBrowserExtensionVersion));
  QVERIFY(running.value(QStringLiteral("extension_version")).isNull());
  QVERIFY(running.value(QStringLiteral("installed_version")).isNull());

  // Under the read-only profile too: it is one of the tools that only looks.
  McpServerPolicy policy;
  policy.read_only_profile = true;
  const auto read_only = handleRequest(
      toolCall(QStringLiteral("browser_extension_status")), &browser, policy);
  QVERIFY(read_only.has_value());
  QVERIFY(read_only->contains(QStringLiteral("result")));
}

// browser_screenshot only looks, so the read-only profile lists it -- but a
// presentation screenshot writes a file, and that use of it is refused there,
// by its argument, before anything reaches the browser.
void BrowserMcpServerTests::readOnlyRefusesAPresentationScreenshot() {
  BrowserControl browser;
  McpServerPolicy policy;
  policy.read_only_profile = true;
  const auto refused =
      handleRequest(toolCall(QStringLiteral("browser_screenshot"),
                             QJsonObject{{QStringLiteral("purpose"),
                                          QStringLiteral("presentation")}}),
                    &browser, policy);
  QVERIFY(refused.has_value());
  const QJsonObject error = refused->value(QStringLiteral("error")).toObject();
  QCOMPARE(error.value(QStringLiteral("code")).toInt(), -32602);
  QVERIFY(error.value(QStringLiteral("message"))
              .toString()
              .contains(QStringLiteral("saves a file")));
}

void BrowserMcpServerTests::redactionHandlesEscapedJsonAndCompoundSecretKeys() {
  const QString escaped_json = QStringLiteral(
      R"({"password":"s3cr3t","nested":"{\"access_token\":\"tok_123\"}"})");
  const QString redacted_json = redactMcpSensitiveText(escaped_json);
  QVERIFY(!redacted_json.contains(QStringLiteral("s3cr3t")));
  QVERIFY(!redacted_json.contains(QStringLiteral("tok_123")));
  QVERIFY(redacted_json.contains(QStringLiteral("[REDACTED]")));

  const QString headers = QStringLiteral(
      "Authorization: Basic dXNlcjpwYXNz\nAuthorization: Bearer abc.def_123\n"
      "apiKey=\"my secret key\" clientSecret=xyz987");
  const QString redacted_headers = redactMcpSensitiveText(headers);
  QVERIFY(!redacted_headers.contains(QStringLiteral("dXNlcjpwYXNz")));
  QVERIFY(!redacted_headers.contains(QStringLiteral("abc.def_123")));
  QVERIFY(!redacted_headers.contains(QStringLiteral("my secret key")));
  QVERIFY(!redacted_headers.contains(QStringLiteral("xyz987")));

  // Ordinary English prose containing the word "basic" must not be redacted.
  const QString prose = QStringLiteral("This is a basic example sentence.");
  QCOMPARE(redactMcpSensitiveText(prose), prose);
}

void BrowserMcpServerTests::
    batch6_originToolUpdatePoliciesAuditLogAndMultiBrowser() {
  // 1. OriginPolicy: exact, wildcard subdomain, wildcard port, scheme wildcard,
  // denylist precedence, and fail-closed on malformed rule.
  const OriginPolicy origin_policy = OriginPolicy::parse(
      QStringLiteral(
          "https://app.example.com,https://*.internal.corp,http://localhost:*"),
      QStringLiteral("https://secret.internal.corp"));
  QVERIFY(origin_policy.active());
  QVERIFY(!origin_policy.fail_closed);
  QVERIFY(origin_policy.checkUrl(QStringLiteral("https://app.example.com/home"))
              .isEmpty());
  QVERIFY(origin_policy.checkUrl(QStringLiteral("https://api.internal.corp/v1"))
              .isEmpty());
  QVERIFY(origin_policy.checkUrl(QStringLiteral("http://localhost:8080/test"))
              .isEmpty());
  QVERIFY(!origin_policy
               .checkUrl(QStringLiteral("https://secret.internal.corp/admin"))
               .isEmpty());
  QVERIFY(!origin_policy.checkUrl(QStringLiteral("https://evil.example.org/"))
               .isEmpty());
  QVERIFY(
      !origin_policy.checkUrl(QStringLiteral("file:///etc/passwd")).isEmpty());

  const OriginPolicy malformed =
      OriginPolicy::parse(QStringLiteral("https://*,not-a-url"), {});
  QVERIFY(malformed.fail_closed);
  QVERIFY(
      !malformed.checkUrl(QStringLiteral("https://app.example.com")).isEmpty());

  // 2. Server-side enforcement in handleRequest: origin denial + tool
  // deny/allow
  // + disable_updates + structured JSONL audit log with secret redaction.
  QTemporaryDir temp_dir;
  QVERIFY(temp_dir.isValid());
  const QString audit_path =
      temp_dir.filePath(QStringLiteral("audit/events.jsonl"));

  BrowserControl browser;
  McpServerPolicy policy;
  policy.origin_policy = origin_policy;
  policy.disable_updates = true;
  policy.tool_filter = ToolFilterPolicy::parse(
      {}, QStringLiteral("browser_cookies,browser_storage"));
  policy.audit_log_path = audit_path;

  const auto listed = handleRequest(request(QStringLiteral("tools/list"), 40),
                                    &browser, policy);
  QVERIFY(listed.has_value());
  const QSet<QString> names = catalogNames(*listed);
  QVERIFY(!names.contains(QStringLiteral("browser_cookies")));
  QVERIFY(!names.contains(QStringLiteral("browser_storage")));
  QVERIFY(!names.contains(QStringLiteral("browser_update_apply")));
  QVERIFY(!names.contains(QStringLiteral("browser_update_check")));
  QVERIFY(names.contains(QStringLiteral("browser_update_status")));
  QVERIFY(names.contains(QStringLiteral("browser_navigate")));

  // Denied tool call is rejected with -32602 and logged.
  const auto denied_tool = handleRequest(
      toolCall(QStringLiteral("browser_cookies"),
               QJsonObject{{QStringLiteral("action"), QStringLiteral("get")},
                           {QStringLiteral("url"),
                            QStringLiteral("https://app.example.com")}}),
      &browser, policy);
  QVERIFY(denied_tool.has_value());
  QCOMPARE(denied_tool->value(QStringLiteral("error"))
               .toObject()
               .value(QStringLiteral("code"))
               .toInt(),
           -32602);

  // Blocked origin on browser_navigate is refused server-side before bridge.
  const auto blocked_nav = handleRequest(
      toolCall(QStringLiteral("browser_navigate"),
               QJsonObject{{QStringLiteral("url"),
                            QStringLiteral("https://secret.internal.corp/")},
                           {QStringLiteral("tab_id"), 7}}),
      &browser, policy);
  QVERIFY(blocked_nav.has_value());
  const QJsonObject nav_result =
      blocked_nav->value(QStringLiteral("result")).toObject();
  QVERIFY(nav_result.value(QStringLiteral("isError")).toBool());
  QVERIFY(nav_result.value(QStringLiteral("content"))
              .toArray()
              .at(0)
              .toObject()
              .value(QStringLiteral("text"))
              .toString()
              .contains(QStringLiteral("blocked")));

  // Verify JSONL audit log wrote both events cleanly with expected schema.
  QFile audit_file(audit_path);
  QVERIFY(audit_file.open(QIODevice::ReadOnly));
  const QList<QByteArray> lines = audit_file.readAll().trimmed().split('\n');
  QCOMPARE(lines.size(), 2);
  const QJsonObject second = QJsonDocument::fromJson(lines.at(1)).object();
  QCOMPARE(second.value(QStringLiteral("tool")).toString(),
           QStringLiteral("browser_navigate"));
  QCOMPARE(second.value(QStringLiteral("ok")).toBool(true), false);
  QCOMPARE(second.value(QStringLiteral("tab_id")).toInt(), 7);
  QCOMPARE(second.value(QStringLiteral("origin")).toString(),
           QStringLiteral("https://secret.internal.corp"));
  QVERIFY(second.value(QStringLiteral("duration_ms")).toInteger(-1) >= 0);

  // 3. Multi-browser channel parser & config resolution.
  bool ok = false;
  const QVector<BrowserChannel> all =
      parseBrowserChannels(QStringLiteral("all"), &ok);
  QVERIFY(ok);
  QCOMPARE(all.size(), 4);
  const QVector<BrowserChannel> subset =
      parseBrowserChannels(QStringLiteral("edge,brave"), &ok);
  QVERIFY(ok);
  QCOMPARE(subset.size(), 2);
  QCOMPARE(browserChannelName(subset.at(0)), QStringLiteral("edge"));
  QCOMPARE(browserChannelName(subset.at(1)), QStringLiteral("brave"));
  (void)parseBrowserChannels(QStringLiteral("safari"), &ok);
  QVERIFY(!ok);

  const ExtensionInstallConfig edge_sys =
      configForBrowserChannel(BrowserChannel::Edge, true);
  QCOMPARE(edge_sys.system_wide, true);
#ifdef Q_OS_WIN
  QVERIFY(edge_sys.native_host_key_path.contains(
      QStringLiteral("Microsoft\\Edge")));
#elif defined(Q_OS_MACOS)
  QVERIFY(edge_sys.native_host_manifest_dir.contains(
      QStringLiteral("/Library/Microsoft Edge/")));
#elif defined(Q_OS_LINUX)
  QCOMPARE(edge_sys.native_host_manifest_dir,
           QStringLiteral("/etc/opt/edge/native-messaging-hosts"));
#endif
}

QTEST_MAIN(BrowserMcpServerTests)
#include "test_browser_mcp_server.moc"
