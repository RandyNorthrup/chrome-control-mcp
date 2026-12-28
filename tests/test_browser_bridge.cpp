// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_bridge.h"

#include <QByteArray>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonArray>
#include <QJsonObject>
#include <QRegularExpression>
#include <QSet>
#include <QTemporaryDir>
#include <QScopeGuard>
#include <QtTest/QtTest>

using chrome_control_mcp::browser::BrowserBridgeSession;

namespace {

// A minimal raw snapshot capture payload (the shape the extension returns and
// renderSnapshot consumes) with one interactable button.
QJsonObject snapshotPayload(int backendNodeId, const QString &name) {
  return QJsonObject{
      {QStringLiteral("url"), QStringLiteral("https://example.com/")},
      {QStringLiteral("title"), QStringLiteral("Example")},
      {QStringLiteral("nodes"),
       QJsonArray{
           QJsonObject{{QStringLiteral("backendNodeId"), backendNodeId},
                       {QStringLiteral("role"), QStringLiteral("button")},
                       {QStringLiteral("name"), name},
                       {QStringLiteral("interactable"), true},
                       {QStringLiteral("visible"), true},
                       {QStringLiteral("depth"), 0},
                       {QStringLiteral("bounds"),
                        QJsonObject{{QStringLiteral("x"), 0},
                                    {QStringLiteral("y"), 0},
                                    {QStringLiteral("width"), 80},
                                    {QStringLiteral("height"), 20}}}}}}};
}

// A screenshot reply payload: base64 image bytes (the bridge reads dimensions
// from the PNG header itself, not from any payload-declared size).
QJsonObject screenshotPayload(const QString &data) {
  return QJsonObject{{QStringLiteral("data"), data},
                     {QStringLiteral("mimeType"), QStringLiteral("image/png")}};
}

// Base64 of a valid PNG header (8-byte signature + IHDR chunk with the given
// dimensions), enough for the bridge to read width/height from the image.
QString pngHeaderBase64(int width, int height) {
  QByteArray bytes;
  const unsigned char signature[8] = {0x89, 0x50, 0x4E, 0x47,
                                      0x0D, 0x0A, 0x1A, 0x0A};
  bytes.append(reinterpret_cast<const char *>(signature), 8);
  const unsigned char ihdr_len[4] = {0x00, 0x00, 0x00, 0x0D};
  bytes.append(reinterpret_cast<const char *>(ihdr_len), 4);
  bytes.append("IHDR", 4);
  const auto append_be32 = [&bytes](int value) {
    bytes.append(static_cast<char>((value >> 24) & 0xFF));
    bytes.append(static_cast<char>((value >> 16) & 0xFF));
    bytes.append(static_cast<char>((value >> 8) & 0xFF));
    bytes.append(static_cast<char>(value & 0xFF));
  };
  append_be32(width);
  append_be32(height);
  bytes.append(
      8, '\0'); // bit depth / color type / etc. -- unread, just pads the prefix
  return QString::fromLatin1(bytes.toBase64());
}

QJsonObject resultFrame(const QString &id, const QString &cmd,
                        const QJsonObject &payload) {
  return QJsonObject{{QStringLiteral("type"), QStringLiteral("result")},
                     {QStringLiteral("id"), id},
                     {QStringLiteral("cmd"), cmd},
                     {QStringLiteral("payload"), payload}};
}

// A result frame carrying the extension's per-reply DOM-generation marker
// (domEpoch).
QJsonObject resultFrameEpoch(const QString &id, const QString &cmd,
                             const QJsonObject &payload, int domEpoch) {
  QJsonObject frame = resultFrame(id, cmd, payload);
  frame.insert(QStringLiteral("domEpoch"), domEpoch);
  return frame;
}

// A result frame as bridge protocol 2 sends it for a command that touched a
// tab: the tab it acted on and that tab's DOM generation, always together.
QJsonObject tabFrame(const QString &id, const QString &cmd,
                     const QJsonObject &payload, int tabId, int domEpoch) {
  QJsonObject frame = resultFrameEpoch(id, cmd, payload, domEpoch);
  frame.insert(QStringLiteral("tabId"), tabId);
  return frame;
}

// The tab the single-tab tests below snapshot. Any positive id would do; one
// that is not 1 keeps a test from passing because something defaulted to 1.
constexpr int kTab = 7;

// A snapshot reply naming kTab but no DOM generation: what the tests that are
// not about generations use, so no baseline is set behind their backs.
QJsonObject snapshotFrame(const QString &id, const QJsonObject &payload) {
  QJsonObject frame = resultFrame(id, QStringLiteral("snapshot"), payload);
  frame.insert(QStringLiteral("tabId"), kTab);
  return frame;
}

QString frameId(const BrowserBridgeSession::Outgoing &out) {
  return out.frame.value(QStringLiteral("id")).toString();
}

// A capture with two buttons. Two tabs are two documents in two renderers, and
// backendNodeId is only unique within one, so the tests below deliberately give
// both tabs the SAME ids for different nodes: that is the case where carrying
// refs by backendNodeId across tabs would name the wrong element.
QJsonObject twoButtonPayload(int firstId, const QString &firstName,
                             int secondId, const QString &secondName) {
  QJsonObject capture = snapshotPayload(firstId, firstName);
  QJsonArray nodes = capture.value(QStringLiteral("nodes")).toArray();
  QJsonObject second = nodes.first().toObject();
  second.insert(QStringLiteral("backendNodeId"), secondId);
  second.insert(QStringLiteral("name"), secondName);
  nodes.append(second);
  capture.insert(QStringLiteral("nodes"), nodes);
  return capture;
}

// The ref a snapshot outline gave the element named @p name, or "" if none.
QString refFor(const QString &outline, const QString &name) {
  const QRegularExpression pattern(QStringLiteral("\"%1\" \\[ref=(e\\d+)\\]")
                                       .arg(QRegularExpression::escape(name)));
  return pattern.match(outline).captured(1);
}

// Snapshot whichever tab the extension reports, and return the outline.
QString snapshotTab(BrowserBridgeSession &session, const QJsonObject &payload,
                    int tabId, int domEpoch) {
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  if (!snap.ok) {
    return QString();
  }
  return session
      .onReply(tabFrame(snap.frame.value(QStringLiteral("id")).toString(),
                        QStringLiteral("snapshot"), payload, tabId, domEpoch))
      .text;
}

} // namespace

class BrowserBridgeTests : public QObject {
  Q_OBJECT

private slots:
  void beginCommand_refusedWhenNotConnected();
  void beginCommand_mintsCommandFrameWithTypeAndId();
  void beginCommand_refusesSecondWhileOutstanding();
  void onReply_nonMatchingIdIsDroppedKeepingOutstanding();
  void onReply_lateReplyAfterTimeoutIsDropped();
  void snapshot_populatesRefIndexAndClickResolvesBackendNodeId();
  void onReply_errorFrameSurfacesMessageAndRetires();
  void hostReconnect_clearsRefIndexSoStaleRefFails();
  void onDetached_refusesRefActionButAllowsSnapshot();
  void onDetached_refusesDragByToRefEndpoint();
  void externalNavigationViaDomEpochInvalidatesRefs();
  void onReply_unexpectedTypeIsError();
  void reply_forgedSnapshotCmdCannotInstallRefIndex();
  void detachDuringSnapshot_replyDoesNotInstallRefIndex();
  void aTargetIsLookedForInTheTabOfTheRefBesideIt();
  void navigationInvalidatesRefsFromPriorSnapshot();
  void screenshotReply_populatesImageChannelWithDimsFromPngHeader();
  void screenshotReply_presentationIsSavedNotShown();
  void screenshotReply_presentationThatIsNotPngIsRefused();
  void screenshotReply_zoomSaysWhatItShows();
  void screenshotReply_clippedFullPageSaysSo();
  void actionSnapshot_isShownAndItsRefsWork();
  void actionSnapshot_ofAReplacedPageIsNotBound();
  void ifChanged_saysUnchangedAndMarksOnlyNewRefs();
  void fillForm_refusesAStaleFieldRef();
  void screenshotReply_nonPngFallsBackToPlainSummary();
  void screenshotReply_emptyDataIsHonestError();
  void screenshotReply_oversizeBase64IsRejected();
  void onReply_resultWithOkFalseIsError();
  void onReply_okFalseSnapshotDoesNotInstallRefIndex();
  void screenshotReply_malformedBase64IsError();
  void reconcileDomEpoch_malformedEpochMarksRefsStale();
  void reconcileDomEpoch_omittedEpochAfterBaselineMarksRefsStale(); // R5-G10-9
  void printReply_nonPdfDataIsRefused();                            // R5-G10-9
  void printReply_oversizePayloadIsRefused();                       // R5-G10-9
  void performanceReply_traceGoesToAFileAndTheReportStandsWithoutIt();
  void screenshotReply_hostileMimeTypeCoercedToPng();
  void genericReply_oversizeTextIsRejected();
  void twoTabs_alternatingSnapshotsKeepIndependentRefs();
  void refBoundToOneTab_refusesAConflictingTabId();
  void drag_refusesEndpointsOnTwoTabs();
  void staleTab_leavesOtherTabsRefsLive();
  void tabSwitching_leavesRefsLiveAndRepliesNameTheirTab();
  void goneTabIds_dropRefsBoundToThoseTabs();
  void refsAreNeverReusedAfterNavigationOrReconnect();
  void snapshotWithoutTabId_installsNothingAndSaysExtensionIsOld();
  void domEpochWithoutTabId_marksEveryTabStale();
  void timeout_marksOnlyTheNamedTabStale();
  void closeAndRelease_dropTheirTabsRefs();
  void clientName_isSanitizedOntoEveryFrame();
  void batch5_actionSnapshotFilterScreenshotFormatAndLeanRead();
  void batch1_v118SnapshotDefaultCapO1RefsAndScreenshotFastValidation();
  void batch4_v118MultiFindActionSnapshotsNamedFilesAndClipboardImage();
  void frame_aNewDocumentTakesNoRefsFromTheOld();
  void batch5_v118OopifFramesPerFrameRefPreservationAndBinding();
  void v1181_staleRefTabMismatchAgentReleaseAndClippedScreenshot();
};

void BrowserBridgeTests::beginCommand_refusedWhenNotConnected() {
  BrowserBridgeSession session;
  const auto out = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{
          {QStringLiteral("url"), QStringLiteral("https://example.com/")}});
  QVERIFY(!out.ok);
  QVERIFY(out.error.contains(QStringLiteral("not connected")));
  QVERIFY(!session.hasOutstanding());
}

void BrowserBridgeTests::beginCommand_mintsCommandFrameWithTypeAndId() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto out = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{
          {QStringLiteral("url"), QStringLiteral("https://example.com/")}});
  QVERIFY(out.ok);
  QCOMPARE(out.frame.value(QStringLiteral("type")).toString(),
           QStringLiteral("command"));
  QCOMPARE(out.frame.value(QStringLiteral("cmd")).toString(),
           QStringLiteral("navigate"));
  QCOMPARE(out.frame.value(QStringLiteral("url")).toString(),
           QStringLiteral("https://example.com/"));
  QCOMPARE(out.frame.value(QStringLiteral("id")).toString(),
           QStringLiteral("b-1"));
  QCOMPARE(session.outstandingId(), QStringLiteral("b-1"));
}

void BrowserBridgeTests::beginCommand_refusesSecondWhileOutstanding() {
  BrowserBridgeSession session;
  session.onHostConnected();
  QVERIFY(session.beginCommand(QStringLiteral("browser_snapshot"), {}).ok);
  const auto second =
      session.beginCommand(QStringLiteral("browser_reload"), {});
  QVERIFY(!second.ok);
  QVERIFY(second.error.contains(QStringLiteral("already in progress")));
}

void BrowserBridgeTests::onReply_nonMatchingIdIsDroppedKeepingOutstanding() {
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)session.beginCommand(QStringLiteral("browser_reload"),
                             {}); // b-1 outstanding
  const auto in = session.onReply(resultFrame(
      QStringLiteral("b-999"), QStringLiteral("reload"), QJsonObject{}));
  QVERIFY(!in.matched);
  QVERIFY(session.hasOutstanding()); // still waiting for b-1
  QCOMPARE(session.outstandingId(), QStringLiteral("b-1"));
}

void BrowserBridgeTests::onReply_lateReplyAfterTimeoutIsDropped() {
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)session.beginCommand(QStringLiteral("browser_reload"), {}); // b-1
  session.retireOutstanding(); // timeout fired
  QVERIFY(!session.hasOutstanding());
  // A late reply for the retired b-1 must not match.
  const auto late = session.onReply(resultFrame(
      QStringLiteral("b-1"), QStringLiteral("reload"), QJsonObject{}));
  QVERIFY(!late.matched);
}

