// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_bridge.h"

#include "chrome_control_mcp/browser_contract.h"

#include <QByteArray>
#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QStandardPaths>

#include <algorithm>
#include <cmath>
#include <optional>

namespace chrome_control_mcp::browser {

namespace {

QString compactJson(const QJsonObject &object) {
  return QString::fromUtf8(
      QJsonDocument(object).toJson(QJsonDocument::Compact));
}

// A screenshot payload is page-influenced in size (a full-page capture scales
// with the document height). Cap the base64 length so a pathological page
// cannot flood the model context or the transport; a rejected capture returns
// an honest error, not a silent truncation. 16 MiB of base64 is ~12 MiB of PNG
// -- ample for any real viewport.
constexpr int kMaxScreenshotBase64 = 16 * 1024 * 1024;

// A printed PDF scales with the page; cap the base64 so a pathological document
// cannot flood the transport. 24 MiB of base64 is ~18 MiB of PDF; a rejected
// print returns an honest error telling the caller to narrow it with
// page_ranges.
constexpr int kMaxPdfBase64 = 24 * 1024 * 1024;
constexpr int kMaxTraceBase64 = 24 * 1024 * 1024;

// A generic (non-snapshot/screenshot/PDF) reply -- e.g. a browser_read of page
// content -- flows straight into the model's text context as compact JSON. The
// native-messaging decoder permits a frame up to kMaxNativeMessageBytes (64
// MiB), so without a response-side cap a hostile or pathological page could
// flood the transport and the model context. 8 MiB of JSON text is far beyond
// any real page read; a larger reply is refused with an honest error, matching
// the way screenshot/PDF replies are capped rather than passed through.
constexpr int kMaxReplyTextChars = 8 * 1024 * 1024;

// Standalone browser_snapshot and action-embedded snapshots cap their rendered
// outline at 30,000 characters by default (eliding off-screen regions rather
// than truncating blindly) so giant pages never flood model context. Callers
// can still pass an explicit max_chars up to 200,000 on browser_snapshot.
constexpr int kDefaultSnapshotChars = 30'000;

// The argument that marks a search as one for targets (beginLocate). It never
// leaves this session: what is sent is the search itself.
constexpr QLatin1StringView kLocateKey{"locate"};

// The words a search sends along (searchWords): a large page is then asked only
// for the elements that can have them. An extension older than 1.19.0 reads the
// whole page.
constexpr QLatin1StringView kWordsKey{"words"};

// And the names a search for targets sends beside them (targetNames).
constexpr QLatin1StringView kNamesKey{"names"};

// How long the page may take to change before a search that is made again.
constexpr QLatin1StringView kPauseKey{"pause_ms"};

void setLists(QJsonObject &frame, QLatin1StringView key,
              const QVector<QStringList> &lists) {
  QJsonArray all;
  for (const QStringList &each : lists) {
    all.append(QJsonArray::fromStringList(each));
  }
  if (all.isEmpty()) {
    frame.remove(key);
  } else {
    frame.insert(key, all);
  }
}

// What a capture of part of a page lacks for the search it was made for.
BrowserBridgeSession::Incoming::Lacks lacking(const SnapshotView &view,
                                              const QJsonObject &sent_args) {
  using Lacks = BrowserBridgeSession::Incoming::Lacks;
  if (!sent_args.contains(kLocateKey)) {
    FindQuery query;
    (void)findQueryFrom(sent_args, &query); // checked when it was sent
    return settles(view, query) ? Lacks::kNone : Lacks::kNotEnough;
  }
  Lacks lacks = Lacks::kNone;
  const QJsonArray phrases = sent_args.value(kLocateKey).toArray();
  for (qsizetype i = 0; i < phrases.size(); ++i) {
    switch (
        targetAnswer(view, phrases.at(i).toString(), view.exact.contains(i))) {
    case TargetAnswer::kFound:
      break;
    case TargetAnswer::kNone:
      return Lacks::kNothing;
    case TargetAnswer::kUnsure:
      lacks = Lacks::kNotEnough;
      break;
    }
  }
  return lacks;
}

// How many refs one tab may hold: those of its last capture, and those kept
// from before it when it was cut short.
constexpr qsizetype kMaxTabRefs = qsizetype{2} * kMaxSearchNodes;

// The most lines of a capture kept for a later one to be compared with.
constexpr qsizetype kMaxLookLines = 10'000;

// Upper bound for a trustworthy domEpoch: within IEEE-754 double exact integer
// range (2^53). Anything negative, NaN/Inf, fractional, or larger is rejected.
constexpr double kMaxTrustworthyDomEpoch = 9.0e15;

// Strictly validate RFC 4648 base64 directly on QStringView with zero heap
// allocations: non-empty, length divisible by 4, standard alphabet
// [A-Za-z0-9+/], with optional '=' or '==' padding only at the very end.
bool isValidBase64(QStringView data) {
  const qsizetype len = data.size();
  if (len == 0 || (len % 4) != 0) {
    return false;
  }
  const auto isBase64Digit = [](QChar ch) {
    const char16_t u = ch.unicode();
    return (u >= u'A' && u <= u'Z') || (u >= u'a' && u <= u'z') ||
           (u >= u'0' && u <= u'9') || u == u'+' || u == u'/';
  };
  const qsizetype body_end = len - 2;
  for (qsizetype i = 0; i < body_end; ++i) {
    if (!isBase64Digit(data.at(i))) {
      return false;
    }
  }
  const QChar c1 = data.at(len - 2);
  const QChar c2 = data.at(len - 1);
  if (c2 == QLatin1Char('=')) {
    return c1 == QLatin1Char('=') || isBase64Digit(c1);
  }
  return isBase64Digit(c1) && isBase64Digit(c2);
}

// 24 PNG header bytes encode to exactly 32 base64 characters (no padding).
constexpr qsizetype kPngHeaderBase64Chars = 32;

bool domEpochFromJson(const QJsonValue &value, quint64 *out) {
  if (!value.isDouble()) {
    return false;
  }
  const double raw = value.toDouble(-1.0);
  if (!std::isfinite(raw) || raw < 0.0 || raw > kMaxTrustworthyDomEpoch ||
      std::abs(raw - std::trunc(raw)) > 0.0) {
    return false;
  }
  if (out != nullptr) {
    *out = static_cast<quint64>(raw);
  }
  return true;
}

// Where browser_print PDFs and presentation screenshots land: the user's
// Downloads under a ChromeControlMCP subfolder -- or
// CHROME_CONTROL_MCP_OUTPUT_DIR when set. The name is timestamped and written
// exclusively (QIODevice::NewOnly) so two calls within the same millisecond
// never clobber each other, and a failed write removes any partial file.
QString outputDirectory() {
  QString dir = qEnvironmentVariable("CHROME_CONTROL_MCP_OUTPUT_DIR").trimmed();
  if (dir.isEmpty()) {
    dir = QStandardPaths::writableLocation(QStandardPaths::DownloadLocation);
    if (dir.isEmpty()) {
      dir = QStandardPaths::writableLocation(QStandardPaths::TempLocation);
    }
    dir = QDir(dir).filePath(QStringLiteral("ChromeControlMCP"));
  }
  return QDir::cleanPath(dir);
}

// Derive a safe base filename inside outputDirectory() from an optional caller
// request, falling back to `<prefix><timestamp>` when omitted or invalid.
QString normalizedOutputStem(const QString &requested_filename,
                             const QString &prefix, const QString &extension) {
  const QString trimmed = requested_filename.trimmed();
  if (!trimmed.isEmpty() && !trimmed.contains(QLatin1Char('/')) &&
      !trimmed.contains(QLatin1Char('\\')) &&
      !trimmed.contains(QLatin1Char(':')) &&
      !trimmed.contains(QStringLiteral("..")) &&
      !trimmed.startsWith(QLatin1Char('.'))) {
    QString base = trimmed;
    if (base.endsWith(extension, Qt::CaseInsensitive)) {
      base.chop(extension.size());
    }
    if (!base.isEmpty()) {
      return base;
    }
  }
  const QString stamp = QDateTime::currentDateTime().toString(
      QStringLiteral("yyyyMMdd-hhmmss-zzz"));
  return prefix + stamp;
}

} // namespace

bool openOutputFile(const QString &prefix, const QString &extension,
                    const QString &what, QFile *file, QString *error_out,
                    const QString &requested_filename) {
  const QString dir = outputDirectory();
  if (!QDir().mkpath(dir)) {
    *error_out = QStringLiteral("Cannot create the output folder %1.").arg(dir);
    return false;
  }
  const QString stem =
      normalizedOutputStem(requested_filename, prefix, extension);
  constexpr int kMaxCollisionAttempts = 100;
  for (int attempt = 0; attempt < kMaxCollisionAttempts; ++attempt) {
    const QString suffix =
        attempt == 0 ? QString() : QStringLiteral("-%1").arg(attempt);
    file->setFileName(QDir(dir).filePath(stem + suffix + extension));
    if (file->open(QIODevice::WriteOnly | QIODevice::NewOnly)) {
      return true;
    }
  }
  *error_out =
      QStringLiteral("Cannot write the %1 to %2.").arg(what, file->fileName());
  return false;
}

namespace {

bool writeUniqueOutputFile(const QString &prefix, const QString &extension,
                           const QByteArray &bytes, const QString &what,
                           QString *path_out, QString *error_out,
                           const QString &requested_filename = {}) {
  QFile file;
  if (!openOutputFile(prefix, extension, what, &file, error_out,
                      requested_filename)) {
    return false;
  }
  const QString chosen = file.fileName();
  // flush() forces the buffered bytes to the OS and surfaces a write error
  // (disk full, quota) that a bare write()==size check would miss. Remove the
  // partial file on any failure so no corrupt artifact is left behind.
  if (file.write(bytes) != bytes.size() || !file.flush()) {
    file.close();
    QFile::remove(chosen);
    *error_out = QStringLiteral("Cannot write the %1 to %2.").arg(what, chosen);
    return false;
  }
  file.close();
  *path_out = chosen;
  return true;
}

// Only image types WE emit are honored; anything else is coerced to PNG so a
// tampered or unexpected mimeType can never turn the image block into an
// arbitrary content type.
QString sanitizedImageMime(const QString &mime) {
  if (mime == QLatin1String("image/png") ||
      mime == QLatin1String("image/jpeg") ||
      mime == QLatin1String("image/webp")) {
    return mime;
  }
  return QStringLiteral("image/png");
}

// PNG header field offsets/lengths (fixed by the PNG spec): the 8-byte
// signature, the IHDR chunk type at byte 12, and the big-endian width@16 /
// height@20. Reading height@20..23 needs at least 24 bytes present.
constexpr int kPngSignatureLength = 8;
constexpr int kPngChunkTypeLength = 4;
constexpr int kPngIhdrTypeOffset = 12;
constexpr int kPngWidthOffset = 16;
constexpr int kPngHeightOffset = 20;
constexpr int kPngMinHeaderBytes = 24;

// Read the true pixel dimensions from a PNG's IHDR chunk: 8-byte signature,
// then a chunk whose type at offset 12 is "IHDR" with big-endian width@16 and
// height@20. This is the authoritative image size regardless of
// devicePixelRatio / clip / emulation, and it is a bounded, fixed-offset read
// of the (untrusted) payload. Returns false unless it is a valid PNG header
// with positive dimensions.
bool pngDimensions(const QByteArray &png, int &width, int &height) {
  // Read through QByteArray's own bounded operations rather than raw pointers:
  // GCC 16 with Qt 6.12's headers takes constData() for the one-byte empty
  // buffer on a path the size check has already ruled out, and refuses the
  // build (-Werror=array-bounds).
  static constexpr char kSignature[] = "\x89PNG\r\n\x1a\n";
  if (png.size() < kPngMinHeaderBytes ||
      png.first(kPngSignatureLength) !=
          QByteArrayView(kSignature, kPngSignatureLength) ||
      png.sliced(kPngIhdrTypeOffset, kPngChunkTypeLength) !=
          QByteArrayView("IHDR")) {
    return false;
  }
  const auto byte = [&png](int at) {
    return static_cast<quint32>(static_cast<unsigned char>(png.at(at)));
  };
  const auto be32 = [&byte](int offset) {
    return (byte(offset) << 24U) | (byte(offset + 1) << 16U) |
           (byte(offset + 2) << 8U) | byte(offset + 3);
  };
  width = static_cast<int>(be32(kPngWidthOffset));
  height = static_cast<int>(be32(kPngHeightOffset));
  return width > 0 && height > 0;
}

// The summary line for a screenshot, using the PNG's own IHDR dimensions when
// available and naming the image format and tab_id.
QString screenshotSummary(const QByteArray &bytes, const QString &mime,
                          qint64 tab_id) {
  QString format = QStringLiteral("PNG");
  if (mime == QLatin1String("image/jpeg")) {
    format = QStringLiteral("JPEG");
  } else if (mime == QLatin1String("image/webp")) {
    format = QStringLiteral("WebP");
  }
  int width = 0;
  int height = 0;
  QString summary =
      (mime == QLatin1String("image/png") &&
       pngDimensions(bytes, width, height))
          ? QStringLiteral("Captured a %1x%2 %3 screenshot of the active tab.")
                .arg(width)
                .arg(height)
                .arg(format)
          : QStringLiteral("Captured a %1 screenshot of the active tab.")
                .arg(format);
  if (tab_id > 0) {
    summary += QStringLiteral(" tab_id: %1.").arg(tab_id);
  }
  return summary;
}

// A full-page capture of a document past Chrome's raster limit holds only its
// top (and left) slice, and the image alone looks whole. The extension reports
// the document's size and the slice's; this says so, in CSS px, so a model does
// not reason about "the whole page" from part of it. Empty when not clipped.
QString clippedNote(const QJsonObject &payload) {
  if (!payload.value(QStringLiteral("clipped")).toBool()) {
    return {};
  }
  return QStringLiteral(" The page is %1x%2 CSS px, past the browser's "
                        "capture limit: this image holds only its top-left "
                        "%3x%4.")
      .arg(payload.value(QStringLiteral("content_width")).toInt())
      .arg(payload.value(QStringLiteral("content_height")).toInt())
      .arg(payload.value(QStringLiteral("captured_width")).toInt())
      .arg(payload.value(QStringLiteral("captured_height")).toInt());
}

// The tab_id line is what tells a model sharing this server with other agents
// which tab these refs act on, so it can pass the same tab_id to the calls
// that follow. One multi-argument arg() so the page-controlled url and title
// are substituted in a single pass: chained arg() calls would rescan them, and
// a title containing "%4" would have the outline spliced into it.
QString formatSnapshot(const SnapshotView &view, qint64 tab_id) {
  const QString body = view.outline.isEmpty()
                           ? QStringLiteral("(no interactable elements found)")
                           : view.outline;
  const QString title_line =
      view.title.isEmpty() ? QString()
                           : QStringLiteral("title: %1\n").arg(view.title);
  const QString frame_line =
      view.frame_id.isEmpty()
          ? QString()
          : QStringLiteral("frame_id: %1\n").arg(view.frame_id);
  return QStringLiteral("url: %1\n%2tab_id: %3\n%4elements: %5\n%6")
      .arg(view.url, title_line, QString::number(tab_id), frame_line,
           QString::number(view.element_count), body);
}

// A find's reply: the tab line, then the matches. One multi-argument arg() so
// the page-controlled url and title are substituted in a single pass.
QString formatFind(const SnapshotView &view, qint64 tab_id,
                   const QString &found) {
  const QString title_line =
      view.title.isEmpty() ? QString()
                           : QStringLiteral("title: %1\n").arg(view.title);
  const QString frame_line =
      view.frame_id.isEmpty()
          ? QString()
          : QStringLiteral("frame_id: %1\n").arg(view.frame_id);
  return QStringLiteral("url: %1\n%2tab_id: %3\n%4%5")
      .arg(view.url, title_line, QString::number(tab_id), frame_line, found);
}

// A snapshot shown under options: the same head, and how many of the page's
// lines these options show.
QString formatOutline(const SnapshotView &view, qint64 tab_id,
                      const Outline &outline) {
  const QString body =
      outline.shown == 0
          ? QStringLiteral("(nothing on the page matches these options)\n") +
                outline.text
          : outline.text;
  const QString title_line =
      view.title.isEmpty() ? QString()
                           : QStringLiteral("title: %1\n").arg(view.title);
  const QString frame_line =
      view.frame_id.isEmpty()
          ? QString()
          : QStringLiteral("frame_id: %1\n").arg(view.frame_id);
  const int shown_elements =
      outline.scoped_ref ? outline.elements : view.element_count;
  return QStringLiteral(
             "url: %1\n%2tab_id: %3\n%4elements: %5\nshown: %6 of %7 "
             "lines\n%8")
      .arg(view.url, title_line, QString::number(tab_id), frame_line,
           QString::number(shown_elements), QString::number(outline.shown),
           QString::number(outline.total), body);
}

// Commands that land a tab on a new document, after which any ref from that
// tab's prior snapshot is meaningless. Programmatic navigation keeps CDP
// attached (no onDetached fires), so the bridge must invalidate refs itself.
// selectTab/newTab are no longer here: they change which tab is CURRENT, and a
// ref is bound to its own tab, not to whichever one is current, so they leave
// every ref valid.
bool isNavigationCmd(const QString &cmd) {
  return cmd == QLatin1String("navigate") || cmd == QLatin1String("back") ||
         cmd == QLatin1String("forward") || cmd == QLatin1String("reload");
}

// The tab a reply says it acted on, or 0 when it names none. A malformed id
// is read as naming none, so it fails closed wherever "no tab" does.
qint64 replyTabId(const QJsonObject &frame) {
  qint64 tab = 0;
  return tabIdFromJson(frame.value(QStringLiteral("tabId")), &tab) ? tab : 0;
}

// The tab a ref is bound to, or 0 when it is unknown or unbound.
qint64 refTabId(const RefIndexMap &ref_map, const QString &ref) {
  const auto it = ref_map.constFind(ref);
  if (it == ref_map.constEnd() || !it->has_tab_id || !it->tab_id_valid) {
    return 0;
  }
  return it->tab_id;
}

// Why a snapshot reply that does not name its tab installs nothing. Refs it
// could not bind would act on whichever tab is current when they are used --
// the very cross-agent retargeting tab binding exists to stop -- and the only
// extension that omits the field is one older than this server.
QString snapshotWithoutTabError() {
  return QStringLiteral(
      "The browser extension did not say which tab this snapshot came from, "
      "so its refs cannot be bound to a tab and none were kept. The extension "
      "Chrome is running is older than this server: reload the Chrome Control "
      "MCP extension at chrome://extensions (or restart Chrome) so Chrome "
      "loads the copy installed with this server.");
}

// A result-typed frame is NOT implicitly a success: the extension may report an
// operation-level failure as {ok:false} inside the payload. When it does, fill
// `incoming` as an error (preferring the payload's own error/message text over
// a generic fallback) and report handled; otherwise leave `incoming` untouched
// so the caller proceeds to the success paths.
bool fillPayloadFailure(const QJsonObject &payload,
                        BrowserBridgeSession::Incoming &incoming) {
  if (!payload.value(QStringLiteral("ok")).isBool() ||
      payload.value(QStringLiteral("ok")).toBool()) {
    return false;
  }
  incoming.is_error = true;
  QString message = payload.value(QStringLiteral("error")).toString();
  if (message.isEmpty()) {
    message = payload.value(QStringLiteral("message")).toString();
  }
  incoming.error = message.isEmpty()
                       ? QStringLiteral("Browser command reported failure.")
                       : message;
  return true;
}

} // namespace

void BrowserBridgeSession::clearOutstanding() {
  outstanding_id_.clear();
  outstanding_cmd_.clear();
  outstanding_tab_id_ = 0;
  outstanding_mutates_ = true;
  outstanding_tool_.clear();
  outstanding_args_ = QJsonObject{};
}

void BrowserBridgeSession::clearRefs() {
  ref_map_.clear();
  tab_refs_.clear();
  ref_index_cache_ = QJsonObject{};
  ref_index_dirty_ = false;
  tabs_.clear(); // no tab has refs, so none has a staleness or a baseline
}

const QJsonObject &BrowserBridgeSession::refIndex() const {
  if (ref_index_dirty_) {
    QJsonObject materialized;
    for (auto it = ref_map_.constBegin(); it != ref_map_.constEnd(); ++it) {
      const RefEntry &entry = it.value();
      QJsonObject obj{{QStringLiteral("backendNodeId"), entry.backend_node_id},
                      {QStringLiteral("role"), entry.role},
                      {QStringLiteral("name"), entry.name}};
      if (entry.has_tab_id) {
        obj.insert(QStringLiteral("tabId"), entry.tab_id);
      }
      if (!entry.frame_id.isEmpty()) {
        obj.insert(QStringLiteral("frameId"), entry.frame_id);
      }
      materialized.insert(it.key(), obj);
    }
    ref_index_cache_ = std::move(materialized);
    ref_index_dirty_ = false;
  }
  return ref_index_cache_;
}

qint64 BrowserBridgeSession::tabForRef(const QString &ref) const {
  return refTabId(ref_map_, ref);
}

qint64 BrowserBridgeSession::tabOfRefs(const QJsonObject &arguments) const {
  QStringList refs;
  for (const QString &key : {QStringLiteral("ref"), QStringLiteral("to_ref"),
                             QStringLiteral("submit_ref")}) {
    refs.append(arguments.value(key).toString());
  }
  for (const QJsonValue field :
       arguments.value(QStringLiteral("fields")).toArray()) {
    refs.append(field.toObject().value(QStringLiteral("ref")).toString());
  }
  for (const QString &ref : std::as_const(refs)) {
    if (const qint64 tab = ref.isEmpty() ? 0 : tabForRef(ref); tab > 0) {
      return tab;
    }
  }
  return 0;
}

void BrowserBridgeSession::onHostConnected() {
  connected_ = true;
  clearRefs();
  clearOutstanding();
  ++session_epoch_; // new browser session: any in-flight reply is for a dead
                    // one
}

void BrowserBridgeSession::onHostDisconnected() {
  connected_ = false;
  clearRefs();
  clearOutstanding();
  ++session_epoch_;
}

void BrowserBridgeSession::onConnectionsChanged(bool any_connected) {
  connected_ = any_connected;
  clearOutstanding();
  ++session_epoch_;
}

void BrowserBridgeSession::forgetTabs(const QSet<qint64> &tabs) {
  for (const qint64 tab : tabs) {
    dropTab(tab);
  }
}

QSet<qint64> BrowserBridgeSession::trackedTabs() const {
  QSet<qint64> tracked;
  for (auto it = tabs_.constBegin(); it != tabs_.constEnd(); ++it) {
    tracked.insert(it.key());
  }
  for (auto it = tab_refs_.constBegin(); it != tab_refs_.constEnd(); ++it) {
    if (!it.value().isEmpty()) {
      tracked.insert(it.key());
    }
  }
  return tracked;
}

void BrowserBridgeSession::onDetached() {
  markAllStale();
  // A snapshot already in flight was captured against the now-detached DOM;
  // move the epoch so its reply cannot install ref_index or clear the stale
  // flag.
  ++session_epoch_;
}

void BrowserBridgeSession::retireOutstanding() {
  const qint64 tab = outstanding_tab_id_;
  const bool mutates = outstanding_mutates_;
  clearOutstanding();
  if (!mutates) {
    return;
  }
  if (tab != 0) {
    markTabStale(tab);
  } else {
    markAllStale();
  }
}

BrowserBridgeSession::TabRefState &
BrowserBridgeSession::trackTab(qint64 tab_id) {
  auto it = tabs_.find(tab_id);
  if (it == tabs_.end()) {
    it = tabs_.insert(tab_id, TabRefState{});
  }
  return it.value();
}

void BrowserBridgeSession::markTabStale(qint64 tab_id) {
  // A tab with no refs has nothing to invalidate, and its next snapshot starts
  // clean either way, so only a tab already tracked is marked.
  const auto it = tabs_.find(tab_id);
  if (it != tabs_.end()) {
    it->stale = true;
    it->last_shown_refs.clear();
  }
}

void BrowserBridgeSession::markStaleIfReplaced(qint64 tab_id,
                                               const QJsonObject &frame) {
  const auto it = tabs_.constFind(tab_id);
  quint64 epoch = 0;
  if (it != tabs_.constEnd() && it->have_dom_epoch &&
      domEpochFromJson(frame.value(QStringLiteral("domEpoch")), &epoch) &&
      epoch != it->dom_epoch) {
    markTabStale(tab_id);
  }
}

void BrowserBridgeSession::markAllStale() {
  for (TabRefState &state : tabs_) {
    state.stale = true;
    state.last_shown_refs.clear();
  }
}

void BrowserBridgeSession::eraseTabRefs(qint64 tab_id) {
  // O(refs in tab) removal via per-tab ref list instead of rebuilding the
  // entire cross-tab index.
  const QVector<QString> refs = tab_refs_.take(tab_id);
  if (refs.isEmpty()) {
    return;
  }
  for (const QString &ref : refs) {
    ref_map_.remove(ref);
  }
  ref_index_dirty_ = true;
}

void BrowserBridgeSession::dropTab(qint64 tab_id) {
  eraseTabRefs(tab_id);
  tabs_.remove(tab_id);
}

bool BrowserBridgeSession::refIndexStale() const {
  return std::ranges::any_of(
      tabs_, [](const TabRefState &state) { return state.stale; });
}

bool BrowserBridgeSession::tabStale(qint64 tab_id) const {
  return tabs_.value(tab_id).stale;
}

QString BrowserBridgeSession::sanitizeClientName(const QString &raw) {
  QString kept;
  kept.reserve(raw.size());
  for (const QChar ch : raw) {
    // isPrint already refuses every Other_* category: control characters,
    // format characters (bidi overrides that would reorder a tab-group
    // title), and lone surrogate halves. Line and paragraph separators are
    // "printable" by that rule and still break a one-line title, so they go
    // too.
    const QChar::Category category = ch.category();
    if (ch.isPrint() && category != QChar::Separator_Line &&
        category != QChar::Separator_Paragraph) {
      kept.append(ch);
    }
  }
  return kept.simplified().left(kMaxClientNameChars).trimmed();
}

void BrowserBridgeSession::setClientName(const QString &raw) {
  client_name_ = sanitizeClientName(raw);
}

QString
BrowserBridgeSession::staleRefError(const QJsonObject &arguments) const {
  // Every ref an action carries is gated: browser_drag targets a second
  // element via to_ref and browser_fill_form one per field, so a stale tab
  // must refuse an action carrying ANY of them, not just the primary one. Only
  // the ref's OWN tab matters -- another agent's tab navigating says nothing
  // about this one's nodes.
  QStringList refs;
  for (const char *key : {"ref", "to_ref", "submit_ref"}) {
    const QJsonValue value = arguments.value(QLatin1String(key));
    if (value.isString()) {
      refs.append(value.toString());
    }
  }
  const QJsonValue fields = arguments.value(QStringLiteral("fields"));
  for (const QJsonValue field : fields.toArray()) {
    const QJsonValue value = field.toObject().value(QStringLiteral("ref"));
    if (value.isString()) {
      refs.append(value.toString());
    }
  }
  for (const QString &ref : refs) {
    const qint64 tab = refTabId(ref_map_, ref);
    if (tab != 0 && tabStale(tab)) {
      return QStringLiteral(
                 "The page changed in tab %1 since its last capture; call "
                 "browser_find or browser_snapshot (with tab_id %1) before "
                 "acting on an element.")
          .arg(tab);
    }
  }
  return QString();
}

BrowserBridgeSession::Outgoing
BrowserBridgeSession::refuse(const QString &reason) {
  return {.frame = QJsonObject{}, .ok = false, .error = reason};
}

QString
BrowserBridgeSession::argumentsError(const QString &tool,
                                     const QJsonObject &arguments) const {
  // Validate ref->tab_id bindings BEFORE staleness so a caller passing a ref
  // from another agent's tab with its own tab_id is refused for the tab
  // mismatch rather than told to re-snapshot the other agent's tab.
  const ExtensionCommand command =
      buildExtensionCommandWithRefs(tool, arguments, ref_map_);
  if (!command.ok) {
    return command.error;
  }
  return staleRefError(arguments);
}

QJsonObject
BrowserBridgeSession::previewCommand(const QString &tool,
                                     const QJsonObject &arguments) const {
  const ExtensionCommand command =
      buildExtensionCommandWithRefs(tool, arguments, ref_map_);
  if (!command.ok || !staleRefError(arguments).isEmpty()) {
    return {};
  }
  return command.command;
}

BrowserBridgeSession::Outgoing
BrowserBridgeSession::beginCommand(const QString &tool,
                                   const QJsonObject &arguments) {
  if (!connected_) {
    return refuse(
        QStringLiteral("Browser not connected: the Chrome Control MCP "
                       "browser-control extension is not attached."));
  }
  if (!outstanding_id_.isEmpty()) {
    return refuse(QStringLiteral("A browser action is already in progress."));
  }
  const ExtensionCommand command =
      buildExtensionCommandWithRefs(tool, arguments, ref_map_);
  if (!command.ok) {
    return refuse(command.error);
  }
  const QString stale = staleRefError(arguments);
  if (!stale.isEmpty()) {
    return refuse(stale);
  }
  const QString id = QStringLiteral("b-%1").arg(++counter_);
  Outgoing out;
  out.ok = true;
  out.frame = command.command;
  // A capture brings the cross-site iframes of the page with it, each shown
  // where it stands; a search looks through more of the page than a snapshot
  // shows. An extension older than 1.19.0 ignores both.
  const bool searches = tool == QLatin1String("browser_find");
  if (searches || tool == QLatin1String("browser_snapshot") ||
      arguments.value(QStringLiteral("snapshot")).toBool()) {
    out.frame.insert(QStringLiteral("include_frames"), true);
  }
  if (searches) {
    out.frame.insert(QStringLiteral("max_nodes"), kMaxSearchNodes);
    FindQuery query;
    (void)findQueryFrom(arguments, &query); // checked with the command
    setLists(out.frame, kWordsKey, searchWords(query));
    search_sent_ = arguments;
    search_args_ = arguments;
  }
  out.frame.insert(QStringLiteral("type"), QStringLiteral("command"));
  out.frame.insert(QStringLiteral("id"), id);
  if (!client_name_.isEmpty()) {
    out.frame.insert(QStringLiteral("client"), client_name_);
  }
  if (!origin_policy_.isEmpty()) {
    out.frame.insert(QStringLiteral("origin_policy"), origin_policy_);
  }
  outstanding_id_ = id;
  // Record the cmd WE sent, the tab WE named, and the epoch it was issued
  // under; state mutations on the reply are keyed to these, never to the
  // untrusted reply frame's own claim about what it was.
  outstanding_cmd_ = command.command.value(QStringLiteral("cmd")).toString();
  // The tools whose reply is shaped by what was asked: a find, snapshot or
  // read by their options, a screenshot or print by its purpose/filename, a
  // clipboard read opting into image blocks, or a trace asked to be saved.
  const bool shaped = tool == QLatin1String("browser_find") ||
                      tool == QLatin1String("browser_snapshot") ||
                      tool == QLatin1String("browser_read") ||
                      tool == QLatin1String("browser_screenshot") ||
                      tool == QLatin1String("browser_print") ||
                      tool == QLatin1String("browser_performance") ||
                      tool == QLatin1String("browser_clipboard") ||
                      arguments.value(QStringLiteral("snapshot")).toBool();
  outstanding_tool_ = shaped ? tool : QString();
  outstanding_args_ = shaped ? arguments : QJsonObject{};
  outstanding_tab_id_ = 0;
  (void)tabIdFromJson(command.command.value(QStringLiteral("tab_id")),
                      &outstanding_tab_id_);
  outstanding_mutates_ = true;
  outstanding_epoch_ = session_epoch_;
  return out;
}

BrowserBridgeSession::Outgoing
BrowserBridgeSession::beginLocate(const QStringList &phrases,
                                  const QJsonObject &arguments,
                                  std::chrono::milliseconds pause) {
  // The search browser_find makes, answered another way.
  QJsonObject search{{QStringLiteral("query"), phrases.value(0)}};
  for (const QString &key :
       {QStringLiteral("tab_id"), QStringLiteral("frame_id")}) {
    if (arguments.contains(key)) {
      search.insert(key, arguments.value(key));
    }
  }
  // A call that gives one element by its ref means the tab of that one.
  if (const qint64 tab = tabOfRefs(arguments);
      tab != 0 && !search.contains(QStringLiteral("tab_id"))) {
    search.insert(QStringLiteral("tab_id"), tab);
  }
  Outgoing out = beginCommand(QStringLiteral("browser_find"), search);
  if (out.ok) {
    outstanding_args_ =
        QJsonObject{{kLocateKey, QJsonArray::fromStringList(phrases)}};
    search_args_ = outstanding_args_;
    const QVector<QStringList> words = targetWords(phrases);
    setLists(out.frame, kWordsKey, words);
    setLists(out.frame, kNamesKey,
             words.isEmpty() ? words : targetNames(phrases));
    if (pause.count() > 0) {
      out.frame.insert(kPauseKey, static_cast<qint64>(pause.count()));
    }
  }
  return out;
}

BrowserBridgeSession::Outgoing BrowserBridgeSession::askForAll() {
  const QJsonObject read_by = search_args_;
  Outgoing out = beginCommand(QStringLiteral("browser_find"), search_sent_);
  if (out.ok) {
    outstanding_args_ = read_by;
    search_args_ = read_by;
    out.frame.remove(kWordsKey);
  }
  return out;
}

QString BrowserBridgeSession::describeRef(const QString &ref) const {
  const auto it = ref_map_.constFind(ref);
  if (it == ref_map_.cend()) {
    return ref;
  }
  return it->name.isEmpty()
             ? it->role
             : it->role + QStringLiteral(" \"") + it->name + QLatin1Char('"');
}

BrowserBridgeSession::Outgoing
BrowserBridgeSession::beginInternalCommand(const QString &cmd,
                                           const QJsonObject &payload,
                                           qint64 tab_id, bool mutates_dom) {
  if (!connected_) {
    return refuse(
        QStringLiteral("Browser not connected: the Chrome Control MCP "
                       "browser-control extension is not attached."));
  }
  if (!outstanding_id_.isEmpty()) {
    return refuse(QStringLiteral("A browser action is already in progress."));
  }
  const QString id = QStringLiteral("b-%1").arg(++counter_);
  Outgoing out;
  out.ok = true;
  out.frame = payload;
  out.frame.insert(QStringLiteral("cmd"), cmd);
  out.frame.insert(QStringLiteral("type"), QStringLiteral("command"));
  out.frame.insert(QStringLiteral("id"), id);
  if (!client_name_.isEmpty()) {
    out.frame.insert(QStringLiteral("client"), client_name_);
  }
  if (!origin_policy_.isEmpty()) {
    out.frame.insert(QStringLiteral("origin_policy"), origin_policy_);
  }
  outstanding_id_ = id;
  outstanding_cmd_ = cmd;
  outstanding_tool_.clear();
  outstanding_args_ = QJsonObject{};
  outstanding_tab_id_ = tab_id;
  outstanding_mutates_ = mutates_dom;
  outstanding_epoch_ = session_epoch_;
  return out;
}

qint64 BrowserBridgeSession::fillResult(const QString &sent_cmd,
                                        quint64 sent_epoch, qint64 sent_tab,
                                        const QString &sent_tool,
                                        const QJsonObject &sent_args,
                                        const QJsonObject &frame,
                                        Incoming &incoming) {
  const QJsonObject payload = frame.value(QStringLiteral("payload")).toObject();
  // A result-typed frame is NOT implicitly a success: the extension may report
  // an operation-level failure as {ok:false} inside the payload. Treat that as
  // an error rather than passing the failed payload through as a successful
  // text/ref/screenshot/PDF result.
  if (fillPayloadFailure(payload, incoming)) {
    return 0;
  }
  if (sent_cmd == QLatin1String("snapshot")) {
    return fillSnapshotResult(sent_epoch, sent_tool, sent_args, frame,
                              incoming);
  }
  if (sent_cmd == QLatin1String("read")) {
    fillReadResult(frame, sent_args, incoming);
    return 0;
  }
  if (sent_cmd == QLatin1String("screenshot")) {
    fillScreenshotResult(payload, sent_args, replyTabId(frame), incoming);
    return 0;
  }
  if (sent_cmd == QLatin1String("print")) {
    fillPrintResult(payload, sent_args, incoming);
    return 0;
  }
  if (sent_cmd == QLatin1String("clipboard") &&
      sent_args.value(QStringLiteral("action")).toString() ==
          QLatin1String("read") &&
      sent_args.value(QStringLiteral("include_image")).toBool()) {
    fillClipboardResult(frame, incoming);
    return 0;
  }
  if (sent_cmd == QLatin1String("performance") &&
      sent_args.value(QStringLiteral("save")).toBool()) {
    fillPerformanceResult(frame, incoming);
    return 0;
  }
  applyCommandEffect(sent_cmd, sent_tab, frame);
  // Decided by what this server asked for, as a screenshot's purpose is: a
  // reply carrying a snapshot nobody asked for is shown as the JSON it is.
  if (sent_args.value(QStringLiteral("snapshot")).toBool() &&
      payload.value(QStringLiteral("snapshot")).isObject()) {
    return fillActionSnapshotResult(sent_epoch, sent_args, frame, incoming);
  }
  fillGenericResult(frame, incoming);
  return 0;
}

qint64 BrowserBridgeSession::fillActionSnapshotResult(
    quint64 sent_epoch, const QJsonObject &sent_args, const QJsonObject &frame,
    Incoming &incoming) {
  QJsonObject payload = frame.value(QStringLiteral("payload")).toObject();
  const QJsonObject capture =
      payload.take(QStringLiteral("snapshot")).toObject();
  QJsonObject action = frame;
  action.insert(QStringLiteral("payload"), payload);
  fillGenericResult(action, incoming);
  if (incoming.is_error) {
    return 0;
  }
  // The capture names the document generation it was taken in, and that must
  // be the generation the reply reports: a page replaced between the two would
  // bind these refs to nodes the tab no longer has. A browser session changed
  // underneath the whole exchange is refused the same way.
  const qint64 tab = replyTabId(frame);
  quint64 captured_epoch = 0;
  quint64 reply_epoch = 0;
  if (sent_epoch != session_epoch_ || tab == 0 ||
      !domEpochFromJson(capture.value(QStringLiteral("domEpoch")),
                        &captured_epoch) ||
      !domEpochFromJson(frame.value(QStringLiteral("domEpoch")),
                        &reply_epoch) ||
      captured_epoch != reply_epoch) {
    incoming.text += QStringLiteral(
        "\nThe page changed after its snapshot was taken, so none is shown; "
        "call browser_snapshot for its refs.");
    return 0;
  }
  markStaleIfReplaced(tab, frame);
  QSet<QString> known;
  bool had_baseline = false;
  SnapshotView view =
      installSnapshot(capture, tab, &known, &had_baseline, false);
  OutlineOptions options;
  const QString requested_filter =
      sent_args.value(QStringLiteral("snapshot_filter")).toString();
  const QString changes = requested_filter == QLatin1String("changes")
                              ? changesReply(view, tab)
                              : QString();
  if (requested_filter == QLatin1String("interactive") ||
      requested_filter == QLatin1String("viewport")) {
    options.filter = requested_filter;
  }
  // Cap action-embedded snapshots at 30,000 chars so clicking on a large page
  // with snapshot:true never floods context or triggers file diversion.
  if (options.any() ||
      estimateSnapshotOutlineSize(view) > kDefaultSnapshotChars) {
    options.max_chars = kDefaultSnapshotChars;
  }
  QString rendered;
  QString shown;
  if (!changes.isEmpty()) {
    rendered = changes;
    shown = QStringLiteral("filter=changes\n") + changes;
  } else if (options.any()) {
    const Outline outline = renderOutline(view, options);
    if (outline.error.isEmpty()) {
      rendered = formatOutline(view, tab, outline);
      shown = QStringLiteral("ref=%1 depth=%2 filter=%3 max_chars=%4\n")
                  .arg(options.ref)
                  .arg(options.depth)
                  .arg(options.filter)
                  .arg(options.max_chars) +
              outline.text;
    } else {
      view.outline = buildSnapshotOutline(view);
      rendered = formatSnapshot(view, tab);
      shown = view.outline;
    }
  } else {
    view.outline = buildSnapshotOutline(view);
    rendered = formatSnapshot(view, tab);
    shown = view.outline;
  }
  (void)recordSnapshot(tab, shown, view.element_count);
  TabRefState &state = trackTab(tab);
  state.last_shown_refs.clear();
  state.last_shown_refs.reserve(view.ref_entries.size());
  for (const auto &[ref, entry] : view.ref_entries) {
    state.last_shown_refs.insert(ref);
  }
  incoming.text += QLatin1Char('\n') + rendered;
  return tab;
}

SnapshotView
BrowserBridgeSession::installSnapshot(const QJsonObject &capture, qint64 tab,
                                      QSet<QString> *known, bool *had_baseline,
                                      bool build_outline, int max_nodes) {
  // Carry THIS tab's previous refs so a node keeps the ref it was already
  // issued: a model holding e29 from an earlier snapshot must not have it
  // silently become a different element because something above it gained a
  // ref. Only this tab's -- a backendNodeId is unique within one renderer, so
  // another tab's node 42 is a different element. Never carried once the tab
  // is stale -- set when its document may have changed (a navigation), where a
  // backendNodeId from the old document does not name the same node in the
  // new one.
  const bool stale = tabStale(tab);
  // Part of a page is nothing to compare the next look with: the last whole one
  // stays that.
  const bool partial = capture.value(QStringLiteral("partial")).toBool();
  previous_look_ = {};
  if (stale) {
    trackTab(tab).look = {};
  } else if (!partial) {
    previous_look_ = std::exchange(trackTab(tab).look, CapturedLines{});
  }
  const QString target_frame =
      capture.value(QStringLiteral("frameId")).toString().trimmed();
  // The documents this capture holds: its own, and the frames shown inside it.
  SnapshotRenderOptions render{.build_outline = build_outline,
                               .build_json_ref_index = false,
                               .max_nodes = max_nodes};
  // And which one each is now: a ref into the one a frame showed before is
  // dead.
  QHash<QString, QString> documents;
  const auto holds = [&render, &documents](const QString &frame_id,
                                           const QJsonObject &shown) {
    render.frame_refs.insert(frame_id, {});
    documents.insert(frame_id,
                     shown.value(QStringLiteral("frameDocument")).toString());
  };
  holds(target_frame, capture);
  for (const QJsonValue value :
       capture.value(QStringLiteral("frames")).toArray()) {
    const QJsonObject frame = value.toObject();
    holds(frame.value(QStringLiteral("frameId")).toString().trimmed(), frame);
  }
  // The frames the tab still has. A page that keeps swapping its frames would
  // otherwise leave the refs of every one it ever had behind it.
  std::optional<QSet<QString>> live_frames;
  if (const QJsonValue live = capture.value(QStringLiteral("liveFrameIds"));
      live.isArray()) {
    live_frames.emplace();
    for (const QJsonValue id : live.toArray()) {
      live_frames->insert(id.toString().trimmed());
    }
  }
  const QVector<QString> previous_refs = tab_refs_.take(tab);
  QVector<QString> kept_refs;
  QHash<QString, RefEntry> prior;
  if (!stale) {
    known->reserve(previous_refs.size());
  }
  for (const QString &ref : previous_refs) {
    const auto it = ref_map_.find(ref);
    if (it == ref_map_.end()) {
      continue;
    }
    if (!stale) {
      const auto held = render.frame_refs.find(it->frame_id);
      if (held != render.frame_refs.end()) {
        if (it->frame_document == documents.value(it->frame_id)) {
          held->insert(it->backend_node_id, ref);
          known->insert(ref);
          prior.insert(ref, *it);
        }
      } else if (it->frame_id.isEmpty() || !live_frames.has_value() ||
                 live_frames->contains(it->frame_id)) {
        // Keep refs from other frames on this tab alive so peeking into an
        // OOPIF does not wipe main-frame refs (or sibling frame refs).
        kept_refs.append(ref);
        continue;
      }
    }
    ref_map_.erase(it);
  }
  const QHash<qint64, QString> carried = render.frame_refs.take(target_frame);
  const auto state = tabs_.constFind(tab);
  *had_baseline =
      !stale && state != tabs_.constEnd() && state->snapshot_seq > 0;
  // New nodes are numbered above every ref this session has EVER issued, on
  // any tab: a ref that left the index must answer "Unknown element ref", not
  // come back naming a different node.
  SnapshotView view =
      renderSnapshot(capture, carried, ref_high_water_ + 1, render);
  // Install this tab's new refs in O(N) into the hash map and per-tab ref
  // list; other tabs' refs and other frames' refs on this tab remain untouched.
  QVector<QString> new_tab_refs = std::move(kept_refs);
  new_tab_refs.reserve(new_tab_refs.size() + view.ref_entries.size());
  for (const auto &[ref, raw_entry] : view.ref_entries) {
    RefEntry entry = raw_entry;
    entry.tab_id = tab;
    entry.has_tab_id = true;
    entry.tab_id_valid = true;
    entry.frame_document = documents.value(entry.frame_id);
    ref_map_[ref] = std::move(entry);
    new_tab_refs.append(ref);
    prior.remove(ref);
  }
  // A capture cut short says nothing about the elements past the cut: one found
  // by a search that looked further is still where it was, and its ref still
  // names it. Nor does one of part of the page about the rest.
  if (view.truncated || partial) {
    for (auto it = prior.cbegin();
         it != prior.cend() && new_tab_refs.size() < kMaxTabRefs; ++it) {
      ref_map_[it.key()] = it.value();
      new_tab_refs.append(it.key());
    }
  }
  if (!new_tab_refs.isEmpty()) {
    tab_refs_[tab] = std::move(new_tab_refs);
  }
  ref_index_dirty_ = true;
  ref_high_water_ = std::max(ref_high_water_, view.highest_ref);
  trackTab(tab).stale = false;
  if (!partial && view.lines.size() <= kMaxLookLines) {
    trackTab(tab).look = {.lines = view.lines,
                          .frame_id = view.frame_id,
                          .truncated = view.truncated};
  }
  return view;
}

QString BrowserBridgeSession::changesReply(const SnapshotView &view,
                                           qint64 tab) const {
  if (previous_look_.lines.isEmpty() ||
      previous_look_.frame_id != view.frame_id) {
    return {};
  }
  const std::optional<QString> changes =
      outlineChanges(previous_look_, {.lines = view.lines,
                                      .frame_id = view.frame_id,
                                      .truncated = view.truncated});
  return changes.has_value() ? formatFind(view, tab, *changes + view.notes)
                             : QString();
}

int BrowserBridgeSession::recordSnapshot(qint64 tab, const QString &shown,
                                         int element_count) {
  TabRefState &state = trackTab(tab);
  const QByteArray digest =
      QCryptographicHash::hash(shown.toUtf8(), QCryptographicHash::Sha256);
  const int repeats = state.snapshot_seq > 0 && digest == state.outline_digest
                          ? state.snapshot_seq
                          : 0;
  state.snapshot_seq += 1;
  state.outline_digest = digest;
  state.element_count = element_count;
  return repeats;
}

qint64 BrowserBridgeSession::fillSnapshotResult(quint64 sent_epoch,
                                                const QString &sent_tool,
                                                const QJsonObject &sent_args,
                                                const QJsonObject &frame,
                                                Incoming &incoming) {
  // Only a reply to a snapshot WE issued may install refs -- and only if the
  // browser session has not changed underneath it (no detach/reconnect since
  // we asked), so a snapshot of a now-dead DOM is never trusted for
  // act-by-ref.
  if (sent_epoch != session_epoch_) {
    incoming.text = QStringLiteral("The page changed while the snapshot was "
                                   "being taken; call browser_snapshot "
                                   "again.");
    if (sent_args.contains(kLocateKey)) {
      incoming.is_error = true; // its text would be taken for refs
      incoming.error = std::exchange(incoming.text, QString());
    }
    return 0;
  }
  const qint64 tab = replyTabId(frame);
  if (tab == 0) {
    incoming.is_error = true;
    incoming.error = snapshotWithoutTabError();
    // The reply still reported a DOM generation it would not attribute to a
    // tab: whatever changed cannot be placed, so every tab is suspect.
    if (frame.contains(QStringLiteral("domEpoch"))) {
      markAllStale();
    }
    return 0;
  }
  markStaleIfReplaced(tab, frame);
  QSet<QString> known;
  bool had_baseline = false;
  const bool searching = sent_tool == QLatin1String("browser_find");
  SnapshotView view = installSnapshot(
      frame.value(QStringLiteral("payload")).toObject(), tab, &known,
      &had_baseline, /*build_outline=*/false, searching ? kMaxSearchNodes : 0);
  // The capture is installed whatever the tool shows of it: a find and a
  // snapshot leave the tab's refs the same, so either serves every later call.
  // browser_find reads view.lines directly and never needs view.outline.
  if (view.partial) {
    incoming.lacks = lacking(view, sent_args);
    if (incoming.lacks != Incoming::Lacks::kNone) {
      return tab;
    }
  }
  if (sent_args.contains(kLocateKey)) {
    QStringList refs;
    for (const QJsonValue phrase : sent_args.value(kLocateKey).toArray()) {
      const QString ref =
          resolveTarget(view, phrase.toString(), &incoming.error);
      if (ref.isEmpty()) {
        incoming.is_error = true;
        incoming.error += view.notes;
        return tab;
      }
      refs.append(ref);
    }
    incoming.text = refs.join(QLatin1Char('\n'));
    return tab;
  }
  if (searching) {
    FindQuery query;
    (void)findQueryFrom(sent_args, &query); // checked when it was sent
    incoming.text = formatFind(view, tab, renderFind(view, query));
    return tab;
  }
  OutlineOptions options;
  (void)outlineOptionsFrom(sent_args, &options); // checked when it was sent
  // Default standalone browser_snapshot to a 30,000-character cap when the
  // caller did not pass max_chars and the outline exceeds the default budget
  // (or when other outline options are active, where renderOutline elides only
  // if the filtered result still exceeds 30,000 chars).
  if (options.max_chars == 0 &&
      (options.any() ||
       estimateSnapshotOutlineSize(view) > kDefaultSnapshotChars)) {
    options.max_chars = kDefaultSnapshotChars;
  }
  Outline outline;
  const QString changes = options.changes ? changesReply(view, tab) : QString();
  if (options.any()) {
    outline = renderOutline(view, options);
    if (!outline.error.isEmpty()) {
      incoming.is_error = true;
      incoming.error = outline.error;
      return tab;
    }
  } else {
    view.outline = buildSnapshotOutline(view);
  }
  // What the next if_changed compares against: the outline as shown, under
  // the options it was shown with -- the same page shown another way is not
  // "unchanged". The url and title are left out: a clock in the title must
  // not make a page look changed.
  const QString frame_key =
      view.frame_id.isEmpty()
          ? QString()
          : QStringLiteral("frame_id=%1\n").arg(view.frame_id);
  const QString shown =
      frame_key +
      (options.any()
           ? QStringLiteral("ref=%1 depth=%2 filter=%3 max_chars=%4\n")
                     .arg(options.ref)
                     .arg(options.depth)
                     .arg(options.filter)
                     .arg(options.max_chars) +
                 outline.text
           : view.outline) +
      changes; // another way of showing the page, never the same as a whole one
  const QSet<QString> previously_shown =
      had_baseline ? trackTab(tab).last_shown_refs : QSet<QString>{};
  const int repeats = recordSnapshot(tab, shown, view.element_count);
  TabRefState &state = trackTab(tab);
  state.last_shown_refs.clear();
  state.last_shown_refs.reserve(view.ref_entries.size());
  for (const auto &[ref, entry] : view.ref_entries) {
    state.last_shown_refs.insert(ref);
  }
  const bool if_changed =
      sent_args.value(QStringLiteral("if_changed")).toBool();
  if (!changes.isEmpty()) {
    incoming.text = changes;
    return tab;
  }
  if (if_changed && had_baseline && repeats > 0) {
    const QString title_line =
        view.title.isEmpty() ? QString()
                             : QStringLiteral("title: %1\n").arg(view.title);
    const QString frame_line =
        view.frame_id.isEmpty()
            ? QString()
            : QStringLiteral("frame_id: %1\n").arg(view.frame_id);
    incoming.text =
        QStringLiteral("url: %1\n%2tab_id: %3\n%4unchanged since "
                       "snapshot %5 (%6 elements); its refs still work\n")
            .arg(view.url, title_line, QString::number(tab), frame_line,
                 QString::number(repeats), QString::number(view.element_count));
    return tab;
  }
  if (if_changed && had_baseline) {
    markNewRefs(&view, previously_shown.isEmpty() ? known : previously_shown);
    if (options.any()) {
      outline = renderOutline(view, options);
    }
  }
  incoming.text = options.any() ? formatOutline(view, tab, outline)
                                : formatSnapshot(view, tab);
  return tab;
}

void BrowserBridgeSession::fillReadResult(const QJsonObject &frame,
                                          const QJsonObject &sent_args,
                                          Incoming &incoming) {
  ReadRequest request;
  (void)readRequestFrom(sent_args, &request); // checked when it was sent
  QJsonObject payload = frame.value(QStringLiteral("payload")).toObject();
  const QString error = pageRead(payload, request);
  if (!error.isEmpty()) {
    incoming.is_error = true;
    incoming.error = error;
    return;
  }
  if (!payload.value(QStringLiteral("iframesOmitted")).toBool(false) &&
      payload.value(QStringLiteral("omittedFrames")).toArray().isEmpty()) {
    payload.remove(QStringLiteral("iframesOmitted"));
    payload.remove(QStringLiteral("omittedFrames"));
    payload.remove(QStringLiteral("omittedFramesTruncated"));
  }
  QJsonObject paged = frame;
  paged.insert(QStringLiteral("payload"), payload);
  fillGenericResult(paged, incoming);
}

void BrowserBridgeSession::applyCommandEffect(const QString &sent_cmd,
                                              qint64 sent_tab,
                                              const QJsonObject &frame) {
  // After a navigation lands, refs from that tab's prior snapshot no longer map
  // to live nodes; refuse act-by-ref there until its next snapshot. Both the
  // tab we named and the tab the reply names are marked, so a reply that
  // disagrees with the command cannot leave either one live; a reply that
  // names no tab cannot be placed at all, so every tab is marked.
  if (isNavigationCmd(sent_cmd)) {
    const qint64 acted = replyTabId(frame);
    if (sent_tab != 0) {
      markTabStale(sent_tab);
    }
    if (acted != 0) {
      markTabStale(acted);
    } else {
      markAllStale();
    }
    return;
  }
  // A closed tab's refs can never act again. The tab we named is the one the
  // extension closed; without one it closed the tab its reply names.
  if (sent_cmd == QLatin1String("closeTab")) {
    const qint64 closed = sent_tab != 0 ? sent_tab : replyTabId(frame);
    if (closed != 0) {
      dropTab(closed);
    }
    return;
  }
  // A released tab is no longer this session's to act on, whether it was
  // closed or handed back to the user. Releasing without a tab_id clears all
  // refs only when the whole session stood down (not when scoped to one agent
  // while sibling agents still hold tabs -- those dropped tabs were already
  // evicted by reconcileTabRefs via goneTabIds).
  if (sent_cmd == QLatin1String("release")) {
    if (sent_tab != 0) {
      dropTab(sent_tab);
    } else {
      const QJsonObject payload =
          frame.value(QStringLiteral("payload")).toObject();
      if (payload.value(QStringLiteral("tabs_still_held")).toInt(0) <= 0 &&
          payload.value(QStringLiteral("other_agents_tabs_held")).toInt(0) <=
              0) {
        clearRefs();
      }
    }
  }
}

void BrowserBridgeSession::fillGenericResult(const QJsonObject &frame,
                                             Incoming &incoming) {
  QJsonObject payload = frame.value(QStringLiteral("payload")).toObject();
  // Say which tab the command acted on when the payload does not already: it
  // is how browser_new_tab hands the model the tab_id to pass to every later
  // call, and how any reply confirms which tab it touched.
  const qint64 tab = replyTabId(frame);
  if (tab != 0 && !payload.contains(QStringLiteral("tab_id")) &&
      !payload.contains(QStringLiteral("tabId"))) {
    payload.insert(QStringLiteral("tab_id"), tab);
  }
  // A generic reply is echoed verbatim into the model context. Cap its size the
  // way screenshot/PDF replies are capped so a hostile/pathological page reply
  // (up to the 64 MiB decoder limit) cannot flood the transport; refuse an
  // oversized reply with an honest error.
  const QString reply_text = compactJson(payload);
  if (reply_text.size() > kMaxReplyTextChars) {
    incoming.is_error = true;
    incoming.error = QStringLiteral(
        "The browser reply is too large to return; narrow the request.");
    return;
  }
  incoming.text = reply_text;
}

void BrowserBridgeSession::reconcileDomEpoch(const QString &sent_cmd,
                                             qint64 installed_tab,
                                             const QJsonObject &frame) {
  const qint64 tab = replyTabId(frame);
  if (!frame.contains(QStringLiteral("domEpoch"))) {
    if (tab != 0) {
      // tabId and domEpoch travel together. Once a tab has a baseline, a reply
      // that names the tab but DROPS its marker is a downgrade that would
      // silently disable external-change detection there (a relayed,
      // web-page-influenced frame could strip it to hide a navigation) --
      // fail closed for that tab.
      const auto it = tabs_.constFind(tab);
      if (it != tabs_.constEnd() && it->have_dom_epoch) {
        markTabStale(tab);
      }
    } else if (frame.contains(QStringLiteral("tabId")) ||
               commandIsTabScoped(sent_cmd)) {
      // A tabId we cannot read, or a command that acted on a tab replying as
      // if it touched none: what changed cannot be placed on one tab, so
      // every tab is suspect. Neither field on a command that never touches a
      // tab (listing tabs or windows) is the protocol working as intended.
      markAllStale();
    }
    return;
  }
  // A present marker must be a non-negative integer within the exact-integer
  // double range. A malformed value (string, negative, NaN, or beyond 2^53)
  // cannot be trusted as a baseline, and casting it straight to quint64 is UB
  // -- fail closed by marking refs stale.
  quint64 epoch = 0;
  if (!domEpochFromJson(frame.value(QStringLiteral("domEpoch")), &epoch)) {
    if (tab != 0) {
      markTabStale(tab);
    } else {
      markAllStale();
    }
    return;
  }
  // A DOM generation with no tab to attribute it to: the change it reports
  // could be on any tab, so fail closed on all of them.
  if (tab == 0) {
    markAllStale();
    return;
  }
  // A snapshot just installed for this tab re-baselines it: its refs match
  // THIS DOM generation.
  if (installed_tab == tab) {
    TabRefState &state = trackTab(tab);
    state.dom_epoch = epoch;
    state.have_dom_epoch = true;
    return;
  }
  // Any other reply whose epoch differs from the tab's baseline means that
  // tab's DOM changed underneath its refs -- an EXTERNAL navigation or CDP
  // detach we did not command. Mark that tab, and only that tab, stale until
  // its next snapshot: another agent's tab navigating says nothing about this
  // one.
  const auto it = tabs_.find(tab);
  if (it != tabs_.end() && it->have_dom_epoch && epoch != it->dom_epoch) {
    it->stale = true;
    it->last_shown_refs.clear();
  }
}

void BrowserBridgeSession::dropGoneTabs(const QJsonObject &frame) {
  if (!frame.contains(QStringLiteral("goneTabIds"))) {
    return;
  }
  const QJsonValue gone = frame.value(QStringLiteral("goneTabIds"));
  if (!gone.isArray()) {
    // The reply says some tabs are gone but not in a shape we can read; which
    // ones is unknown, so every tab is suspect.
    markAllStale();
    return;
  }
  bool unreadable = false;
  const QJsonArray ids = gone.toArray();
  for (const auto &entry : ids) {
    qint64 tab = 0;
    if (tabIdFromJson(entry, &tab)) {
      dropTab(tab);
    } else {
      unreadable = true;
    }
  }
  // One entry we cannot read still names SOME tab this session lost.
  if (unreadable) {
    markAllStale();
  }
}

void BrowserBridgeSession::fillScreenshotResult(const QJsonObject &payload,
                                                const QJsonObject &sent_args,
                                                qint64 tab_id,
                                                Incoming &incoming) {
  const QString data = payload.value(QStringLiteral("data")).toString();
  if (data.isEmpty()) {
    incoming.is_error = true;
    incoming.error =
        QStringLiteral("The browser returned an empty screenshot.");
    return;
  }
  if (data.size() > kMaxScreenshotBase64) {
    incoming.is_error = true;
    incoming.error = QStringLiteral("The screenshot is too large to return; "
                                    "capture the viewport instead of the "
                                    "full page.");
    return;
  }
  // Strictly validate base64 in place with zero heap allocations before
  // handing the payload to the client or decoding it to disk.
  if (!isValidBase64(data)) {
    incoming.is_error = true;
    incoming.error =
        QStringLiteral("The browser returned a malformed screenshot payload.");
    return;
  }
  // Decided by what this server asked for, not by what came back. Full base64
  // decoding is needed only when saving a presentation PNG to disk.
  if (sent_args.value(QStringLiteral("purpose")).toString() ==
      QLatin1String("presentation")) {
    const auto decoded = QByteArray::fromBase64Encoding(
        data.toLatin1(),
        QByteArray::Base64Encoding | QByteArray::AbortOnBase64DecodingErrors);
    if (!decoded) {
      incoming.is_error = true;
      incoming.error = QStringLiteral(
          "The browser returned a malformed screenshot payload.");
      return;
    }
    saveScreenshot(*decoded, payload,
                   sent_args.value(QStringLiteral("filename")).toString(),
                   incoming);
    return;
  }
  incoming.image_base64 = data;
  incoming.image_mime =
      sanitizedImageMime(payload.value(QStringLiteral("mimeType")).toString());
  // For PNG views/zooms, decode only the 32-char (24-byte) IHDR prefix instead
  // of allocating and decoding a multi-megabyte full-frame PNG buffer.
  QByteArray header_bytes;
  if (incoming.image_mime == QLatin1String("image/png") &&
      data.size() >= kPngHeaderBase64Chars) {
    header_bytes =
        QByteArray::fromBase64(data.first(kPngHeaderBase64Chars).toLatin1());
  }
  incoming.text = screenshotSummary(header_bytes, incoming.image_mime, tab_id);
  // A zoom is a different image from the view whose pixels browser_click_at
  // reads: say which part of that view it shows, and at what magnification.
  const QJsonObject zoom = payload.value(QStringLiteral("zoom")).toObject();
  if (!zoom.isEmpty()) {
    incoming.text +=
        QStringLiteral(" It zooms into %1,%2 %3x%4 of the viewport screenshot "
                       "at %5 image pixels per screenshot pixel; "
                       "browser_click_at still takes that screenshot's "
                       "coordinates.")
            .arg(zoom.value(QStringLiteral("x")).toInt())
            .arg(zoom.value(QStringLiteral("y")).toInt())
            .arg(zoom.value(QStringLiteral("width")).toInt())
            .arg(zoom.value(QStringLiteral("height")).toInt())
            .arg(zoom.value(QStringLiteral("pixels_per_screenshot_pixel"))
                     .toDouble());
    if (zoom.value(QStringLiteral("clipped")).toBool()) {
      QStringList edges;
      const QJsonArray clipped_edges =
          zoom.value(QStringLiteral("clipped_edges")).toArray();
      for (const QJsonValue edge : clipped_edges) {
        const QString e = edge.toString();
        if (e == QLatin1String("top") || e == QLatin1String("bottom") ||
            e == QLatin1String("left") || e == QLatin1String("right")) {
          edges.append(e);
        }
      }
      incoming.text +=
          edges.isEmpty()
              ? QStringLiteral(
                    " Note: the element was clipped by the viewport; call "
                    "browser_reveal or browser_scroll first for the full "
                    "element.")
              : QStringLiteral(
                    " Note: the element extends past the viewport (%1); call "
                    "browser_reveal or browser_scroll first for the full "
                    "element.")
                    .arg(edges.join(QLatin1Char('/')));
    }
  }
  incoming.text += clippedNote(payload);
}

// Write a presentation screenshot beside the PDFs browser_print saves, under a
// name of our choosing: the extension returns bytes, and only this side writes
// them, so a page steers neither the path nor the name. Only a real PNG is
// written, and the reply is its path and size -- the image never enters the
// model's context.
void BrowserBridgeSession::saveScreenshot(const QByteArray &png,
                                          const QJsonObject &payload,
                                          const QString &requested_filename,
                                          Incoming &incoming) {
  int width = 0;
  int height = 0;
  if (!pngDimensions(png, width, height)) {
    incoming.is_error = true;
    incoming.error =
        QStringLiteral("The browser returned a screenshot that is not a PNG.");
    return;
  }
  QString path;
  QString write_error;
  if (!writeUniqueOutputFile(QStringLiteral("screenshot-"),
                             QStringLiteral(".png"), png,
                             QStringLiteral("screenshot"), &path, &write_error,
                             requested_filename)) {
    incoming.is_error = true;
    incoming.error = std::move(write_error);
    return;
  }
  QJsonObject reply{{QStringLiteral("ok"), true},
                    {QStringLiteral("saved"), QDir::toNativeSeparators(path)},
                    {QStringLiteral("bytes"), static_cast<int>(png.size())},
                    {QStringLiteral("width"), width},
                    {QStringLiteral("height"), height}};
  const QString clipped = clippedNote(payload);
  if (!clipped.isEmpty()) {
    reply.insert(QStringLiteral("clipped"), clipped.trimmed());
  }
  incoming.text = compactJson(reply);
}

// Decode the printed PDF, verify it is a real PDF, and write it to the output
// folder. The extension never touches the filesystem: it returns base64, and
// the bytes land on disk only here, at a path WE choose. A payload that is
// empty, oversized, or not a "%PDF-" document is refused with an honest error
// rather than written out.
void BrowserBridgeSession::fillPrintResult(const QJsonObject &payload,
                                           const QJsonObject &sent_args,
                                           Incoming &incoming) {
  const QString data = payload.value(QStringLiteral("data")).toString();
  if (data.isEmpty()) {
    incoming.is_error = true;
    incoming.error = QStringLiteral("The browser returned an empty PDF.");
    return;
  }
  if (data.size() > kMaxPdfBase64) {
    incoming.is_error = true;
    incoming.error = QStringLiteral(
        "The PDF is too large to save; narrow it with page_ranges.");
    return;
  }
  const auto decoded = QByteArray::fromBase64Encoding(
      data.toLatin1(),
      QByteArray::Base64Encoding | QByteArray::AbortOnBase64DecodingErrors);
  if (!decoded || !decoded.decoded.startsWith("%PDF-")) {
    incoming.is_error = true;
    incoming.error =
        QStringLiteral("The browser returned data that is not a valid PDF.");
    return;
  }
  QString path;
  QString write_error;
  if (!writeUniqueOutputFile(
          QStringLiteral("page-"), QStringLiteral(".pdf"), decoded.decoded,
          QStringLiteral("PDF"), &path, &write_error,
          sent_args.value(QStringLiteral("filename")).toString())) {
    incoming.is_error = true;
    incoming.error = std::move(write_error);
    return;
  }
  incoming.text = compactJson(QJsonObject{
      {QStringLiteral("ok"), true},
      {QStringLiteral("saved"), QDir::toNativeSeparators(path)},
      {QStringLiteral("bytes"), static_cast<int>(decoded.decoded.size())}});
}

// Return an MCP image content block alongside clipboard metadata when
// browser_clipboard(action:"read", include_image:true) finds a staged image.
void BrowserBridgeSession::fillClipboardResult(const QJsonObject &frame,
                                               Incoming &incoming) {
  QJsonObject payload = frame.value(QStringLiteral("payload")).toObject();
  const QString data = payload.take(QStringLiteral("image_data")).toString();
  const QString mime = payload.take(QStringLiteral("image_mime")).toString();
  if (!data.isEmpty()) {
    if (data.size() > kMaxScreenshotBase64 || !isValidBase64(data)) {
      incoming.is_error = true;
      incoming.error = QStringLiteral(
          "The clipboard image payload is too large or malformed.");
      return;
    }
    incoming.image_base64 = data;
    incoming.image_mime = sanitizedImageMime(mime);
  }
  QJsonObject stripped = frame;
  stripped.insert(QStringLiteral("payload"), payload);
  fillGenericResult(stripped, incoming);
}

// Write the trace a report was made from, if it has one, to the output folder,
// at a path WE choose, and name that in its place. The report stands without
// it: a trace that cannot be saved is said to be so, beside the numbers.
void BrowserBridgeSession::fillPerformanceResult(const QJsonObject &frame,
                                                 Incoming &incoming) {
  QJsonObject payload = frame.value(QStringLiteral("payload")).toObject();
  payload.remove(kTargetIdKey); // Chrome's name for the tab, for this server
  const QString data = payload.take(QStringLiteral("trace_data")).toString();
  if (!data.isEmpty()) {
    QString problem;
    const auto packed =
        data.size() > kMaxTraceBase64
            ? QByteArray::FromBase64Result{}
            : QByteArray::fromBase64Encoding(
                  data.toLatin1(), QByteArray::Base64Encoding |
                                       QByteArray::AbortOnBase64DecodingErrors);
    // The first bytes of whatever gzip packed.
    if (!packed || !packed.decoded.startsWith("\x1f\x8b\x08")) {
      problem = QStringLiteral("The browser returned a malformed trace.");
    } else if (QString path; writeUniqueOutputFile(
                   QStringLiteral("trace-"), QStringLiteral(".json.gz"),
                   packed.decoded, QStringLiteral("trace"), &path, &problem,
                   QString())) {
      payload.insert(QStringLiteral("trace"), QDir::toNativeSeparators(path));
    }
    if (!problem.isEmpty()) {
      payload.insert(QStringLiteral("trace_not_saved"), problem);
    }
  }
  QJsonObject shown = frame;
  shown.insert(QStringLiteral("payload"), payload);
  fillGenericResult(shown, incoming);
}

BrowserBridgeSession::Incoming
BrowserBridgeSession::onReply(const QJsonObject &frame) {
  Incoming incoming;
  const QString id = frame.value(QStringLiteral("id")).toString();
  // A frame that does not carry the outstanding id is a late reply from a
  // retired op, an unsolicited event, or a stray -- drop it, never mis-pair it.
  if (outstanding_id_.isEmpty() || id != outstanding_id_) {
    return incoming; // matched == false
  }
  const QString sent_cmd = outstanding_cmd_;
  const quint64 sent_epoch = outstanding_epoch_;
  const qint64 sent_tab = outstanding_tab_id_;
  const QString sent_tool = outstanding_tool_;
  const QJsonObject sent_args = outstanding_args_;
  clearOutstanding(); // single-winner retire
  incoming.matched = true;

  const QString type = frame.value(QStringLiteral("type")).toString();
  if (type == QLatin1String("result")) {
    const qint64 installed_tab = fillResult(
        sent_cmd, sent_epoch, sent_tab, sent_tool, sent_args, frame, incoming);
    // Only re-baseline on an accepted snapshot; still check for DOM drift when
    // a failed reply explicitly reports a domEpoch.
    if (!incoming.is_error || installed_tab != 0) {
      reconcileDomEpoch(sent_cmd, installed_tab, frame);
    } else if (frame.contains(QStringLiteral("domEpoch"))) {
      reconcileDomEpoch(sent_cmd, 0, frame);
    }
  } else {
    incoming.is_error = true;
    if (type == QLatin1String("error")) {
      QString message = frame.value(QStringLiteral("message")).toString();
      if (message.isEmpty()) {
        message = frame.value(QStringLiteral("error")).toString();
      }
      incoming.error = message.isEmpty()
                           ? QStringLiteral("Browser command failed.")
                           : message;
    } else {
      incoming.error = QStringLiteral("Unexpected reply type '%1'.").arg(type);
    }
    if (frame.contains(QStringLiteral("domEpoch"))) {
      reconcileDomEpoch(sent_cmd, 0, frame);
    }
  }
  // Tabs the session lost are reported on whatever reply happens to follow
  // the loss, success or failure -- a command can fail precisely because its
  // tab was closed -- so the list is honoured on every matched reply, and
  // last, so a snapshot just installed for a tab reported gone is dropped too.
  dropGoneTabs(frame);
  return incoming;
}

} // namespace chrome_control_mcp::browser