void BrowserBridgeTests::
    snapshot_populatesRefIndexAndClickResolvesBackendNodeId() {
  BrowserBridgeSession session;
  session.onHostConnected();

  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  QVERIFY(snap.ok);
  const auto snapReply = session.onReply(snapshotFrame(
      frameId(snap), snapshotPayload(4242, QStringLiteral("Sign in"))));
  QVERIFY(snapReply.matched);
  QVERIFY(!snapReply.is_error);
  QVERIFY(snapReply.text.contains(QStringLiteral("[ref=e1]")));
  QVERIFY(snapReply.text.contains(QStringLiteral("Sign in")));
  // The outline says which tab its refs act on, right after the title.
  QVERIFY2(snapReply.text.contains(
               QStringLiteral("title: Example\ntab_id: 7\nelements: 1\n")),
           qPrintable(snapReply.text));
  QVERIFY(session.refIndex().contains(QStringLiteral("e1")));

  // Now a click by that ref resolves to the stored backendNodeId, on the tab
  // the ref came from.
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(click.ok);
  QCOMPARE(click.frame.value(QStringLiteral("cmd")).toString(),
           QStringLiteral("click"));
  QCOMPARE(click.frame.value(QStringLiteral("backendNodeId")).toInt(), 4242);
  QCOMPARE(click.frame.value(QStringLiteral("tab_id")).toInt(), kTab);
  QCOMPARE(click.frame.value(QStringLiteral("id")).toString(),
           QStringLiteral("b-2"));
}

void BrowserBridgeTests::externalNavigationViaDomEpochInvalidatesRefs() {
  // B13-04: the extension stamps a domEpoch on every reply; a later reply whose
  // epoch differs from the snapshot's baseline means the DOM navigated
  // externally (no navigation command from us), so ref_index must be
  // invalidated -- the production wiring of onDetached().
  BrowserBridgeSession session;
  session.onHostConnected();

  // Snapshot at DOM epoch 1 -> ref_index installed, baseline epoch 1, not
  // stale.
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  (void)session.onReply(
      tabFrame(frameId(snap), QStringLiteral("snapshot"),
               snapshotPayload(4242, QStringLiteral("Sign in")), kTab, 1));
  QVERIFY(!session.tabStale(kTab));

  // A later NON-snapshot reply reports a HIGHER epoch for the same tab: the
  // page navigated out from under us.
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  (void)session.onReply(tabFrame(frameId(shot), QStringLiteral("screenshot"),
                                 screenshotPayload(pngHeaderBase64(10, 10)),
                                 kTab, 2));
  QVERIFY(session.tabStale(kTab));

  // A ref-based action is now refused until a fresh snapshot re-baselines the
  // DOM.
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(!click.ok);
}

void BrowserBridgeTests::onReply_errorFrameSurfacesMessageAndRetires() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto out = session.beginCommand(QStringLiteral("browser_reload"), {});
  const auto in = session.onReply(QJsonObject{
      {QStringLiteral("type"), QStringLiteral("error")},
      {QStringLiteral("id"), out.frame.value(QStringLiteral("id"))},
      {QStringLiteral("message"), QStringLiteral("cdp_attach_failed")}});
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QCOMPARE(in.error, QStringLiteral("cdp_attach_failed"));
  QVERIFY(!session.hasOutstanding()); // retired on match
}

void BrowserBridgeTests::hostReconnect_clearsRefIndexSoStaleRefFails() {
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)session.beginCommand(QStringLiteral("browser_snapshot"), {});
  (void)session.onReply(snapshotFrame(
      QStringLiteral("b-1"), snapshotPayload(7, QStringLiteral("Go"))));
  QVERIFY(session.refIndex().contains(QStringLiteral("e1")));

  // A fresh host connect is a new CDP session: the old refs must be gone.
  session.onHostConnected();
  QVERIFY(session.refIndex().isEmpty());
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(!click.ok);
  QVERIFY(click.error.contains(
      QStringLiteral("snapshot"))); // "call browser_snapshot to refresh"
}

void BrowserBridgeTests::onDetached_refusesRefActionButAllowsSnapshot() {
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)session.beginCommand(QStringLiteral("browser_snapshot"), {});
  (void)session.onReply(snapshotFrame(
      QStringLiteral("b-1"), snapshotPayload(7, QStringLiteral("Go"))));

  session.onDetached();
  QVERIFY(session.tabStale(kTab));
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(!click.ok);
  QVERIFY(click.error.contains(QStringLiteral("page changed")));

  // A fresh snapshot is still allowed and clears the stale flag.
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  QVERIFY(snap.ok);
  (void)session.onReply(
      snapshotFrame(frameId(snap), snapshotPayload(9, QStringLiteral("Next"))));
  QVERIFY(!session.tabStale(kTab));
  QVERIFY(!session.refIndexStale());
}

void BrowserBridgeTests::onDetached_refusesDragByToRefEndpoint() {
  // browser_drag targets a second element via to_ref. onDetached() marks the
  // snapshot stale but leaves ref_index populated, so a drag carrying ONLY
  // to_ref would resolve against a now-dead DOM. The stale gate must refuse an
  // action carrying EITHER ref, not just ref.
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)session.beginCommand(QStringLiteral("browser_snapshot"), {});
  (void)session.onReply(snapshotFrame(
      QStringLiteral("b-1"), snapshotPayload(7, QStringLiteral("Go"))));
  QVERIFY(session.refIndex().contains(QStringLiteral("e1")));

  session.onDetached();
  QVERIFY(session.tabStale(kTab));
  // to_ref=e1 is still present in ref_index, but the page changed: refuse it.
  const auto drag = session.beginCommand(
      QStringLiteral("browser_drag"),
      QJsonObject{{QStringLiteral("to_ref"), QStringLiteral("e1")}});
  QVERIFY(!drag.ok);
  QVERIFY(drag.error.contains(QStringLiteral("page changed")));
}

void BrowserBridgeTests::onReply_unexpectedTypeIsError() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto out = session.beginCommand(QStringLiteral("browser_reload"), {});
  const auto in = session.onReply(QJsonObject{
      {QStringLiteral("type"), QStringLiteral("welcome")},
      {QStringLiteral("id"), out.frame.value(QStringLiteral("id"))}});
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY(in.error.contains(QStringLiteral("Unexpected reply type")));
}

void BrowserBridgeTests::reply_forgedSnapshotCmdCannotInstallRefIndex() {
  // A reply that self-declares cmd:"snapshot" for a command the session sent as
  // a NON-snapshot must not install ref_index -- state keys off the sent cmd,
  // not the untrusted reply frame. (Prompt-injection guard.)
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto nav = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{
          {QStringLiteral("url"), QStringLiteral("https://example.com/")}});
  QVERIFY(nav.ok);
  const auto in = session.onReply(
      resultFrame(nav.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("snapshot"),
                  snapshotPayload(9999, QStringLiteral("Cancel"))));
  QVERIFY(in.matched);
  QVERIFY(
      session.refIndex().isEmpty()); // forged snapshot payload NOT installed
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(!click.ok); // no such ref exists
}

void BrowserBridgeTests::detachDuringSnapshot_replyDoesNotInstallRefIndex() {
  // A detach while a snapshot is in flight must invalidate that reply: it
  // captured a now-dead DOM, so its ref_index must not be installed and refs
  // stay refused.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  session.onDetached(); // DOM changed while the snapshot was being taken
  const auto in = session.onReply(
      snapshotFrame(frameId(snap), snapshotPayload(7, QStringLiteral("Go"))));
  QVERIFY(in.matched);
  QVERIFY(session.refIndex().isEmpty()); // dead-DOM snapshot not trusted
  QVERIFY(in.text.contains(QStringLiteral("changed")));
  // A search for a target answers with refs. That it has none to give is an
  // error, or the words saying so would be taken for one.
  const auto locate = session.beginLocate({QStringLiteral("Go")}, {});
  session.onDetached();
  const auto located = session.onReply(
      snapshotFrame(frameId(locate), snapshotPayload(7, QStringLiteral("Go"))));
  QVERIFY(located.is_error);
  QVERIFY(located.error.contains(QStringLiteral("changed")));
  // Staleness is per tab now and no tab was ever installed, so there is no
  // flag to check; what matters is that the ref it would have issued does not
  // resolve.
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(!click.ok);
}

void BrowserBridgeTests::aTargetIsLookedForInTheTabOfTheRefBesideIt() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString first = refFor(
      snapshotTab(session, snapshotPayload(7, QStringLiteral("Go")), 11, 1),
      QStringLiteral("Go"));
  const QString second = refFor(
      snapshotTab(session, snapshotPayload(7, QStringLiteral("Go")), 22, 1),
      QStringLiteral("Go"));
  QVERIFY(!first.isEmpty() && !second.isEmpty() && first != second);
  const auto tabOf = [&session](const QJsonObject &arguments) {
    const auto locate =
        session.beginLocate({QStringLiteral("Trash")}, arguments);
    session.retireOutstanding();
    return locate.frame.value(QStringLiteral("tab_id")).toInteger();
  };
  const QString ref = QStringLiteral("ref");
  QCOMPARE(tabOf({{ref, first}}), 11);
  QCOMPARE(tabOf({{ref, second}}), 22);
  QCOMPARE(tabOf({{QStringLiteral("to_ref"), first}}), 11);
  QCOMPARE(tabOf({{QStringLiteral("submit_ref"), first}}), 11);
  QCOMPARE(tabOf({{QStringLiteral("fields"),
                   QJsonArray{QJsonObject{{ref, QString()}},
                              QJsonObject{{ref, first}}}}}),
           11);
  // The caller's word goes first, and without either it is the current tab.
  QCOMPARE(tabOf({{ref, first}, {QStringLiteral("tab_id"), 22}}), 22);
  QCOMPARE(tabOf({}), 0);
  QCOMPARE(tabOf({{ref, QStringLiteral("e999")}}), 0);
}

void BrowserBridgeTests::navigationInvalidatesRefsFromPriorSnapshot() {
  // Programmatic navigation keeps CDP attached (no onDetached), but refs from
  // the prior page must still be refused until the next snapshot.
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)session.beginCommand(QStringLiteral("browser_snapshot"), {});
  (void)session.onReply(snapshotFrame(
      QStringLiteral("b-1"), snapshotPayload(100, QStringLiteral("Old"))));
  QVERIFY(session.refIndex().contains(QStringLiteral("e1")));
  QVERIFY(!session.tabStale(kTab));

  const auto nav = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{
          {QStringLiteral("url"), QStringLiteral("https://other.example/")}});
  (void)session.onReply(
      tabFrame(frameId(nav), QStringLiteral("navigate"),
               QJsonObject{{QStringLiteral("url"),
                            QStringLiteral("https://other.example/")}},
               kTab, 2));
  QVERIFY(session.tabStale(kTab)); // navigation invalidated the old refs
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(!click.ok);
  QVERIFY(click.error.contains(QStringLiteral("page changed")));
}

void BrowserBridgeTests::
    screenshotReply_populatesImageChannelWithDimsFromPngHeader() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  QVERIFY(shot.ok);
  QCOMPARE(shot.frame.value(QStringLiteral("cmd")).toString(),
           QStringLiteral("screenshot"));

  const QString png = pngHeaderBase64(1280, 720);
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), screenshotPayload(png)));
  QVERIFY(in.matched);
  QVERIFY(!in.is_error);
  // The image rides the dedicated channel, NOT the text field (which is only a
  // summary).
  QCOMPARE(in.image_base64, png);
  QCOMPARE(in.image_mime, QStringLiteral("image/png"));
  // Dimensions are read from the PNG's own IHDR, so they are the true device
  // pixels.
  QVERIFY(in.text.contains(QStringLiteral("1280x720")));
  QVERIFY(!in.text.contains(png)); // the base64 is never dumped into text
}

// purpose "presentation": the full-resolution PNG is written to a file under a
// name this side chooses, and only its path and size go back -- the image never
// enters the model's context. Whether to write is decided by what the server
// asked for, not by anything in the reply.
void BrowserBridgeTests::screenshotReply_presentationIsSavedNotShown() {
  QTemporaryDir out;
  QVERIFY(out.isValid());
  qputenv("CHROME_CONTROL_MCP_OUTPUT_DIR", out.path().toUtf8());
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot = session.beginCommand(
      QStringLiteral("browser_screenshot"),
      QJsonObject{{QStringLiteral("purpose"), QStringLiteral("presentation")}});
  QVERIFY2(shot.ok, qPrintable(shot.error));
  QCOMPARE(shot.frame.value(QStringLiteral("purpose")).toString(),
           QStringLiteral("presentation"));
  const QString png = pngHeaderBase64(2560, 1440);
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), screenshotPayload(png)));
  qunsetenv("CHROME_CONTROL_MCP_OUTPUT_DIR");
  QVERIFY(in.matched);
  QVERIFY2(!in.is_error, qPrintable(in.error));
  QVERIFY(in.image_base64.isEmpty());
  const QJsonObject reply = QJsonDocument::fromJson(in.text.toUtf8()).object();
  QCOMPARE(reply.value(QStringLiteral("width")).toInt(), 2560);
  QCOMPARE(reply.value(QStringLiteral("height")).toInt(), 1440);
  const QString saved = reply.value(QStringLiteral("saved")).toString();
  QVERIFY2(QDir::cleanPath(QFileInfo(saved).absolutePath()) ==
               QDir::cleanPath(out.path()),
           qPrintable(saved));
  QVERIFY(
      QFileInfo(saved).fileName().startsWith(QStringLiteral("screenshot-")));
  QVERIFY(saved.endsWith(QStringLiteral(".png")));
  QFile file(saved);
  QVERIFY(file.open(QIODevice::ReadOnly));
  QCOMPARE(file.readAll(), QByteArray::fromBase64(png.toLatin1()));
}

void BrowserBridgeTests::screenshotReply_presentationThatIsNotPngIsRefused() {
  QTemporaryDir out;
  QVERIFY(out.isValid());
  qputenv("CHROME_CONTROL_MCP_OUTPUT_DIR", out.path().toUtf8());
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot = session.beginCommand(
      QStringLiteral("browser_screenshot"),
      QJsonObject{{QStringLiteral("purpose"), QStringLiteral("presentation")}});
  const QString data = QString::fromLatin1(QByteArray("GIF89a...").toBase64());
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), screenshotPayload(data)));
  qunsetenv("CHROME_CONTROL_MCP_OUTPUT_DIR");
  QVERIFY(in.is_error);
  QVERIFY(in.error.contains(QStringLiteral("not a PNG")));
  QVERIFY(QDir(out.path()).entryList(QDir::Files).isEmpty());
}

// A zoom is a different image from the view browser_click_at reads, so the
// reply says what it shows and that click coordinates stay the view's.
void BrowserBridgeTests::screenshotReply_zoomSaysWhatItShows() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"),
                           QJsonObject{{QStringLiteral("x"), 100},
                                       {QStringLiteral("y"), 50},
                                       {QStringLiteral("width"), 200},
                                       {QStringLiteral("height"), 120}});
  QVERIFY2(shot.ok, qPrintable(shot.error));
  QJsonObject payload = screenshotPayload(pngHeaderBase64(400, 240));
  payload.insert(
      QStringLiteral("zoom"),
      QJsonObject{{QStringLiteral("x"), 100},
                  {QStringLiteral("y"), 50},
                  {QStringLiteral("width"), 200},
                  {QStringLiteral("height"), 120},
                  {QStringLiteral("pixels_per_screenshot_pixel"), 2}});
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), payload));
  QVERIFY(!in.is_error);
  QVERIFY(!in.image_base64.isEmpty());
  QVERIFY2(in.text.contains(QStringLiteral("100,50 200x120")),
           qPrintable(in.text));
  QVERIFY(in.text.contains(QStringLiteral("browser_click_at still takes")));
}

// A full-page capture of a document past the browser's raster limit holds only
// its top slice and looks whole. The extension says so; the reply must carry
// it, in the view's text and in a presentation's saved-file reply alike.
void BrowserBridgeTests::screenshotReply_clippedFullPageSaysSo() {
  const auto clippedPayload = [] {
    QJsonObject payload = screenshotPayload(pngHeaderBase64(1280, 16384));
    payload.insert(QStringLiteral("clipped"), true);
    payload.insert(QStringLiteral("content_width"), 1280);
    payload.insert(QStringLiteral("content_height"), 40000);
    payload.insert(QStringLiteral("captured_width"), 1280);
    payload.insert(QStringLiteral("captured_height"), 16384);
    return payload;
  };
  const QString note = QStringLiteral("1280x40000 CSS px");
  {
    BrowserBridgeSession session;
    session.onHostConnected();
    const auto shot =
        session.beginCommand(QStringLiteral("browser_screenshot"),
                             QJsonObject{{QStringLiteral("full_page"), true}});
    QVERIFY2(shot.ok, qPrintable(shot.error));
    const auto in = session.onReply(
        resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                    QStringLiteral("screenshot"), clippedPayload()));
    QVERIFY(!in.is_error);
    QVERIFY2(in.text.contains(note), qPrintable(in.text));
    QVERIFY2(in.text.contains(QStringLiteral("1280x16384")),
             qPrintable(in.text));
  }
  {
    QTemporaryDir out;
    QVERIFY(out.isValid());
    qputenv("CHROME_CONTROL_MCP_OUTPUT_DIR", out.path().toUtf8());
    BrowserBridgeSession session;
    session.onHostConnected();
    const auto shot =
        session.beginCommand(QStringLiteral("browser_screenshot"),
                             QJsonObject{{QStringLiteral("full_page"), true},
                                         {QStringLiteral("purpose"),
                                          QStringLiteral("presentation")}});
    QVERIFY2(shot.ok, qPrintable(shot.error));
    const auto in = session.onReply(
        resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                    QStringLiteral("screenshot"), clippedPayload()));
    qunsetenv("CHROME_CONTROL_MCP_OUTPUT_DIR");
    QVERIFY2(!in.is_error, qPrintable(in.error));
    const QJsonObject reply =
        QJsonDocument::fromJson(in.text.toUtf8()).object();
    QVERIFY2(reply.value(QStringLiteral("clipped")).toString().contains(note),
             qPrintable(in.text));
  }
  // And a capture that is whole says nothing of the kind.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"),
                           QJsonObject{{QStringLiteral("full_page"), true}});
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"),
                  screenshotPayload(pngHeaderBase64(1280, 3000))));
  QVERIFY(!in.text.contains(QStringLiteral("capture limit")));
}

// An action asked for a snapshot gets it in the same reply: the action's JSON,
// then the snapshot, whose refs are installed for the tab at once -- no
// browser_snapshot between the action and the next click.
void BrowserBridgeTests::actionSnapshot_isShownAndItsRefsWork() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto click =
      session.beginCommand(QStringLiteral("browser_click_at"),
                           QJsonObject{{QStringLiteral("x"), 10},
                                       {QStringLiteral("y"), 20},
                                       {QStringLiteral("snapshot"), true}});
  QVERIFY2(click.ok, qPrintable(click.error));
  QCOMPARE(click.frame.value(QStringLiteral("snapshot")).toBool(), true);
  QJsonObject capture = snapshotPayload(41, QStringLiteral("Next"));
  capture.insert(QStringLiteral("domEpoch"), 3);
  const auto in = session.onReply(tabFrame(
      frameId(click), QStringLiteral("clickAt"),
      QJsonObject{
          {QStringLiteral("ok"), true},
          {QStringLiteral("changes"),
           QJsonObject{{QStringLiteral("dom"), QStringLiteral("some")}}},
          {QStringLiteral("snapshot"), capture}},
      kTab, 3));
  QVERIFY2(!in.is_error, qPrintable(in.error));
  const QString first = in.text.section(QLatin1Char('\n'), 0, 0);
  const QJsonObject action = QJsonDocument::fromJson(first.toUtf8()).object();
  QCOMPARE(action.value(QStringLiteral("changes"))
               .toObject()
               .value(QStringLiteral("dom"))
               .toString(),
           QStringLiteral("some"));
  QVERIFY2(!action.contains(QStringLiteral("snapshot")), qPrintable(first));
  QVERIFY2(in.text.contains(QStringLiteral("- button \"Next\" [ref=e1]")),
           qPrintable(in.text));
  QVERIFY(session.refIndex().contains(QStringLiteral("e1")));
  QVERIFY(!session.tabStale(kTab));
  // And the next action by that ref goes out.
  const auto next = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY2(next.ok, qPrintable(next.error));
}

// A capture from a document the tab has since replaced would bind refs to nodes
// it no longer has: the reply still carries the action's result, says why no
// snapshot is shown, and installs nothing.
void BrowserBridgeTests::actionSnapshot_ofAReplacedPageIsNotBound() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto click =
      session.beginCommand(QStringLiteral("browser_click_at"),
                           QJsonObject{{QStringLiteral("x"), 10},
                                       {QStringLiteral("y"), 20},
                                       {QStringLiteral("snapshot"), true}});
  QJsonObject capture = snapshotPayload(41, QStringLiteral("Next"));
  capture.insert(QStringLiteral("domEpoch"), 3);
  const auto in = session.onReply(
      tabFrame(frameId(click), QStringLiteral("clickAt"),
               QJsonObject{{QStringLiteral("ok"), true},
                           {QStringLiteral("snapshot"), capture}},
               kTab, 4));
  QVERIFY2(!in.is_error, qPrintable(in.error));
  QVERIFY2(in.text.contains(QStringLiteral("none is shown")),
           qPrintable(in.text));
  QVERIFY(!in.text.contains(QStringLiteral("[ref=")));
  QVERIFY(session.refIndex().isEmpty());
}

// if_changed: a snapshot equal to the tab's last is one line; a changed one is
// whole, with only the refs it is the first to show marked; the first snapshot
// of a page, or the first after it navigated, has nothing to compare with and
// marks nothing.
void BrowserBridgeTests::ifChanged_saysUnchangedAndMarksOnlyNewRefs() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto snap = [&session](const QJsonObject &capture, int epoch) {
    const auto out =
        session.beginCommand(QStringLiteral("browser_snapshot"),
                             QJsonObject{{QStringLiteral("if_changed"), true}});
    return session.onReply(tabFrame(frameId(out), QStringLiteral("snapshot"),
                                    capture, kTab, epoch));
  };
  const auto first = snap(snapshotPayload(41, QStringLiteral("Save")), 1);
  QVERIFY2(first.text.contains(QStringLiteral("- button \"Save\" [ref=e1]")),
           qPrintable(first.text));
  QVERIFY(!first.text.contains(QStringLiteral("*[ref=")));
  const auto same = snap(snapshotPayload(41, QStringLiteral("Save")), 1);
  QVERIFY2(same.text.contains(QStringLiteral(
               "unchanged since snapshot 1 (1 elements); its refs still work")),
           qPrintable(same.text));
  QVERIFY(!same.text.contains(QStringLiteral("[ref=")));
  QVERIFY(session.refIndex().contains(QStringLiteral("e1")));
  const auto grown = snap(
      twoButtonPayload(41, QStringLiteral("Save"), 42, QStringLiteral("Undo")),
      1);
  QVERIFY2(grown.text.contains(QStringLiteral("- button \"Save\" [ref=e1]")),
           qPrintable(grown.text));
  QVERIFY2(grown.text.contains(QStringLiteral("- button \"Undo\" *[ref=e2]")),
           qPrintable(grown.text));
  // Without if_changed the same page reads as it always did.
  const auto plain =
      session.beginCommand(QStringLiteral("browser_snapshot"), QJsonObject{});
  const auto unmarked = session.onReply(tabFrame(
      frameId(plain), QStringLiteral("snapshot"),
      twoButtonPayload(41, QStringLiteral("Save"), 43, QStringLiteral("Redo")),
      kTab, 1));
  QVERIFY(!unmarked.text.contains(QStringLiteral("*[ref=")));
  // A navigation leaves nothing to compare with: whole, and nothing marked.
  const auto nav = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{
          {QStringLiteral("url"), QStringLiteral("https://other.example/")}});
  (void)session.onReply(
      tabFrame(frameId(nav), QStringLiteral("navigate"),
               QJsonObject{{QStringLiteral("url"),
                            QStringLiteral("https://other.example/")}},
               kTab, 2));
  const auto after = snap(snapshotPayload(9, QStringLiteral("Home")), 2);
  QVERIFY2(after.text.contains(QStringLiteral("- button \"Home\" [ref=")),
           qPrintable(after.text));
  QVERIFY(!after.text.contains(QStringLiteral("*[ref=")));
  QVERIFY(!after.text.contains(QStringLiteral("unchanged")));
}

// A form's fields are refs like any other: one on a tab whose page changed
// since its snapshot is refused before anything is sent.
void BrowserBridgeTests::fillForm_refusesAStaleFieldRef() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), QJsonObject{});
  (void)session.onReply(tabFrame(frameId(snap), QStringLiteral("snapshot"),
                                 snapshotPayload(41, QStringLiteral("Name")),
                                 kTab, 1));
  const auto nav = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{
          {QStringLiteral("url"), QStringLiteral("https://other.example/")}});
  (void)session.onReply(
      tabFrame(frameId(nav), QStringLiteral("navigate"),
               QJsonObject{{QStringLiteral("url"),
                            QStringLiteral("https://other.example/")}},
               kTab, 2));
  const auto fill = session.beginCommand(
      QStringLiteral("browser_fill_form"),
      QJsonObject{{QStringLiteral("fields"),
                   QJsonArray{QJsonObject{
                       {QStringLiteral("ref"), QStringLiteral("e1")},
                       {QStringLiteral("value"), QStringLiteral("Ada")}}}}});
  QVERIFY(!fill.ok);
  QVERIFY2(fill.error.contains(QStringLiteral("page changed")),
           qPrintable(fill.error));
}

void BrowserBridgeTests::screenshotReply_nonPngFallsBackToPlainSummary() {
  // A payload whose header is not a readable PNG still returns the image, but
  // the summary omits dimensions instead of inventing them.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  const QString data =
      QString::fromLatin1(QByteArray("not-a-real-png-payload").toBase64());
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), screenshotPayload(data)));
  QVERIFY(in.matched);
  QVERIFY(!in.is_error);
  QCOMPARE(in.image_base64, data);
  QCOMPARE(in.text,
           QStringLiteral("Captured a PNG screenshot of the active tab."));
}

void BrowserBridgeTests::screenshotReply_emptyDataIsHonestError() {
  // A capture that yields no bytes is a FAILED read, not an empty-success -- it
  // must surface as an error, never as a blank image the model would treat as
  // real.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), screenshotPayload(QString())));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY(in.image_base64.isEmpty());
  QVERIFY(in.error.contains(QStringLiteral("empty")));
}

void BrowserBridgeTests::screenshotReply_oversizeBase64IsRejected() {
  // A full-page capture is page-influenced in size; a payload over the cap is
  // refused with an honest error instead of flooding the transport / model
  // context.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  const QString huge(16 * 1024 * 1024 + 1, QLatin1Char('A'));
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), screenshotPayload(huge)));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY(in.image_base64.isEmpty());
  QVERIFY(in.error.contains(QStringLiteral("too large")));
}

void BrowserBridgeTests::screenshotReply_hostileMimeTypeCoercedToPng() {
  // R5-G10-9: the extension-supplied mimeType is untrusted (a page-influenced
  // reply could carry "text/html" or a script type). sanitizedImageMime must
  // coerce anything that is not one of the image types WE emit down to
  // image/png, so the returned image block can never be turned into an
  // arbitrary content type. The image itself still rides the dedicated channel.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  const QString png = pngHeaderBase64(10, 10);
  const QJsonObject hostile{
      {QStringLiteral("data"), png},
      {QStringLiteral("mimeType"), QStringLiteral("text/html")}};
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), hostile));
  QVERIFY(in.matched);
  QVERIFY(!in.is_error);
  QCOMPARE(in.image_base64, png);
  QCOMPARE(in.image_mime,
           QStringLiteral("image/png")); // coerced, not "text/html"

  // Non-vacuity: an image type we DO emit is preserved, so this is a targeted
  // coercion of the disallowed set, not a blanket rewrite-everything-to-png.
  const auto shot2 =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  const QJsonObject webp{
      {QStringLiteral("data"), png},
      {QStringLiteral("mimeType"), QStringLiteral("image/webp")}};
  const auto in2 = session.onReply(
      resultFrame(shot2.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"), webp));
  QVERIFY(!in2.is_error);
  QCOMPARE(in2.image_mime, QStringLiteral("image/webp"));
}

void BrowserBridgeTests::genericReply_oversizeTextIsRejected() {
  // R5-G10-9: a generic (non-image/PDF) reply is echoed verbatim into the model
  // context. A hostile/pathological page can inflate it up to the 64 MiB
  // decoder limit, so the 8 MiB text cap must refuse an oversized reply with an
  // honest error rather than flood the transport.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto out = session.beginCommand(QStringLiteral("browser_reload"), {});
  const QString flood(8 * 1024 * 1024 + 1, QLatin1Char('A'));
  const QJsonObject huge{{QStringLiteral("content"), flood}};
  const auto in = session.onReply(
      resultFrame(out.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("reload"), huge));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY(in.text.isEmpty());
  QVERIFY(in.error.contains(QStringLiteral("too large")));

  // Non-vacuity: a small generic reply passes through to the text channel, so
  // the cap is a size gate rather than an always-error.
  const auto out2 = session.beginCommand(QStringLiteral("browser_reload"), {});
  const QJsonObject small{{QStringLiteral("content"), QStringLiteral("hi")}};
  const auto in2 = session.onReply(
      resultFrame(out2.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("reload"), small));
  QVERIFY(!in2.is_error);
  QVERIFY(in2.text.contains(QStringLiteral("hi")));
}

void BrowserBridgeTests::onReply_resultWithOkFalseIsError() {
  // A result-typed frame is NOT implicitly success: a payload {ok:false,
  // error:...} is an operation-level failure and must surface as an error,
  // never pass through as a successful text result the model would trust.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto out = session.beginCommand(QStringLiteral("browser_reload"), {});
  const QJsonObject payload{
      {QStringLiteral("ok"), false},
      {QStringLiteral("error"), QStringLiteral("navigation_blocked")}};
  const auto in = session.onReply(
      resultFrame(out.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("reload"), payload));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QCOMPARE(in.error, QStringLiteral("navigation_blocked"));
  QVERIFY(!session.hasOutstanding());
}

void BrowserBridgeTests::onReply_okFalseSnapshotDoesNotInstallRefIndex() {
  // A snapshot reply that reports {ok:false} failed to capture: it must NOT
  // install a ref_index (which would let the model act by ref against a DOM we
  // never snapshotted).
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  QJsonObject failed = snapshotPayload(4242, QStringLiteral("Sign in"));
  failed.insert(QStringLiteral("ok"), false);
  const auto in = session.onReply(
      resultFrame(snap.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("snapshot"), failed));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY(session.refIndex().isEmpty());
}

void BrowserBridgeTests::screenshotReply_malformedBase64IsError() {
  // A screenshot whose "data" is not valid base64 is refused with an honest
  // error rather than forwarded to the client as an opaque, unrenderable image
  // block.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  const auto in = session.onReply(
      resultFrame(shot.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("screenshot"),
                  screenshotPayload(QStringLiteral("!!!not-base64!!!"))));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY(in.image_base64.isEmpty());
  QVERIFY(in.error.contains(QStringLiteral("malformed")));
}

void BrowserBridgeTests::
    reconcileDomEpoch_omittedEpochAfterBaselineMarksRefsStale() {
  // Once a snapshot has established a domEpoch baseline, a later reply that
  // OMITS the domEpoch field entirely is treated as an attempt to hide a
  // navigation (a relayed, page-influenced frame stripping the field to keep
  // stale refs live): refs must be invalidated so act-by-ref is refused until a
  // fresh snapshot re-baselines the DOM. The existing epoch tests always send a
  // later reply that STILL carries domEpoch, so the have_dom_epoch_ downgrade
  // branch was never driven.
  BrowserBridgeSession session;
  session.onHostConnected();

  // Snapshot at DOM epoch 1 -> ref_index installed, baseline epoch 1, not
  // stale.
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  (void)session.onReply(
      tabFrame(frameId(snap), QStringLiteral("snapshot"),
               snapshotPayload(4242, QStringLiteral("Sign in")), kTab, 1));
  QVERIFY(!session.tabStale(kTab));

  // A later reply to a TAB-SCOPED command that OMITS both tabId and domEpoch
  // (resultFrame): it touched a tab and will not say which, so the change it
  // may hide cannot be placed and every tab's refs are invalidated.
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  (void)session.onReply(
      resultFrame(frameId(shot), QStringLiteral("screenshot"),
                  screenshotPayload(pngHeaderBase64(10, 10))));
  QVERIFY2(session.tabStale(kTab), "a reply that drops domEpoch after a "
                                   "baseline exists must invalidate refs");

  // A ref-based action is now refused until a fresh snapshot re-baselines the
  // DOM.
  const auto click = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY(!click.ok);
}

void BrowserBridgeTests::printReply_nonPdfDataIsRefused() {
  // A browser_print reply's payload.data is untrusted, page-influenced base64
  // that the bridge writes to the user's output folder as a .pdf. A payload
  // that decodes to something that is not a "%PDF-" document (e.g. an
  // executable or HTML) must be refused BEFORE any filesystem write, never
  // saved under a .pdf name. No existing test drove a print reply at all.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto print = session.beginCommand(QStringLiteral("browser_print"), {});
  const QByteArray notPdf =
      QByteArray("MZ\x90\x00 this is a PE header, not a pdf").toBase64();
  const auto in = session.onReply(resultFrame(
      print.frame.value(QStringLiteral("id")).toString(),
      QStringLiteral("print"),
      QJsonObject{{QStringLiteral("data"), QString::fromLatin1(notPdf)}}));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY2(in.error.contains(QStringLiteral("not a valid PDF")),
           qPrintable(in.error));

  // Guard-isolation control: an EMPTY payload yields the DIFFERENT "empty PDF"
  // error, so the %PDF- magic guard is scoped to non-empty non-PDF content
  // rather than firing on every reply. (A real %PDF- payload is deliberately
  // not asserted here -- accepting it writes a file to the user's output
  // folder, an unwanted unit-test side effect.)
  const auto empty = session.beginCommand(QStringLiteral("browser_print"), {});
  const auto emptyIn = session.onReply(
      resultFrame(empty.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("print"),
                  QJsonObject{{QStringLiteral("data"), QString()}}));
  QVERIFY(emptyIn.is_error);
  QVERIFY(emptyIn.error.contains(QStringLiteral("empty PDF")));
  QVERIFY(!emptyIn.error.contains(QStringLiteral("not a valid PDF")));
}

void BrowserBridgeTests::printReply_oversizePayloadIsRefused() {
  // The print oversize cap (browser_bridge.cpp:355, kMaxPdfBase64 = 24 MiB)
  // fires BEFORE the base64 decode and the %PDF- magic check, so a pathological
  // / page-influenced print payload cannot force a huge decode + disk write.
  // This is the print sibling of the already-tested screenshot (16 MiB) and
  // generic-reply (8 MiB) oversize caps.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto print = session.beginCommand(QStringLiteral("browser_print"), {});
  // One byte over the 24 MiB base64 cap. The size check trips before any
  // decode, so the content need not be valid base64.
  const QString oversize(24 * 1024 * 1024 + 1, QLatin1Char('A'));
  const auto in = session.onReply(
      resultFrame(print.frame.value(QStringLiteral("id")).toString(),
                  QStringLiteral("print"),
                  QJsonObject{{QStringLiteral("data"), oversize}}));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY2(in.error.contains(QStringLiteral("too large")),
           qPrintable(in.error));
  // Guard-isolation: the oversize error is DISTINCT from the magic-check
  // message, so this is the size cap firing, not the %PDF- guard.
  QVERIFY(!in.error.contains(QStringLiteral("not a valid PDF")));
}

void BrowserBridgeTests::
    performanceReply_traceGoesToAFileAndTheReportStandsWithoutIt() {
  QTemporaryDir out_dir;
  QVERIFY(out_dir.isValid());
  const QByteArray old_out = qgetenv("CHROME_CONTROL_MCP_OUTPUT_DIR");
  qputenv("CHROME_CONTROL_MCP_OUTPUT_DIR", out_dir.path().toUtf8());
  const auto restore_env = qScopeGuard([&]() {
    if (old_out.isNull()) {
      qunsetenv("CHROME_CONTROL_MCP_OUTPUT_DIR");
    } else {
      qputenv("CHROME_CONTROL_MCP_OUTPUT_DIR", old_out);
    }
  });
  BrowserBridgeSession session;
  session.onHostConnected();
  // The report the extension made, with @p data as the trace, as it is shown.
  const auto shown = [&session](const QString &data, bool asked) {
    const auto out = session.beginCommand(
        QStringLiteral("browser_performance"),
        asked ? QJsonObject{{QStringLiteral("save"), true}} : QJsonObject{});
    const auto in = session.onReply(
        resultFrame(frameId(out), QStringLiteral("performance"),
                    QJsonObject{{QStringLiteral("ok"), true},
                                {QStringLiteral("over_ms"), 1200},
                                {QStringLiteral("target_id"), data.left(8)},
                                {QStringLiteral("trace_data"), data}}));
    return in.is_error ? QJsonObject{{QStringLiteral("error"), in.error}}
                       : QJsonDocument::fromJson(in.text.toUtf8()).object();
  };
  const QString over = QStringLiteral("over_ms");
  const QString trace = QStringLiteral("trace");
  const QString trace_data = QStringLiteral("trace_data");
  const QString not_saved = QStringLiteral("trace_not_saved");
  const QByteArray packed("\x1f\x8b\x08\x00 what gzip made of it", 25);

  const QJsonObject saved = shown(QString::fromLatin1(packed.toBase64()), true);
  QCOMPARE(saved.value(over).toInt(), 1200);
  QVERIFY(!saved.contains(trace_data));
  QVERIFY(!saved.contains(QStringLiteral("target_id")));
  QVERIFY(!saved.contains(not_saved));
  QFile file(saved.value(trace).toString());
  QVERIFY2(file.fileName().endsWith(QStringLiteral(".json.gz")),
           qPrintable(file.fileName()));
  QVERIFY(file.open(QIODevice::ReadOnly));
  QCOMPARE(file.readAll(), packed);

  // What is not a trace is not written, and the numbers are told all the same.
  for (const QString &data :
       {QString::fromLatin1(QByteArray("MZ not gzip").toBase64()),
        QStringLiteral("H4sI*not base64*"),
        QString(24 * 1024 * 1024 + 4, QLatin1Char('A'))}) {
    const QJsonObject told = shown(data, true);
    QCOMPARE(told.value(over).toInt(), 1200);
    QVERIFY(!told.contains(trace));
    QVERIFY(!told.contains(trace_data));
    QVERIFY(told.value(not_saved).toString().contains(
        QStringLiteral("malformed trace")));
  }
  QCOMPARE(QDir(out_dir.path()).entryList(QDir::Files).size(), 1);
}

void BrowserBridgeTests::reconcileDomEpoch_malformedEpochMarksRefsStale() {
  // A present-but-malformed domEpoch (non-integer / out of the exact-integer
  // double range) cannot be trusted as a baseline; the bridge fails closed by
  // marking refs stale instead of casting a garbage double to quint64 (UB) and
  // silently re-baselining.
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  (void)session.onReply(
      tabFrame(frameId(snap), QStringLiteral("snapshot"),
               snapshotPayload(4242, QStringLiteral("Sign in")), kTab, 1));
  QVERIFY(!session.tabStale(kTab));

  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  QJsonObject frame =
      tabFrame(frameId(shot), QStringLiteral("screenshot"),
               screenshotPayload(pngHeaderBase64(10, 10)), kTab, 1);
  frame.insert(QStringLiteral("domEpoch"),
               1e18); // beyond the exact-integer double range
  (void)session.onReply(frame);
  QVERIFY(session.tabStale(kTab));
}

// Two agents sharing one server, each working its own tab, snapshot in turn.
// With one index per server the second snapshot carried the first tab's refs
// onto the second tab's nodes by backendNodeId -- which is only unique within
// one renderer -- so agent A's e1 silently became a button on agent B's page,
// and a click on it went to whichever tab the extension had current.
void BrowserBridgeTests::twoTabs_alternatingSnapshotsKeepIndependentRefs() {
  BrowserBridgeSession session;
  session.onHostConnected();

  const QString first =
      snapshotTab(session,
                  twoButtonPayload(10, QStringLiteral("Sign in"), 11,
                                   QStringLiteral("Help")),
                  101, 1);
  const QString signIn = refFor(first, QStringLiteral("Sign in"));
  const QString help = refFor(first, QStringLiteral("Help"));
  QVERIFY2(!signIn.isEmpty() && !help.isEmpty(), qPrintable(first));

  // Tab 202 hands out the same backendNodeIds for different elements.
  const QString second = snapshotTab(
      session,
      twoButtonPayload(10, QStringLiteral("Buy"), 11, QStringLiteral("Cancel")),
      202, 1);
  const QString buy = refFor(second, QStringLiteral("Buy"));
  const QString cancel = refFor(second, QStringLiteral("Cancel"));
  QVERIFY2(!buy.isEmpty() && !cancel.isEmpty(), qPrintable(second));
  // No name is shared between the two tabs' elements...
  const QSet<QString> names{signIn, help, buy, cancel};
  QCOMPARE(names.size(), 4);
  // ...and the first tab's refs survived the second tab's snapshot.
  QCOMPARE(session.refIndex().size(), qsizetype(4));

  // The first agent snapshots again: its elements keep the refs it holds.
  const QString again =
      snapshotTab(session,
                  twoButtonPayload(10, QStringLiteral("Sign in"), 11,
                                   QStringLiteral("Help")),
                  101, 1);
  QCOMPARE(refFor(again, QStringLiteral("Sign in")), signIn);
  QCOMPARE(refFor(again, QStringLiteral("Help")), help);

  // Each ref acts on the tab it came from, whatever tab is current.
  const auto clickA =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), signIn}});
  QVERIFY2(clickA.ok, qPrintable(clickA.error));
  QCOMPARE(clickA.frame.value(QStringLiteral("tab_id")).toInt(), 101);
  QCOMPARE(clickA.frame.value(QStringLiteral("backendNodeId")).toInt(), 10);
  (void)session.onReply(
      tabFrame(clickA.frame.value(QStringLiteral("id")).toString(),
               QStringLiteral("click"),
               QJsonObject{{QStringLiteral("ok"), true}}, 101, 1));

  const auto clickB =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), buy}});
  QVERIFY2(clickB.ok, qPrintable(clickB.error));
  QCOMPARE(clickB.frame.value(QStringLiteral("tab_id")).toInt(), 202);
  QCOMPARE(clickB.frame.value(QStringLiteral("backendNodeId")).toInt(), 10);
}

// A ref decides its own tab. A tab_id that names another one is two answers to
// "which tab", and neither is safe to pick: the call is refused naming both.
void BrowserBridgeTests::refBoundToOneTab_refusesAConflictingTabId() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString outline =
      snapshotTab(session, snapshotPayload(10, QStringLiteral("Go")), 101, 1);
  const QString go = refFor(outline, QStringLiteral("Go"));

  const auto wrong =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), go},
                                       {QStringLiteral("tab_id"), 202}});
  QVERIFY(!wrong.ok);
  QVERIFY2(wrong.error.contains(QStringLiteral("101")) &&
               wrong.error.contains(QStringLiteral("202")),
           qPrintable(wrong.error));
  QVERIFY(!session.hasOutstanding());

  const auto agreeing =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), go},
                                       {QStringLiteral("tab_id"), 101}});
  QVERIFY2(agreeing.ok, qPrintable(agreeing.error));
  QCOMPARE(agreeing.frame.value(QStringLiteral("tab_id")).toInt(), 101);
}

// One gesture, one page: a drag whose two refs came from two tabs is refused,
// and a drag given only to_ref goes to to_ref's tab.
void BrowserBridgeTests::drag_refusesEndpointsOnTwoTabs() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString source =
      refFor(snapshotTab(session, snapshotPayload(10, QStringLiteral("Source")),
                         101, 1),
             QStringLiteral("Source"));
  const QString target =
      refFor(snapshotTab(session, snapshotPayload(20, QStringLiteral("Target")),
                         202, 1),
             QStringLiteral("Target"));

  const auto across =
      session.beginCommand(QStringLiteral("browser_drag"),
                           QJsonObject{{QStringLiteral("ref"), source},
                                       {QStringLiteral("to_ref"), target}});
  QVERIFY(!across.ok);
  QVERIFY2(across.error.contains(QStringLiteral("cannot cross tabs")),
           qPrintable(across.error));

  const auto toOnly =
      session.beginCommand(QStringLiteral("browser_drag"),
                           QJsonObject{{QStringLiteral("to_ref"), target},
                                       {QStringLiteral("from_x"), 5},
                                       {QStringLiteral("from_y"), 5}});
  QVERIFY2(toOnly.ok, qPrintable(toOnly.error));
  QCOMPARE(toOnly.frame.value(QStringLiteral("tab_id")).toInt(), 202);
  QCOMPARE(toOnly.frame.value(QStringLiteral("to_backendNodeId")).toInt(), 20);
}

// Agent A's page navigating says nothing about agent B's nodes. Before tab
// binding, one navigation anywhere marked every ref on the server stale.
void BrowserBridgeTests::staleTab_leavesOtherTabsRefsLive() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString a = refFor(
      snapshotTab(session, snapshotPayload(10, QStringLiteral("A")), 101, 1),
      QStringLiteral("A"));
  const QString b = refFor(
      snapshotTab(session, snapshotPayload(20, QStringLiteral("B")), 202, 1),
      QStringLiteral("B"));

  const auto nav = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{{QStringLiteral("url"), QStringLiteral("https://a.example/")},
                  {QStringLiteral("tab_id"), 101}});
  QVERIFY2(nav.ok, qPrintable(nav.error));
  QCOMPARE(nav.frame.value(QStringLiteral("tab_id")).toInt(), 101);
  (void)session.onReply(tabFrame(frameId(nav), QStringLiteral("navigate"),
                                 QJsonObject{{QStringLiteral("ok"), true}}, 101,
                                 2));
  QVERIFY(session.tabStale(101));
  QVERIFY(!session.tabStale(202));

  const auto clickB = session.beginCommand(
      QStringLiteral("browser_click"), QJsonObject{{QStringLiteral("ref"), b}});
  QVERIFY2(clickB.ok, qPrintable(clickB.error));
  (void)session.onReply(tabFrame(frameId(clickB), QStringLiteral("click"),
                                 QJsonObject{{QStringLiteral("ok"), true}}, 202,
                                 1));
  QVERIFY(!session.tabStale(202));

  const auto clickA = session.beginCommand(
      QStringLiteral("browser_click"), QJsonObject{{QStringLiteral("ref"), a}});
  QVERIFY(!clickA.ok);
  QVERIFY2(clickA.error.contains(QStringLiteral("page changed in tab 101")),
           qPrintable(clickA.error));

  // An external change on tab 202, reported by its generation moving, marks
  // 202 and nothing else.
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"),
                           QJsonObject{{QStringLiteral("tab_id"), 202}});
  (void)session.onReply(tabFrame(frameId(shot), QStringLiteral("screenshot"),
                                 screenshotPayload(pngHeaderBase64(10, 10)),
                                 202, 5));
  QVERIFY(session.tabStale(202));
}

// Opening or selecting a tab changes which tab is CURRENT; refs are bound to
// their own tab, so neither invalidates any. And a reply that names its tab
// says so to the model -- it is how browser_new_tab hands over the tab_id.
void BrowserBridgeTests::tabSwitching_leavesRefsLiveAndRepliesNameTheirTab() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString go = refFor(
      snapshotTab(session, snapshotPayload(10, QStringLiteral("Go")), 101, 1),
      QStringLiteral("Go"));

  const auto opened =
      session.beginCommand(QStringLiteral("browser_new_tab"), {});
  const auto openedReply = session.onReply(
      tabFrame(frameId(opened), QStringLiteral("newTab"),
               QJsonObject{{QStringLiteral("ok"), true},
                           {QStringLiteral("url"), QStringLiteral("")}},
               303, 1));
  QVERIFY(!openedReply.is_error);
  QVERIFY2(openedReply.text.contains(QStringLiteral("\"tab_id\":303")),
           qPrintable(openedReply.text));
  QVERIFY(!session.tabStale(101));

  const auto selected =
      session.beginCommand(QStringLiteral("browser_select_tab"),
                           QJsonObject{{QStringLiteral("tab_id"), 101}});
  QVERIFY2(selected.ok, qPrintable(selected.error));
  // A payload that already names its tab is left as the extension wrote it.
  const auto selectedReply =
      session.onReply(tabFrame(frameId(selected), QStringLiteral("selectTab"),
                               QJsonObject{{QStringLiteral("ok"), true},
                                           {QStringLiteral("tab_id"), 101}},
                               101, 1));
  QCOMPARE(selectedReply.text.count(QStringLiteral("tab_id")), 1);
  QVERIFY(!session.tabStale(101));

  const auto click =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), go}});
  QVERIFY2(click.ok, qPrintable(click.error));
}

// goneTabIds is how the extension says a tab left this session (closed,
// released, handed back). Its refs are dropped, on any reply that carries the
// list -- a failed command included, since a closed tab is often WHY it failed.
void BrowserBridgeTests::goneTabIds_dropRefsBoundToThoseTabs() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString a = refFor(
      snapshotTab(session, snapshotPayload(10, QStringLiteral("A")), 101, 1),
      QStringLiteral("A"));
  const QString b = refFor(
      snapshotTab(session, snapshotPayload(20, QStringLiteral("B")), 202, 1),
      QStringLiteral("B"));

  const auto list = session.beginCommand(QStringLiteral("browser_tabs"), {});
  QJsonObject listReply =
      resultFrame(frameId(list), QStringLiteral("listTabs"), QJsonObject{});
  listReply.insert(QStringLiteral("goneTabIds"), QJsonArray{101});
  (void)session.onReply(listReply);
  QVERIFY(!session.refIndex().contains(a));
  QVERIFY(session.refIndex().contains(b));
  QVERIFY(!session.refIndexStale()); // dropped, not merely suspect
  const auto clickA = session.beginCommand(
      QStringLiteral("browser_click"), QJsonObject{{QStringLiteral("ref"), a}});
  QVERIFY(!clickA.ok);
  QVERIFY(clickA.error.contains(QStringLiteral("Unknown element ref")));

  const auto clickB = session.beginCommand(
      QStringLiteral("browser_click"), QJsonObject{{QStringLiteral("ref"), b}});
  (void)session.onReply(QJsonObject{
      {QStringLiteral("type"), QStringLiteral("error")},
      {QStringLiteral("id"), frameId(clickB)},
      {QStringLiteral("message"), QStringLiteral("No tab with id: 202")},
      {QStringLiteral("goneTabIds"), QJsonArray{202}}});
  QVERIFY(session.refIndex().isEmpty());

  // A list we cannot read still says SOME tab went: every tab is suspect.
  (void)snapshotTab(session, snapshotPayload(30, QStringLiteral("C")), 101, 1);
  const auto again = session.beginCommand(QStringLiteral("browser_tabs"), {});
  QJsonObject bad =
      resultFrame(frameId(again), QStringLiteral("listTabs"), QJsonObject{});
  bad.insert(QStringLiteral("goneTabIds"), QStringLiteral("101"));
  (void)session.onReply(bad);
  QVERIFY(session.tabStale(101));
}

// A ref name is issued once for the life of the server. Before, a navigation
// emptied the carry-over and the next snapshot numbered from e1 again, so a
// model still holding e1 from the old page clicked whatever was first on the
// new one -- and was told it succeeded.
void BrowserBridgeTests::refsAreNeverReusedAfterNavigationOrReconnect() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString before =
      snapshotTab(session,
                  twoButtonPayload(10, QStringLiteral("Sign in"), 11,
                                   QStringLiteral("Help")),
                  101, 1);
  const QString signIn = refFor(before, QStringLiteral("Sign in"));
  const QString help = refFor(before, QStringLiteral("Help"));

  const auto nav = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{{QStringLiteral("url"), QStringLiteral("https://b.example/")},
                  {QStringLiteral("tab_id"), 101}});
  (void)session.onReply(tabFrame(frameId(nav), QStringLiteral("navigate"),
                                 QJsonObject{{QStringLiteral("ok"), true}}, 101,
                                 2));

  // The new document reuses the old backendNodeIds for different elements.
  const QString after = snapshotTab(
      session,
      twoButtonPayload(10, QStringLiteral("Buy"), 11, QStringLiteral("Cancel")),
      101, 2);
  const QString buy = refFor(after, QStringLiteral("Buy"));
  const QString cancel = refFor(after, QStringLiteral("Cancel"));
  QVERIFY2(!buy.isEmpty() && !cancel.isEmpty(), qPrintable(after));
  const QSet<QString> names{signIn, help, buy, cancel};
  QCOMPARE(names.size(), 4);

  const auto stale =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), signIn}});
  QVERIFY(!stale.ok);
  QVERIFY2(stale.error.contains(QStringLiteral("Unknown element ref")),
           qPrintable(stale.error));

  // A reconnect clears every ref but not the count: the next name is new.
  const qint64 issued = session.highestRefIssued();
  QCOMPARE(issued, qint64(4));
  session.onHostConnected();
  const QString fresh =
      refFor(snapshotTab(session, snapshotPayload(10, QStringLiteral("Again")),
                         101, 1),
             QStringLiteral("Again"));
  QCOMPARE(fresh, QStringLiteral("e%1").arg(issued + 1));
}

// A snapshot that does not name its tab cannot have its refs bound, and
// unbound refs would act on whichever tab is current -- so nothing is
// installed, and the reply says the extension is out of date.
void BrowserBridgeTests::
    snapshotWithoutTabId_installsNothingAndSaysExtensionIsOld() {
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)snapshotTab(session, snapshotPayload(10, QStringLiteral("Kept")), 101,
                    1);
  const QJsonObject before = session.refIndex();

  const auto snap =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  const auto in = session.onReply(
      resultFrameEpoch(frameId(snap), QStringLiteral("snapshot"),
                       snapshotPayload(99, QStringLiteral("Orphan")), 3));
  QVERIFY(in.matched);
  QVERIFY(in.is_error);
  QVERIFY2(in.error.contains(QStringLiteral("older than this server")) &&
               in.error.contains(QStringLiteral("chrome://extensions")),
           qPrintable(in.error));
  QCOMPARE(session.refIndex(), before);
  QCOMPARE(session.highestRefIssued(), qint64(1));
  // It reported a DOM generation it would not attribute to a tab.
  QVERIFY(session.tabStale(101));
}

void BrowserBridgeTests::domEpochWithoutTabId_marksEveryTabStale() {
  BrowserBridgeSession session;
  session.onHostConnected();
  (void)snapshotTab(session, snapshotPayload(10, QStringLiteral("A")), 101, 1);
  (void)snapshotTab(session, snapshotPayload(20, QStringLiteral("B")), 202, 1);

  // A command that touches no tab replying with neither field is the protocol
  // working, and invalidates nothing.
  const auto list = session.beginCommand(QStringLiteral("browser_tabs"), {});
  (void)session.onReply(
      resultFrame(frameId(list), QStringLiteral("listTabs"), QJsonObject{}));
  QVERIFY(!session.refIndexStale());

  // A generation with no tab to pin it on could be any tab's.
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  (void)session.onReply(
      resultFrameEpoch(frameId(shot), QStringLiteral("screenshot"),
                       screenshotPayload(pngHeaderBase64(10, 10)), 4));
  QVERIFY(session.tabStale(101));
  QVERIFY(session.tabStale(202));
}

// A command that timed out may have changed the tab it was sent to, and only
// that tab -- unless it named none, when it ran on whichever was current.
void BrowserBridgeTests::timeout_marksOnlyTheNamedTabStale() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString a = refFor(
      snapshotTab(session, snapshotPayload(10, QStringLiteral("A")), 101, 1),
      QStringLiteral("A"));
  (void)snapshotTab(session, snapshotPayload(20, QStringLiteral("B")), 202, 1);

  QVERIFY(session
              .beginCommand(QStringLiteral("browser_click"),
                            QJsonObject{{QStringLiteral("ref"), a}})
              .ok);
  session.retireOutstanding();
  QVERIFY(session.tabStale(101));
  QVERIFY(!session.tabStale(202));

  QVERIFY(session.beginCommand(QStringLiteral("browser_reload"), {}).ok);
  session.retireOutstanding();
  QVERIFY(session.tabStale(202));
}

void BrowserBridgeTests::closeAndRelease_dropTheirTabsRefs() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const QString a = refFor(
      snapshotTab(session, snapshotPayload(10, QStringLiteral("A")), 101, 1),
      QStringLiteral("A"));
  const QString b = refFor(
      snapshotTab(session, snapshotPayload(20, QStringLiteral("B")), 202, 1),
      QStringLiteral("B"));

  const auto close =
      session.beginCommand(QStringLiteral("browser_close_tab"),
                           QJsonObject{{QStringLiteral("tab_id"), 101}});
  QVERIFY2(close.ok, qPrintable(close.error));
  (void)session.onReply(resultFrame(frameId(close), QStringLiteral("closeTab"),
                                    QJsonObject{{QStringLiteral("ok"), true}}));
  QVERIFY(!session.refIndex().contains(a));
  QVERIFY(session.refIndex().contains(b));

  const auto release =
      session.beginCommand(QStringLiteral("browser_release"),
                           QJsonObject{{QStringLiteral("tab_id"), 202},
                                       {QStringLiteral("keep_open"), true}});
  QVERIFY2(release.ok, qPrintable(release.error));
  QCOMPARE(release.frame.value(QStringLiteral("cmd")).toString(),
           QStringLiteral("release"));
  QCOMPARE(release.frame.value(QStringLiteral("keep_open")).toBool(), true);
  (void)session.onReply(resultFrame(frameId(release), QStringLiteral("release"),
                                    QJsonObject{{QStringLiteral("ok"), true}}));
  QVERIFY(session.refIndex().isEmpty());

  // Releasing without a tab lets go of every tab, and so of every ref.
  (void)snapshotTab(session, snapshotPayload(10, QStringLiteral("A")), 101, 1);
  (void)snapshotTab(session, snapshotPayload(20, QStringLiteral("B")), 202, 1);
  const auto all = session.beginCommand(QStringLiteral("browser_release"), {});
  (void)session.onReply(resultFrame(frameId(all), QStringLiteral("release"),
                                    QJsonObject{{QStringLiteral("ok"), true}}));
  QVERIFY(session.refIndex().isEmpty());
}

// clientInfo.name is whatever the connecting client chose to send; it becomes
// a tab-group title in the user's browser, so it is cut down to printable text
// of a bounded length, and left off entirely when nothing usable remains.
void BrowserBridgeTests::clientName_isSanitizedOntoEveryFrame() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto unnamed =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  QVERIFY(!unnamed.frame.contains(QStringLiteral("client")));
  session.retireOutstanding();

  // The bidi override is built at run time: the compiler rightly refuses one
  // written into a literal, which is the same attack this sanitizer exists
  // for.
  const QChar rightToLeftOverride(0x202E);
  session.setClientName(QStringLiteral("  claude\u0007-code") +
                        rightToLeftOverride +
                        QStringLiteral("\n  extra   words that  run well "
                                       "past the limit  "));
  const QString expected = QStringLiteral("claude-code extra words that run");
  QCOMPARE(session.clientName(), expected);
  QVERIFY(expected.size() <= BrowserBridgeSession::kMaxClientNameChars);

  const auto named =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  QCOMPARE(named.frame.value(QStringLiteral("client")).toString(), expected);
  session.retireOutstanding();
  // The upload pieces are command frames too.
  const auto chunk = session.beginInternalCommand(
      QStringLiteral("uploadChunk"),
      QJsonObject{{QStringLiteral("upload_id"), QStringLiteral("u-1-0")}});
  QCOMPARE(chunk.frame.value(QStringLiteral("client")).toString(), expected);
  session.retireOutstanding();

  // Nothing printable left: unknown, so omitted rather than sent empty.
  // Built from a code point, not typed: a raw left-to-right mark in source is
  // what GCC's -Wbidi-chars rejects, and what a reviewer cannot see.
  session.setClientName(QStringLiteral("\u0001\u0002") + QChar(0x200E));
  QVERIFY(session.clientName().isEmpty());
  const auto blank =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  QVERIFY(!blank.frame.contains(QStringLiteral("client")));
}

void BrowserBridgeTests::
    batch5_actionSnapshotFilterScreenshotFormatAndLeanRead() {
  BrowserBridgeSession session;
  session.onHostConnected();

  // Seed a ref so click can target it.
  const QString ref = refFor(
      snapshotTab(session, snapshotPayload(10, QStringLiteral("Go")), kTab, 1),
      QStringLiteral("Go"));

  // click with snapshot:true + snapshot_filter:"interactive" filters
  // statictext.
  const auto click =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), ref},
                                       {QStringLiteral("snapshot"), true},
                                       {QStringLiteral("snapshot_filter"),
                                        QStringLiteral("interactive")}});
  QVERIFY2(click.ok, qPrintable(click.error));
  QVERIFY(!click.frame.contains(QStringLiteral("snapshot_filter")));

  QJsonObject snap = snapshotPayload(20, QStringLiteral("Submit"));
  QJsonArray nodes = snap.value(QStringLiteral("nodes")).toArray();
  nodes.append(QJsonObject{
      {QStringLiteral("backendNodeId"), 21},
      {QStringLiteral("role"), QStringLiteral("statictext")},
      {QStringLiteral("name"), QStringLiteral("Long boilerplate noise")},
      {QStringLiteral("interactable"), false},
      {QStringLiteral("visible"), true},
      {QStringLiteral("depth"), 0}});
  snap.insert(QStringLiteral("nodes"), nodes);
  snap.insert(QStringLiteral("domEpoch"), 1);

  const auto click_in =
      session.onReply(tabFrame(frameId(click), QStringLiteral("click"),
                               QJsonObject{{QStringLiteral("ok"), true},
                                           {QStringLiteral("snapshot"), snap}},
                               kTab, 1));
  QVERIFY(!click_in.is_error);
  QVERIFY2(click_in.text.contains(QStringLiteral("Submit")),
           qPrintable(click_in.text));
  QVERIFY2(!click_in.text.contains(QStringLiteral("Long boilerplate noise")),
           qPrintable(click_in.text));

  // WebP screenshot summary reports WebP + tab_id.
  const auto shot = session.beginCommand(
      QStringLiteral("browser_screenshot"),
      QJsonObject{{QStringLiteral("format"), QStringLiteral("webp")}});
  QVERIFY2(shot.ok, qPrintable(shot.error));
  const auto shot_in = session.onReply(tabFrame(
      frameId(shot), QStringLiteral("screenshot"),
      QJsonObject{{QStringLiteral("data"), QStringLiteral("UklGRh4AAABXRUJQ")},
                  {QStringLiteral("mimeType"), QStringLiteral("image/webp")},
                  {QStringLiteral("url"), QStringLiteral("https://a.test/")},
                  {QStringLiteral("title"), QStringLiteral("A")}},
      kTab, 1));
  QVERIFY(!shot_in.is_error);
  QCOMPARE(shot_in.image_mime, QStringLiteral("image/webp"));
  QVERIFY2(shot_in.text.contains(QStringLiteral("WebP")),
           qPrintable(shot_in.text));
  QVERIFY2(shot_in.text.contains(QStringLiteral("tab_id: 7")),
           qPrintable(shot_in.text));

  // browser_read omits empty iframe fields when iframesOmitted is false.
  const auto read = session.beginCommand(QStringLiteral("browser_read"), {});
  QVERIFY2(read.ok, qPrintable(read.error));
  const auto read_in = session.onReply(
      tabFrame(frameId(read), QStringLiteral("read"),
               QJsonObject{{QStringLiteral("format"), QStringLiteral("text")},
                           {QStringLiteral("content"), QStringLiteral("Hello")},
                           {QStringLiteral("offset"), 0},
                           {QStringLiteral("total"), 5},
                           {QStringLiteral("truncated"), false},
                           {QStringLiteral("iframesOmitted"), false},
                           {QStringLiteral("omittedFrames"), QJsonArray{}},
                           {QStringLiteral("omittedFramesTruncated"), false}},
               kTab, 1));
  QVERIFY(!read_in.is_error);
  const QJsonObject read_json =
      QJsonDocument::fromJson(read_in.text.toUtf8()).object();
  QVERIFY(!read_json.contains(QStringLiteral("iframesOmitted")));
  QVERIFY(!read_json.contains(QStringLiteral("omittedFrames")));
  QVERIFY(!read_json.contains(QStringLiteral("omittedFramesTruncated")));
}

void BrowserBridgeTests::
    batch1_v118SnapshotDefaultCapO1RefsAndScreenshotFastValidation() {
  BrowserBridgeSession session;
  session.onHostConnected();

  // Build a huge snapshot (> 30,000 chars) with an on-screen heading and many
  // off-screen list items so the default standalone cap kicks in.
  QJsonArray nodes;
  nodes.append(
      QJsonObject{{QStringLiteral("role"), QStringLiteral("heading")},
                  {QStringLiteral("name"), QStringLiteral("Top Heading")},
                  {QStringLiteral("depth"), 0},
                  {QStringLiteral("interactable"), false},
                  {QStringLiteral("visible"), true},
                  {QStringLiteral("offscreen"), false}});
  nodes.append(QJsonObject{{QStringLiteral("role"), QStringLiteral("region")},
                           {QStringLiteral("name"), QStringLiteral("Feed")},
                           {QStringLiteral("depth"), 0},
                           {QStringLiteral("interactable"), false},
                           {QStringLiteral("visible"), true},
                           {QStringLiteral("backendNodeId"), 10},
                           {QStringLiteral("offscreen"), true}});
  for (int i = 0; i < 650; ++i) {
    nodes.append(QJsonObject{
        {QStringLiteral("role"), QStringLiteral("link")},
        {QStringLiteral("name"),
         QStringLiteral("Offscreen item %1 with descriptive label text for cap")
             .arg(i)},
        {QStringLiteral("depth"), 1},
        {QStringLiteral("interactable"), true},
        {QStringLiteral("visible"), true},
        {QStringLiteral("backendNodeId"), 100 + i},
        {QStringLiteral("offscreen"), true}});
  }
  const QJsonObject huge_payload{
      {QStringLiteral("url"), QStringLiteral("https://big.example/")},
      {QStringLiteral("title"), QStringLiteral("Big")},
      {QStringLiteral("viewport"), QJsonObject{{QStringLiteral("scrollX"), 0},
                                               {QStringLiteral("scrollY"), 0},
                                               {QStringLiteral("width"), 1280},
                                               {QStringLiteral("height"), 720},
                                               {QStringLiteral("scale"), 1}}},
      {QStringLiteral("nodes"), nodes}};

  // Standalone browser_snapshot without max_chars auto-elides at 30,000 chars.
  const auto snap_default =
      session.beginCommand(QStringLiteral("browser_snapshot"), QJsonObject{});
  QVERIFY(snap_default.ok);
  const auto default_in = session.onReply(tabFrame(frameId(snap_default),
                                                   QStringLiteral("snapshot"),
                                                   huge_payload, kTab, 1));
  QVERIFY(!default_in.is_error);
  QVERIFY2(default_in.text.contains(
               QStringLiteral("shortened to fit max_chars 30000")),
           qPrintable(default_in.text.right(200)));
  QVERIFY(default_in.text.size() <= 32000);

  // Explicit max_chars overrides the 30,000 default.
  const auto snap_wide =
      session.beginCommand(QStringLiteral("browser_snapshot"),
                           QJsonObject{{QStringLiteral("max_chars"), 100000}});
  QVERIFY(snap_wide.ok);
  const auto wide_in = session.onReply(tabFrame(
      frameId(snap_wide), QStringLiteral("snapshot"), huge_payload, kTab, 1));
  QVERIFY(!wide_in.is_error);
  QVERIFY(!wide_in.text.contains(QStringLiteral("shortened to fit max_chars")));
  QVERIFY(wide_in.text.size() > 35000);

  // O(1) tabForRef agrees with lazy refIndex() before and after tab drop.
  QCOMPARE(session.tabForRef(QStringLiteral("e1")), kTab);
  QCOMPARE(session.tabForRef(QStringLiteral("e99999")), qint64{0});
  QVERIFY(session.refIndex().contains(QStringLiteral("e1")));
  session.forgetTabs({kTab});
  QCOMPARE(session.tabForRef(QStringLiteral("e1")), qint64{0});
  QVERIFY(session.refIndex().isEmpty());

  // Zero-decode screenshot validation rejects invalid padding / mod-4 length /
  // non-ASCII characters and still reads PNG dimensions from the 32-char
  // prefix.
  for (const QString &bad : {QStringLiteral("ABC"), QStringLiteral("A=AA"),
                             QStringLiteral("AA\u00e9A")}) {
    const auto shot =
        session.beginCommand(QStringLiteral("browser_screenshot"), {});
    QVERIFY(shot.ok);
    const auto in = session.onReply(resultFrame(
        frameId(shot), QStringLiteral("screenshot"), screenshotPayload(bad)));
    QVERIFY2(in.is_error, qPrintable(bad));
  }
  const auto png_shot =
      session.beginCommand(QStringLiteral("browser_screenshot"), {});
  QVERIFY(png_shot.ok);
  const auto png_in = session.onReply(
      resultFrame(frameId(png_shot), QStringLiteral("screenshot"),
                  screenshotPayload(pngHeaderBase64(1440, 900))));
  QVERIFY(!png_in.is_error);
  QVERIFY2(png_in.text.contains(QStringLiteral("1440x900 PNG")),
           qPrintable(png_in.text));
}

void BrowserBridgeTests::
    batch4_v118MultiFindActionSnapshotsNamedFilesAndClipboardImage() {
  BrowserBridgeSession session;
  session.onHostConnected();
  constexpr qint64 kBatchTab = 9;

  // 1. Multi-query browser_find resolves multiple phrases in one capture and
  // installs shared refs.
  const auto find_out =
      session.beginCommand(QStringLiteral("browser_find"),
                           QJsonObject{{QStringLiteral("queries"),
                                        QJsonArray{QStringLiteral("Login"),
                                                   QStringLiteral("Help")}}});
  QVERIFY2(find_out.ok, qPrintable(find_out.error));
  QJsonObject snap_payload = snapshotPayload(50, QStringLiteral("Login"));
  QJsonArray snap_nodes = snap_payload.value(QStringLiteral("nodes")).toArray();
  snap_nodes.append(
      QJsonObject{{QStringLiteral("backendNodeId"), 51},
                  {QStringLiteral("role"), QStringLiteral("link")},
                  {QStringLiteral("name"), QStringLiteral("Help")},
                  {QStringLiteral("interactable"), true},
                  {QStringLiteral("visible"), true},
                  {QStringLiteral("depth"), 0}});
  snap_payload.insert(QStringLiteral("nodes"), snap_nodes);
  const auto find_in =
      session.onReply(tabFrame(frameId(find_out), QStringLiteral("snapshot"),
                               snap_payload, kBatchTab, 1));
  QVERIFY(!find_in.is_error);
  QVERIFY2(find_in.text.contains(QStringLiteral("[ref=e1]")) &&
               find_in.text.contains(QStringLiteral("[ref=e2]")),
           qPrintable(find_in.text));
  QCOMPARE(session.tabForRef(QStringLiteral("e2")), kBatchTab);

  // 2. browser_wait_for(snapshot:true) and browser_select_tab(snapshot:true)
  // install refs from embedded settled snapshots.
  const auto wait_out = session.beginCommand(
      QStringLiteral("browser_wait_for"),
      QJsonObject{{QStringLiteral("text"), QStringLiteral("Ready")},
                  {QStringLiteral("snapshot"), true}});
  QVERIFY2(wait_out.ok, qPrintable(wait_out.error));
  QJsonObject embedded = snapshotPayload(60, QStringLiteral("Ready Button"));
  embedded.insert(QStringLiteral("domEpoch"), 1);
  const auto wait_in = session.onReply(
      tabFrame(frameId(wait_out), QStringLiteral("waitFor"),
               QJsonObject{{QStringLiteral("ok"), true},
                           {QStringLiteral("satisfied"), true},
                           {QStringLiteral("snapshot"), embedded}},
               kBatchTab, 1));
  QVERIFY(!wait_in.is_error);
  QVERIFY2(wait_in.text.contains(QStringLiteral("Ready Button")),
           qPrintable(wait_in.text));

  // 3. Named output files for browser_print and presentation screenshot never
  // overwrite existing files on collision.
  QTemporaryDir out_dir;
  QVERIFY(out_dir.isValid());
  const QByteArray old_out = qgetenv("CHROME_CONTROL_MCP_OUTPUT_DIR");
  qputenv("CHROME_CONTROL_MCP_OUTPUT_DIR", out_dir.path().toUtf8());
  const auto restore_env = [&]() {
    if (old_out.isNull()) {
      qunsetenv("CHROME_CONTROL_MCP_OUTPUT_DIR");
    } else {
      qputenv("CHROME_CONTROL_MCP_OUTPUT_DIR", old_out);
    }
  };
  const QString pdf_b64 =
      QString::fromLatin1(QByteArray("%PDF-1.7\n%%EOF\n").toBase64());
  const auto print1 = session.beginCommand(
      QStringLiteral("browser_print"),
      QJsonObject{{QStringLiteral("filename"), QStringLiteral("report.pdf")}});
  QVERIFY2(print1.ok, qPrintable(print1.error));
  const auto print1_in = session.onReply(
      resultFrame(frameId(print1), QStringLiteral("print"),
                  QJsonObject{{QStringLiteral("data"), pdf_b64}}));
  QVERIFY(!print1_in.is_error);
  const QString saved1 = QJsonDocument::fromJson(print1_in.text.toUtf8())
                             .object()
                             .value(QStringLiteral("saved"))
                             .toString();
  QVERIFY2(saved1.endsWith(QStringLiteral("report.pdf")), qPrintable(saved1));
  const auto print2 = session.beginCommand(
      QStringLiteral("browser_print"),
      QJsonObject{{QStringLiteral("filename"), QStringLiteral("report.pdf")}});
  const auto print2_in = session.onReply(
      resultFrame(frameId(print2), QStringLiteral("print"),
                  QJsonObject{{QStringLiteral("data"), pdf_b64}}));
  QVERIFY(!print2_in.is_error);
  const QString saved2 = QJsonDocument::fromJson(print2_in.text.toUtf8())
                             .object()
                             .value(QStringLiteral("saved"))
                             .toString();
  QVERIFY2(saved2.endsWith(QStringLiteral("report-1.pdf")), qPrintable(saved2));
  const auto shot_out = session.beginCommand(
      QStringLiteral("browser_screenshot"),
      QJsonObject{{QStringLiteral("purpose"), QStringLiteral("presentation")},
                  {QStringLiteral("filename"), QStringLiteral("hero")}});
  QVERIFY2(shot_out.ok, qPrintable(shot_out.error));
  const auto shot_in = session.onReply(
      resultFrame(frameId(shot_out), QStringLiteral("screenshot"),
                  screenshotPayload(pngHeaderBase64(320, 200))));
  restore_env();
  QVERIFY(!shot_in.is_error);
  const QString saved_png = QJsonDocument::fromJson(shot_in.text.toUtf8())
                                .object()
                                .value(QStringLiteral("saved"))
                                .toString();
  QVERIFY2(saved_png.endsWith(QStringLiteral("hero.png")),
           qPrintable(saved_png));

  // 4. browser_clipboard(action:"read", include_image:true) promotes image_data
  // into the MCP image channel without echoing raw base64 in text.
  const auto clip_out = session.beginCommand(
      QStringLiteral("browser_clipboard"),
      QJsonObject{{QStringLiteral("action"), QStringLiteral("read")},
                  {QStringLiteral("include_image"), true}});
  QVERIFY2(clip_out.ok, qPrintable(clip_out.error));
  const QString img_b64 = pngHeaderBase64(64, 64);
  const auto clip_in = session.onReply(tabFrame(
      frameId(clip_out), QStringLiteral("clipboard"),
      QJsonObject{{QStringLiteral("ok"), true},
                  {QStringLiteral("action"), QStringLiteral("read")},
                  {QStringLiteral("image_data"), img_b64},
                  {QStringLiteral("image_mime"), QStringLiteral("image/png")},
                  {QStringLiteral("image_name"), QStringLiteral("clip.png")}},
      kBatchTab, 1));
  QVERIFY(!clip_in.is_error);
  QCOMPARE(clip_in.image_base64, img_b64);
  QCOMPARE(clip_in.image_mime, QStringLiteral("image/png"));
  QVERIFY(!clip_in.text.contains(img_b64));
  QVERIFY(clip_in.text.contains(QStringLiteral("clip.png")));
}

// A frame of another site keeps its id when it navigates, and its new page can
// use the same node ids: a ref into the old one must not come to name what has
// taken its number, whether the frame is captured by itself or in its page.
void BrowserBridgeTests::frame_aNewDocumentTakesNoRefsFromTheOld() {
  BrowserBridgeSession session;
  session.onHostConnected();
  const auto look = [&session](const QString &name, const QString &document,
                               bool alone) {
    const QJsonObject args =
        alone ? QJsonObject{{QStringLiteral("frame_id"), QStringLiteral("F")}}
              : QJsonObject{};
    const auto out =
        session.beginCommand(QStringLiteral("browser_snapshot"), args);
    QJsonObject frame = snapshotPayload(77, name);
    frame.insert(QStringLiteral("frameId"), QStringLiteral("F"));
    frame.insert(QStringLiteral("frameDocument"), document);
    frame.insert(QStringLiteral("parentFrameId"), QString());
    frame.insert(QStringLiteral("ownerBackendNodeId"), 5);
    QJsonObject page = snapshotPayload(77, QStringLiteral("On the page"));
    page.insert(QStringLiteral("frames"), QJsonArray{frame});
    (void)session.onReply(tabFrame(frameId(out), QStringLiteral("snapshot"),
                                   alone ? frame : page, kTab, 1));
    for (const auto &[ref, entry] : session.refIndex().asKeyValueRange()) {
      const QJsonObject held = entry.toObject();
      if (held.value(QStringLiteral("name")).toString() == name) {
        return ref.toString();
      }
    }
    return QString();
  };
  const QString cancel =
      look(QStringLiteral("Cancel"), QStringLiteral("s1:0"), false);
  QVERIFY(!cancel.isEmpty());
  // The same document again, either way it is captured: the same element.
  QCOMPARE(look(QStringLiteral("Cancel"), QStringLiteral("s1:0"), true),
           cancel);
  QCOMPARE(look(QStringLiteral("Cancel"), QStringLiteral("s1:0"), false),
           cancel);
  // The next one, in a process of its own and then in the same.
  const QString pay =
      look(QStringLiteral("Pay"), QStringLiteral("s2:0"), false);
  QVERIFY(!pay.isEmpty() && pay != cancel);
  QVERIFY(!session.refIndex().contains(cancel));
  const QString send =
      look(QStringLiteral("Send"), QStringLiteral("s2:1"), true);
  QVERIFY(!send.isEmpty() && send != pay && send != cancel);
  QVERIFY(!session.refIndex().contains(pay));
}

void BrowserBridgeTests::
    batch5_v118OopifFramesPerFrameRefPreservationAndBinding() {
  BrowserBridgeSession session;
  session.onHostConnected();
  constexpr int kOopifTab = 88;

  // 1. Snapshot the main frame -> e1 is bound to (tab 88, main frame "").
  const auto snap_main =
      session.beginCommand(QStringLiteral("browser_snapshot"), {});
  QVERIFY2(snap_main.ok, qPrintable(snap_main.error));
  const auto main_in = session.onReply(
      tabFrame(frameId(snap_main), QStringLiteral("snapshot"),
               twoButtonPayload(101, QStringLiteral("Open Modal"), 102,
                                QStringLiteral("Help")),
               kOopifTab, 1));
  QVERIFY(!main_in.is_error);
  QVERIFY(!main_in.text.contains(QStringLiteral("frame_id:")));

  // 2. Snapshot an OOPIF on the same tab -> e3/e4 bound to (tab 88, "OOPIF-A"),
  // while e1/e2 on the main frame stay alive!
  const auto snap_frame = session.beginCommand(
      QStringLiteral("browser_snapshot"),
      QJsonObject{{QStringLiteral("tab_id"), kOopifTab},
                  {QStringLiteral("frame_id"), QStringLiteral("OOPIF-A")}});
  QVERIFY2(snap_frame.ok, qPrintable(snap_frame.error));
  QCOMPARE(snap_frame.frame.value(QStringLiteral("frame_id")).toString(),
           QStringLiteral("OOPIF-A"));
  QJsonObject oopif_payload =
      twoButtonPayload(101, QStringLiteral("Pay"), 202, QStringLiteral("Back"));
  oopif_payload.insert(QStringLiteral("frameId"), QStringLiteral("OOPIF-A"));
  const auto frame_in =
      session.onReply(tabFrame(frameId(snap_frame), QStringLiteral("snapshot"),
                               oopif_payload, kOopifTab, 1));
  QVERIFY(!frame_in.is_error);
  QVERIFY(frame_in.text.contains(QStringLiteral("frame_id: OOPIF-A")));

  // 3. Clicking the OOPIF ref (e3) automatically injects frame_id:"OOPIF-A",
  // and clicking the main-frame ref (e1) still works without frame_id.
  const auto click_oopif = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e3")}});
  QVERIFY2(click_oopif.ok, qPrintable(click_oopif.error));
  QCOMPARE(click_oopif.frame.value(QStringLiteral("tab_id")).toInt(),
           kOopifTab);
  QCOMPARE(click_oopif.frame.value(QStringLiteral("frame_id")).toString(),
           QStringLiteral("OOPIF-A"));
  QCOMPARE(click_oopif.frame.value(QStringLiteral("backendNodeId")).toInt(),
           101);
  (void)session.onReply(tabFrame(frameId(click_oopif), QStringLiteral("click"),
                                 QJsonObject{{QStringLiteral("ok"), true}},
                                 kOopifTab, 1));

  const auto click_main = session.beginCommand(
      QStringLiteral("browser_click"),
      QJsonObject{{QStringLiteral("ref"), QStringLiteral("e1")}});
  QVERIFY2(click_main.ok, qPrintable(click_main.error));
  QCOMPARE(click_main.frame.value(QStringLiteral("tab_id")).toInt(), kOopifTab);
  QVERIFY(!click_main.frame.contains(QStringLiteral("frame_id")));
  QCOMPARE(click_main.frame.value(QStringLiteral("backendNodeId")).toInt(),
           101);
  (void)session.onReply(tabFrame(frameId(click_main), QStringLiteral("click"),
                                 QJsonObject{{QStringLiteral("ok"), true}},
                                 kOopifTab, 1));

  // 4. Re-snapshotting OOPIF-A carries e3 on backendNodeId 101 without dropping
  // main-frame e1, and a top-frame navigation (domEpoch 1 -> 2) invalidates
  // both.
  const auto nav =
      session.beginCommand(QStringLiteral("browser_navigate"),
                           QJsonObject{{QStringLiteral("tab_id"), kOopifTab},
                                       {QStringLiteral("url"),
                                        QStringLiteral("https://next.test/")}});
  QVERIFY2(nav.ok, qPrintable(nav.error));
  (void)session.onReply(tabFrame(frameId(nav), QStringLiteral("navigate"),
                                 QJsonObject{{QStringLiteral("ok"), true}},
                                 kOopifTab, 2));
  QVERIFY(!session
               .beginCommand(
                   QStringLiteral("browser_click"),
                   QJsonObject{{QStringLiteral("ref"), QStringLiteral("e3")}})
               .ok);
}

void BrowserBridgeTests::
    v1181_staleRefTabMismatchAgentReleaseAndClippedScreenshot() {
  BrowserBridgeSession session;
  session.onHostConnected();

  // Snapshot two tabs belonging to two agents: tab 101 (e1/e2) and tab 202
  // (e3/e4).
  const QString snap101 = snapshotTab(
      session,
      twoButtonPayload(10, QStringLiteral("Post"), 11, QStringLiteral("Draft")),
      101, 1);
  const QString ref101 = refFor(snap101, QStringLiteral("Post"));
  QVERIFY(!ref101.isEmpty());
  const QString snap202 = snapshotTab(
      session,
      twoButtonPayload(20, QStringLiteral("Like"), 21, QStringLiteral("Share")),
      202, 1);
  const QString ref202 = refFor(snap202, QStringLiteral("Like"));
  QVERIFY(!ref202.isEmpty());

  // P0 #1: Advance tab 202's DOM epoch so ref202 is now stale. Passing ref202
  // with tab_id: 101 MUST report the tab-mismatch error rather than telling the
  // tab-101 caller that tab 202 changed.
  const auto nav202 = session.beginCommand(
      QStringLiteral("browser_navigate"),
      QJsonObject{{QStringLiteral("tab_id"), 202},
                  {QStringLiteral("url"), QStringLiteral("https://b.test/2")}});
  QVERIFY2(nav202.ok, qPrintable(nav202.error));
  (void)session.onReply(tabFrame(frameId(nav202), QStringLiteral("navigate"),
                                 QJsonObject{{QStringLiteral("ok"), true}}, 202,
                                 2));
  QVERIFY(session.tabStale(202));

  const auto cross_tab =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("tab_id"), 101},
                                       {QStringLiteral("ref"), ref202}});
  QVERIFY(!cross_tab.ok);
  QVERIFY2(cross_tab.error.contains(QStringLiteral("belongs to tab 202")) &&
               cross_tab.error.contains(QStringLiteral("tab_id 101")),
           qPrintable(cross_tab.error));

  // #5: Calling with ref202 on its own tab reports staleness and recommends
  // browser_find or browser_snapshot.
  const auto stale_same_tab =
      session.beginCommand(QStringLiteral("browser_click"),
                           QJsonObject{{QStringLiteral("ref"), ref202}});
  QVERIFY(!stale_same_tab.ok);
  QVERIFY2(stale_same_tab.error.contains(
               QStringLiteral("page changed in tab 202")) &&
               stale_same_tab.error.contains(
                   QStringLiteral("browser_find or browser_snapshot")),
           qPrintable(stale_same_tab.error));

  // Re-snapshot tab 202 so both tabs have live refs before testing agent
  // release.
  const QString snap202_live = snapshotTab(
      session,
      twoButtonPayload(20, QStringLiteral("Like"), 21, QStringLiteral("Share")),
      202, 2);
  const QString ref202_live = refFor(snap202_live, QStringLiteral("Like"));
  QVERIFY(!ref202_live.isEmpty());

  // #2: Releasing agent "alpha" (tab 101) when another agent still holds tab
  // 202 drops ONLY tab 101's refs via goneTabIds and leaves tab 202 live.
  const auto rel = session.beginCommand(
      QStringLiteral("browser_release"),
      QJsonObject{{QStringLiteral("agent"), QStringLiteral("alpha")}});
  QVERIFY2(rel.ok, qPrintable(rel.error));
  QCOMPARE(rel.frame.value(QStringLiteral("agent")).toString(),
           QStringLiteral("alpha"));
  QJsonObject rel_frame =
      resultFrame(frameId(rel), QStringLiteral("release"),
                  QJsonObject{{QStringLiteral("ok"), true},
                              {QStringLiteral("released"), QJsonArray{101}},
                              {QStringLiteral("tabs_still_held"), 0},
                              {QStringLiteral("other_agents_tabs_held"), 1}});
  rel_frame.insert(QStringLiteral("goneTabIds"), QJsonArray{101});
  const auto rel_in = session.onReply(rel_frame);
  QVERIFY(!rel_in.is_error);
  QVERIFY(!session.refIndex().contains(ref101));
  QVERIFY(session.refIndex().contains(ref202_live));

  // #11: Screenshot reply with zoom.clipped appends a clipping note.
  const auto shot =
      session.beginCommand(QStringLiteral("browser_screenshot"),
                           QJsonObject{{QStringLiteral("tab_id"), 202},
                                       {QStringLiteral("ref"), ref202_live}});
  QVERIFY2(shot.ok, qPrintable(shot.error));
  QJsonObject shot_payload = screenshotPayload(pngHeaderBase64(120, 80));
  shot_payload.insert(QStringLiteral("zoom"),
                      QJsonObject{{QStringLiteral("x"), 0},
                                  {QStringLiteral("y"), 0},
                                  {QStringLiteral("width"), 120},
                                  {QStringLiteral("height"), 80},
                                  {QStringLiteral("clipped"), true},
                                  {QStringLiteral("clipped_edges"),
                                   QJsonArray{QStringLiteral("top"),
                                              QStringLiteral("right")}}});
  const auto shot_in = session.onReply(tabFrame(
      frameId(shot), QStringLiteral("screenshot"), shot_payload, 202, 2));
  QVERIFY(!shot_in.is_error);
  QVERIFY2(shot_in.text.contains(QStringLiteral("extends past the viewport")) &&
               shot_in.text.contains(QStringLiteral("top/right")),
           qPrintable(shot_in.text));
}

QTEST_MAIN(BrowserBridgeTests)
#include "test_browser_bridge.moc"
