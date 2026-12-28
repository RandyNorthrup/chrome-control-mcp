// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/browser_contract.h"

#include <QHash>
#include <QMap>
#include <QRegularExpression>
#include <QSet>
#include <QStringList>
#include <QStringView>
#include <QUrl>
#include <QVector>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>
#include <numeric>
#include <optional>
#include <utility>

namespace chrome_control_mcp::browser {

namespace {

// -- Snapshot rendering ------------------------------------------------------

// Cap element names so one absurdly long label cannot blow up the outline the
// model has to read; keep it ASCII (no ellipsis glyph) per the repo text rule.
constexpr int kMaxNameChars = 120;
// Guard against a hostile/broken capture reporting a huge depth and producing a
// megabyte of leading spaces.
constexpr int kMaxIndentDepth = 20;
// Cap how many nodes we render. The whole capture is an untrusted,
// web-page-derived payload; without this a hostile page reporting millions of
// nodes would blow up the outline string + ref_index held in the long-lived
// process and overflow next_ref.
constexpr int kMaxNodes = 4000;
// Bound the total nodes SCANNED, not just emitted: a hostile capture can pad
// the array with millions of invisible/zero-area nodes that never emit (so the
// emitted cap never trips) yet still force O(N) work. Stop scanning past this
// and mark the outline truncated. Comfortably larger than any real DOM (a huge
// page is tens of thousands of nodes).
constexpr int kMaxScanNodes = 100'000;
// Cap the page-controlled url/title that head the snapshot text.
constexpr int kMaxUrlChars = 2048;
constexpr int kMaxTitleChars = 300;
constexpr int kMaxFrameIdChars = 256;
// Largest backendNodeId still exactly representable as a double; a larger value
// cannot be an exact integer id and is rejected.
constexpr double kMaxExactIntegerDouble = 9.0e15;
// Cap the page-derived input/slider value string rendered into the outline.
constexpr int kMaxValueChars = 60;
// Spaces of indentation rendered per outline depth level.
constexpr int kSpacesPerIndentLevel = 2;
// The most lines a find returns, the most batched queries, and the longest
// text, pattern or role it takes.
constexpr int kMaxFindResults = 20;
constexpr qsizetype kMaxFindQueries = 10;
constexpr int kMaxFindTextChars = 200;
constexpr int kMaxFindRoleChars = 40;
// Bounds for Batch 4 automation parameters.
constexpr qsizetype kMaxWaitAnyConditions = 6;
constexpr qsizetype kMaxComputedStyles = 16;
constexpr qsizetype kMaxGroupTabIds = 50;
constexpr int kMaxTypeDelayMs = 200;
constexpr qsizetype kMaxKeystrokeChars = 2000;
constexpr qint64 kMaxKeystrokeTotalDelayMs = 25'000;
constexpr qsizetype kMaxPrintTemplateChars = 4096;
constexpr qsizetype kMaxOutputFilenameChars = 120;
constexpr double kMaxPrintMarginInches = 20.0;
constexpr double kMinCpuThrottle = 1.0;
constexpr double kMaxCpuThrottle = 20.0;
constexpr int kMinWindowDim = 100;
constexpr int kMaxWindowCoord = 32768;
// How many containers a find result names as its context, and how many near
// names a find with no match suggests.
constexpr int kFindContextAncestors = 3;
constexpr qsizetype kClosestNames = 3;
// Find scores, by what kind of match a name made; higher ranks first.
constexpr int kScoreExact = 100;
constexpr int kScorePrefix = 80;
constexpr int kScoreWord = 60;
constexpr int kScoreRegex = 50;
constexpr int kScoreSubstring = 40;
constexpr int kScoreOverlapBase = 20;
constexpr int kScoreOverlapSpan = 20;
// The most that some of the words are worth, however many: below all of them,
// also where all are found only in a placeholder or the visible text.
constexpr int kScoreSomeWords = kScoreSubstring - 3;
constexpr int kScoreValue = 15;
constexpr int kScoreRoleOnly = 10;
// The distance between those grades, for comparing two matches by grade alone.
constexpr int kScoreStep = 20;
constexpr int kBoostActionable = 5;
// How many of the elements an ambiguous target could mean are listed.
constexpr qsizetype kMaxCandidates = 8;
constexpr int kBoostOnScreen = 3;
// The shortest word a phrase compares on its own.
constexpr qsizetype kMinOverlapWordChars = 2;
// browser_snapshot's option bounds.
constexpr int kMaxOutlineDepth = 50;
constexpr int kMinOutlineChars = 1000;
constexpr int kMaxOutlineChars = 2'000'000;
// browser_read's page: the most one page holds, and the longest selector.
constexpr qint64 kMaxReadChars = 200'000;
constexpr qsizetype kMaxSelectorChars = 1000;

// Truncate @p value to at most @p cap UTF-16 code units without splitting a
// UTF-16 surrogate pair, then append ASCII "...".
QString truncateWithEllipsis(QString value, int cap) {
  if (value.size() <= cap) {
    return value;
  }
  qsizetype cut = cap;
  if (cut > 0 && value.at(cut - 1).isHighSurrogate()) {
    --cut;
  }
  return value.left(cut) + QLatin1String("...");
}

// Collapse to a single line and length-cap an untrusted string. simplified()
// strips newlines/tabs, which is what stops a hostile role/title/url from
// forging extra outline lines or fake [ref=...] entries in the model-facing
// text.
// Page text without the characters that carry words no person can see: the
// Unicode tag block, which spells ASCII invisibly, and the bidirectional
// controls, which show text in another order than it is read in. An emoji flag
// (a black flag followed by its region in tags) is the one honest use of tags,
// and is kept.
QString visibleCharacters(const QString &raw) {
  static const QRegularExpression kHidden(
      QStringLiteral("(\\x{1F3F4}[\\x{E0020}-\\x{E007E}]{1,6}\\x{E007F})|"
                     "[\\x{E0000}-\\x{E007F}\\x{202A}-\\x{202E}"
                     "\\x{2066}-\\x{2069}]"),
      QRegularExpression::UseUnicodePropertiesOption);
  const bool suspect = std::any_of(raw.cbegin(), raw.cend(), [](QChar ch) {
    const char16_t unit = ch.unicode();
    return unit == 0xDB40 || (unit >= 0x202A && unit <= 0x202E) ||
           (unit >= 0x2066 && unit <= 0x2069);
  });
  if (!suspect) {
    return raw;
  }
  QString clean = raw;
  return clean.replace(kHidden, QStringLiteral("\\1"));
}

QString oneLine(const QString &raw, int cap) {
  return truncateWithEllipsis(visibleCharacters(raw).simplified(), cap);
}

// Page text between double quotes, so that it can neither close them nor pass
// for anything printed outside them.
QString quoted(QString text) {
  text.replace(QLatin1Char('\\'), QLatin1String("\\\\"));
  text.replace(QLatin1Char('"'), QLatin1String("\\\""));
  return QLatin1Char('"') + text + QLatin1Char('"');
}

QString escapeName(const QString &raw) {
  // Collapse internal whitespace + trim.
  QString name = visibleCharacters(raw).simplified();
  name.replace(QLatin1Char('\\'), QLatin1String("\\\\"));
  name.replace(QLatin1Char('"'), QLatin1String("\\\""));
  return truncateWithEllipsis(std::move(name), kMaxNameChars);
}

// Sanitize a page-derived ARIA role before storing it in ref_index or rendering
// it into the outline: strips brackets so a hostile role can never forge
// "[ref=eN]" markers.
QString sanitizeRole(const QString &raw) {
  QString role = escapeName(raw);
  role.remove(QLatin1Char('[')).remove(QLatin1Char(']'));
  return role.isEmpty() ? QStringLiteral("generic") : role;
}

// A backendNodeId is only usable if it is a positive JSON integer. A hostile
// capture could report it as a string/object/array/float to smuggle a
// non-integer into the CDP command envelope; such a node gets no ref (it cannot
// be acted on).
bool asBackendId(const QJsonValue &value, qint64 *out) {
  if (!value.isDouble()) {
    return false;
  }
  const double raw = value.toDouble();
  if (!std::isfinite(raw) || raw < 1.0 || raw > kMaxExactIntegerDouble ||
      std::abs(raw - std::trunc(raw)) > 0.0) {
    return false;
  }
  *out = static_cast<qint64>(raw);
  return true;
}

// The number in a ref name ("e29" -> 29), or 0 for anything not shaped
// e<digits>. Only ever applied to names this module issued, but parsed rather
// than assumed so a malformed carried index lowers nothing.
qint64 refNumber(const QString &ref) {
  if (!ref.startsWith(QLatin1Char('e'))) {
    return 0;
  }
  bool ok = false;
  const qint64 number = ref.mid(1).toLongLong(&ok);
  return ok && number > 0 ? number : 0;
}

// An interactable role we still show even with no accessible name, because the
// model may need to act on it (e.g. an icon-only button).
bool roleIsStructuralNoise(const QString &role) {
  return role.isEmpty() || role == QLatin1String("generic") ||
         role == QLatin1String("none") ||
         role == QLatin1String("presentation") ||
         role == QLatin1String("inlinetextbox");
}

// The landmark roles: the regions a page declares for its parts. They head a
// find result's context, survive every snapshot filter and elision, and carry
// refs so one region can be snapshotted on its own.
bool roleIsLandmark(const QString &role) {
  static const QSet<QString> kLandmarks{
      QStringLiteral("banner"),      QStringLiteral("complementary"),
      QStringLiteral("contentinfo"), QStringLiteral("form"),
      QStringLiteral("main"),        QStringLiteral("navigation"),
      QStringLiteral("region"),      QStringLiteral("search")};
  return kLandmarks.contains(role);
}

// A container worth naming: a landmark, or a dialog, table, list, feed or
// article -- something an agent may read on its own with browser_snapshot's
// ref, or want to know a match sits inside. These carry refs.
bool roleIsContainer(const QString &role) {
  static const QSet<QString> kContainers{
      QStringLiteral("alertdialog"), QStringLiteral("article"),
      QStringLiteral("dialog"),      QStringLiteral("feed"),
      QStringLiteral("grid"),        QStringLiteral("iframe"),
      QStringLiteral("list"),        QStringLiteral("table"),
      QStringLiteral("tree"),        QStringLiteral("treegrid")};
  return roleIsLandmark(role) || kContainers.contains(role);
}

// The containers a find result names as where a match sits: lists are left
// out, being too common to say anything.
bool roleIsContext(const QString &role) {
  return roleIsContainer(role) && role != QLatin1String("list") &&
         role != QLatin1String("tree");
}

bool roleIsHeading(const QString &role) {
  return role == QLatin1String("heading");
}

// A file input the page hides on purpose. The extension collects these straight
// from the DOM and marks them, because the pattern is universal -- the real
// `<input type="file">` is set to display:none and a styled button is put in
// front of it -- and an element with no box would otherwise be dropped here,
// leaving browser_upload nothing to name on any ordinary page. Kept for NAMING
// only: it carries no bounds, and every coordinate path needs bounds, so
// nothing can compute a click point from one.
bool nodeIsHiddenFileInput(const QJsonObject &node) {
  return node.value(QStringLiteral("hidden_input")).toBool(false) &&
         node.value(QStringLiteral("role")).toString() ==
             QLatin1String("filechooser");
}

// Drop invisible nodes, zero-area nodes, and unnamed structural filler. A node
// with no bounds object is kept (the extension may omit bounds for virtualized
// content); only an explicit zero/negative size is treated as not rendered.
bool nodeIsRenderable(const QJsonObject &node, bool interactable,
                      const QString &name) {
  if (nodeIsHiddenFileInput(node)) {
    return true;
  }
  if (!node.value(QStringLiteral("visible")).toBool(true)) {
    return false;
  }
  if (node.contains(QStringLiteral("bounds"))) {
    const QJsonObject bounds = node.value(QStringLiteral("bounds")).toObject();
    const double width = bounds.value(QStringLiteral("width")).toDouble();
    const double height = bounds.value(QStringLiteral("height")).toDouble();
    if (!std::isfinite(width) || !std::isfinite(height) || width <= 0.0 ||
        height <= 0.0) {
      return false;
    }
  }
  if (!interactable && name.isEmpty() &&
      roleIsStructuralNoise(node.value(QStringLiteral("role")).toString())) {
    return false;
  }
  return true;
}

// A node gets an actionable [ref] if it is interactable, if it is a container
// worth reading on its own (roleIsContainer), OR if it exposes an
// inspectable value
// -- a progress bar, meter, output, or any value/range-bearing node. Without
// this, a read-only display (e.g. a <progress> or role=progressbar) has no ref,
// so browser_get_value / get_attribute / box cannot target it even though the
// model may need to read it.
bool nodeIsRefWorthy(const QJsonObject &node, bool interactable) {
  const QString role = node.value(QStringLiteral("role")).toString();
  if (interactable || node.contains(QStringLiteral("value"))) {
    return true;
  }
  if (roleIsContainer(role)) {
    // Unnamed lists and trees are structural noise on almost every page and
    // otherwise flood filter:"interactive" with non-actionable container refs.
    if ((role == QLatin1String("list") || role == QLatin1String("tree")) &&
        node.value(QStringLiteral("name")).toString().trimmed().isEmpty()) {
      return false;
    }
    return true;
  }
  return node.contains(QStringLiteral("valuemin")) &&
         node.contains(QStringLiteral("valuemax"));
}

// Append the current value + placeholder + range for inputs/sliders. Strings
// are collapsed to one line and quoted unless they are a plain word or number:
// text a page puts in a field must not read as a flag, a ref or a new line of
// the outline.
bool isPlainWord(const QString &text) {
  static constexpr QLatin1StringView kPlain{"._-+@:/%$#"};
  return std::all_of(text.cbegin(), text.cend(), [](QChar ch) {
    return ch.isLetterOrNumber() || kPlain.contains(ch);
  });
}

void appendValueFlags(const QJsonObject &node, QStringList &flags) {
  if (node.contains(QStringLiteral("value"))) {
    const QString value =
        oneLine(node.value(QStringLiteral("value")).toString(), kMaxValueChars);
    if (!value.isEmpty()) {
      flags << QStringLiteral("value=") +
                   (isPlainWord(value) ? value : quoted(value));
    }
  }
  if (node.contains(QStringLiteral("placeholder"))) {
    const QString placeholder = oneLine(
        node.value(QStringLiteral("placeholder")).toString(), kMaxValueChars);
    const QString name =
        oneLine(node.value(QStringLiteral("name")).toString(), kMaxNameChars);
    if (!placeholder.isEmpty() &&
        placeholder.compare(name, Qt::CaseInsensitive) != 0) {
      flags << QStringLiteral("placeholder=") + (isPlainWord(placeholder)
                                                     ? placeholder
                                                     : quoted(placeholder));
    }
  }
  if (node.contains(QStringLiteral("valuemin")) &&
      node.contains(QStringLiteral("valuemax"))) {
    flags << QStringLiteral("range %1..%2")
                 .arg(node.value(QStringLiteral("valuemin")).toDouble())
                 .arg(node.value(QStringLiteral("valuemax")).toDouble());
  }
}

QString stateSuffix(const QJsonObject &node) {
  QStringList flags;
  // Tri-state flags rendered as one of two labels when present.
  struct TriFlag {
    const char *m_key;
    const char *m_on;
    const char *m_off;
  };
  static const TriFlag kTri[] = {{"checked", "checked", "unchecked"},
                                 {"expanded", "expanded", "collapsed"}};
  for (const auto &t : kTri) {
    if (node.contains(QLatin1String(t.m_key))) {
      flags << QLatin1String(
          node.value(QLatin1String(t.m_key)).toBool() ? t.m_on : t.m_off);
    }
  }
  // Simple boolean flags whose label is the key.
  static const char *const kBools[] = {"editable", "disabled", "selected",
                                       "pressed",  "readonly", "required",
                                       "invalid",  "busy"};
  for (const char *key : kBools) {
    if (node.value(QLatin1String(key)).toBool()) {
      flags << QLatin1String(key);
    }
  }
  // Say when a control is on the page but not shown, so a model reading the
  // outline knows why it never saw this one on a screenshot -- and does not try
  // to click something that has no place on screen. Only file inputs reach the
  // outline this way; see nodeIsHiddenFileInput.
  if (node.value(QStringLiteral("hidden_input")).toBool(false)) {
    flags << QStringLiteral("hidden");
  }
  if (node.value(QStringLiteral("multiple")).toBool(false)) {
    flags << QStringLiteral("multiple");
  }
  // Words on the page that nobody looking at it can see (transparent, of no
  // size, the color of their background, clipped or parked out of reach).
  if (node.value(QStringLiteral("invisible")).toBool(false)) {
    flags << QStringLiteral("invisible");
  }
  // Why a node whose role says "generic" carries a ref at all: the page wired
  // it to the pointer itself. The value is matched against a fixed set rather
  // than rendered -- it reaches here from a page-controlled capture, and
  // everything else in this line is escaped for exactly that reason.
  const QString wired = node.value(QStringLiteral("wired")).toString();
  if (wired == QLatin1String("click")) {
    flags << QStringLiteral("clickable");
  } else if (wired == QLatin1String("hover")) {
    flags << QStringLiteral("hoverable");
  } else if (wired == QLatin1String("pointer")) {
    flags << QStringLiteral("pointer");
  }
  appendValueFlags(node, flags);
  return flags.isEmpty() ? QString()
                         : QStringLiteral("(") + flags.join(QLatin1Char(',')) +
                               QStringLiteral(")");
}

// -- Command translation -----------------------------------------------------

struct ArgSpec {
  QString m_key;
  QString m_type; // "string" | "int" | "number" | "bool"
  bool m_required{false};
};

struct CmdSpec {
  QString m_cmd;
  QString m_ref_mode; // "none" | "optional" | "required"
  QVector<ArgSpec> m_args;
};

// Navigation, read, and element-interaction command specs.
QHash<QString, CmdSpec> interactionCommandSpecs() {
  return {
      {QStringLiteral("browser_navigate"),
       {QStringLiteral("navigate"),
        QStringLiteral("none"),
        {{QStringLiteral("url"), QStringLiteral("string"), true},
         {QStringLiteral("wait_until"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_snapshot"),
       {QStringLiteral("snapshot"),
        QStringLiteral("optional"),
        {{QStringLiteral("depth"), QStringLiteral("int"), false},
         {QStringLiteral("filter"), QStringLiteral("string"), false},
         {QStringLiteral("max_chars"), QStringLiteral("int"), false},
         {QStringLiteral("if_changed"), QStringLiteral("bool"), false}}}},
      // A find takes the same capture as a snapshot; its arguments travel
      // with the command and are read back here when the reply arrives.
      {QStringLiteral("browser_find"),
       {QStringLiteral("snapshot"),
        QStringLiteral("none"),
        {{QStringLiteral("text"), QStringLiteral("string"), false},
         {QStringLiteral("query"), QStringLiteral("string"), false},
         {QStringLiteral("regex"), QStringLiteral("string"), false},
         {QStringLiteral("role"), QStringLiteral("string"), false},
         {QStringLiteral("max_results"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_click"),
       {QStringLiteral("click"),
        QStringLiteral("required"),
        {{QStringLiteral("button"), QStringLiteral("string"), false},
         {QStringLiteral("click_count"), QStringLiteral("int"), false},
         {QStringLiteral("modifiers"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_hover"),
       {QStringLiteral("hover"),
        QStringLiteral("optional"),
        {{QStringLiteral("x"), QStringLiteral("number"), false},
         {QStringLiteral("y"), QStringLiteral("number"), false},
         {QStringLiteral("duration_ms"), QStringLiteral("int"), false},
         {QStringLiteral("modifiers"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_drag"),
       {QStringLiteral("drag"),
        QStringLiteral("optional"),
        {{QStringLiteral("from_x"), QStringLiteral("number"), false},
         {QStringLiteral("from_y"), QStringLiteral("number"), false},
         {QStringLiteral("to_x"), QStringLiteral("number"), false},
         {QStringLiteral("to_y"), QStringLiteral("number"), false},
         {QStringLiteral("steps"), QStringLiteral("int"), false},
         {QStringLiteral("hold_ms"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_type"),
       {QStringLiteral("type"),
        QStringLiteral("required"),
        {{QStringLiteral("text"), QStringLiteral("string"), true},
         {QStringLiteral("clear"), QStringLiteral("bool"), false},
         {QStringLiteral("submit"), QStringLiteral("bool"), false},
         {QStringLiteral("keystroke"), QStringLiteral("bool"), false},
         {QStringLiteral("delay_ms"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_press_key"),
       {QStringLiteral("pressKey"),
        QStringLiteral("none"),
        {{QStringLiteral("keys"), QStringLiteral("string"), true},
         {QStringLiteral("state"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_scroll"),
       {QStringLiteral("scroll"),
        QStringLiteral("optional"),
        {{QStringLiteral("direction"), QStringLiteral("string"), false},
         {QStringLiteral("amount"), QStringLiteral("int"), false},
         {QStringLiteral("to"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_click_at"),
       {QStringLiteral("clickAt"),
        QStringLiteral("none"),
        {{QStringLiteral("x"), QStringLiteral("number"), true},
         {QStringLiteral("y"), QStringLiteral("number"), true},
         {QStringLiteral("button"), QStringLiteral("string"), false},
         {QStringLiteral("click_count"), QStringLiteral("int"), false},
         {QStringLiteral("modifiers"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_dialog"),
       {QStringLiteral("dialog"),
        QStringLiteral("none"),
        {{QStringLiteral("action"), QStringLiteral("string"), false},
         {QStringLiteral("text"), QStringLiteral("string"), false}}}},
  };
}

// Form-control command specs (dropdown, value-set, media).
QHash<QString, CmdSpec> formCommandSpecs() {
  return {
      {QStringLiteral("browser_select"),
       {QStringLiteral("select"),
        QStringLiteral("required"),
        {{QStringLiteral("value"), QStringLiteral("string"), false},
         {QStringLiteral("label"), QStringLiteral("string"), false},
         {QStringLiteral("index"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_set_value"),
       {QStringLiteral("setValue"),
        QStringLiteral("required"),
        {{QStringLiteral("value"), QStringLiteral("string"), false},
         {QStringLiteral("checked"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_media"),
       {QStringLiteral("media"),
        QStringLiteral("required"),
        {{QStringLiteral("action"), QStringLiteral("string"), true},
         {QStringLiteral("value"), QStringLiteral("string"), false}}}},
      // The paths stay on this side: the app reads the files and sends their
      // bytes, so the command that reaches the extension names an element (or
      // none) and the files delivered for it, never a location on the user's
      // disk. The ref is optional because a page that opens its own file
      // chooser -- the usual case, behind a styled button -- has already said
      // which input it wants: the extension intercepts that chooser rather
      // than showing a dialog, and an upload with no ref fills it.
      {QStringLiteral("browser_upload"),
       {QStringLiteral("upload"), QStringLiteral("optional"), {}}},
      // The calling agent's own clipboard. Files, like browser_upload's, are
      // read here and sent as bytes, so `paths` is validated but never copied
      // into the command. The ref is what copy and cut take and what paste
      // pastes into; the other actions refuse one (applyClipboardArgs).
      {QStringLiteral("browser_clipboard"),
       {QStringLiteral("clipboard"),
        QStringLiteral("optional"),
        {{QStringLiteral("action"), QStringLiteral("string"), true},
         {QStringLiteral("text"), QStringLiteral("string"), false},
         {QStringLiteral("html"), QStringLiteral("string"), false},
         {QStringLiteral("plain"), QStringLiteral("bool"), false},
         {QStringLiteral("include_image"), QStringLiteral("bool"), false}}}},
  };
}

// History, read/screenshot, and tab/tab-group command specs.
QHash<QString, CmdSpec> pageAndTabCommandSpecs() {
  return {
      {QStringLiteral("browser_back"),
       {QStringLiteral("back"), QStringLiteral("none"), {}}},
      {QStringLiteral("browser_forward"),
       {QStringLiteral("forward"), QStringLiteral("none"), {}}},
      {QStringLiteral("browser_reload"),
       {QStringLiteral("reload"),
        QStringLiteral("none"),
        {{QStringLiteral("ignore_cache"), QStringLiteral("bool"), false},
         {QStringLiteral("wait_until"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_read"),
       {QStringLiteral("read"),
        QStringLiteral("optional"),
        {{QStringLiteral("format"), QStringLiteral("string"), false},
         {QStringLiteral("offset"), QStringLiteral("int"), false},
         {QStringLiteral("max_chars"), QStringLiteral("int"), false},
         {QStringLiteral("selector"), QStringLiteral("string"), false},
         {QStringLiteral("all"), QStringLiteral("bool"), false},
         {QStringLiteral("mode"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_screenshot"),
       {QStringLiteral("screenshot"),
        QStringLiteral("optional"),
        {{QStringLiteral("full_page"), QStringLiteral("bool"), false},
         {QStringLiteral("include_control_overlay"), QStringLiteral("bool"),
          false},
         {QStringLiteral("purpose"), QStringLiteral("string"), false},
         {QStringLiteral("format"), QStringLiteral("string"), false},
         {QStringLiteral("quality"), QStringLiteral("int"), false},
         {QStringLiteral("filename"), QStringLiteral("string"), false},
         {QStringLiteral("x"), QStringLiteral("int"), false},
         {QStringLiteral("y"), QStringLiteral("int"), false},
         {QStringLiteral("width"), QStringLiteral("int"), false},
         {QStringLiteral("height"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_tabs"),
       {QStringLiteral("listTabs"),
        QStringLiteral("none"),
        {{QStringLiteral("all_windows"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_console"),
       {QStringLiteral("console"),
        QStringLiteral("none"),
        {{QStringLiteral("level"), QStringLiteral("string"), false},
         {QStringLiteral("source"), QStringLiteral("string"), false},
         {QStringLiteral("text"), QStringLiteral("string"), false},
         {QStringLiteral("limit"), QStringLiteral("int"), false},
         {QStringLiteral("all_history"), QStringLiteral("bool"), false},
         {QStringLiteral("clear"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_network"),
       {QStringLiteral("network"),
        QStringLiteral("none"),
        {{QStringLiteral("failed_only"), QStringLiteral("bool"), false},
         {QStringLiteral("url_contains"), QStringLiteral("string"), false},
         {QStringLiteral("resource_type"), QStringLiteral("string"), false},
         {QStringLiteral("method"), QStringLiteral("string"), false},
         {QStringLiteral("request_id"), QStringLiteral("string"), false},
         {QStringLiteral("limit"), QStringLiteral("int"), false},
         {QStringLiteral("clear"), QStringLiteral("bool"), false}}}},
      // index is optional only because tab_id is the other way to name the
      // tab; exactly one of the two is enforced in applyToolExtras.
      {QStringLiteral("browser_select_tab"),
       {QStringLiteral("selectTab"),
        QStringLiteral("none"),
        {{QStringLiteral("index"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_new_tab"),
       {QStringLiteral("newTab"),
        QStringLiteral("none"),
        {{QStringLiteral("url"), QStringLiteral("string"), false},
         {QStringLiteral("wait_until"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_close_tab"),
       {QStringLiteral("closeTab"),
        QStringLiteral("none"),
        {{QStringLiteral("index"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_group_tabs"),
       {QStringLiteral("groupTabs"),
        QStringLiteral("none"),
        {{QStringLiteral("tab_indices"), QStringLiteral("string"), false},
         {QStringLiteral("title"), QStringLiteral("string"), false},
         {QStringLiteral("color"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_ungroup_tabs"),
       {QStringLiteral("ungroupTabs"),
        QStringLiteral("none"),
        {{QStringLiteral("tab_indices"), QStringLiteral("string"), false}}}},
      // Ending a task. Its tab_id is not in this list: it is added the way
      // every tab-scoped tool's is (acceptsTabId), so it is validated by the
      // same rule, but release is not tab-scoped -- without one it lets go of
      // every tab the session holds.
      {QStringLiteral("browser_release"),
       {QStringLiteral("release"),
        QStringLiteral("none"),
        {{QStringLiteral("keep_open"), QStringLiteral("bool"), false},
         {QStringLiteral("delete_saved"), QStringLiteral("string"), false}}}},
  };
}

// Read-only inspection + robustness command specs (no page mutation).
QHash<QString, CmdSpec> inspectionCommandSpecs() {
  return {
      {QStringLiteral("browser_wait_for"),
       {QStringLiteral("waitFor"),
        QStringLiteral("none"),
        {{QStringLiteral("text"), QStringLiteral("string"), false},
         {QStringLiteral("case_sensitive"), QStringLiteral("bool"), false},
         {QStringLiteral("exclude_editable"), QStringLiteral("bool"), false},
         {QStringLiteral("url_contains"), QStringLiteral("string"), false},
         {QStringLiteral("url_regex"), QStringLiteral("string"), false},
         {QStringLiteral("selector"), QStringLiteral("string"), false},
         {QStringLiteral("visible"), QStringLiteral("bool"), false},
         {QStringLiteral("response_url"), QStringLiteral("string"), false},
         {QStringLiteral("response_status"), QStringLiteral("int"), false},
         {QStringLiteral("network_idle"), QStringLiteral("bool"), false},
         {QStringLiteral("idle_ms"), QStringLiteral("int"), false},
         {QStringLiteral("absent"), QStringLiteral("bool"), false},
         {QStringLiteral("timeout_ms"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_frames"),
       {QStringLiteral("listFrames"),
        QStringLiteral("none"),
        {{QStringLiteral("full_urls"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_get_value"),
       {QStringLiteral("getValue"), QStringLiteral("required"), {}}},
      {QStringLiteral("browser_get_attribute"),
       {QStringLiteral("getAttribute"),
        QStringLiteral("required"),
        {{QStringLiteral("name"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_box"),
       {QStringLiteral("box"), QStringLiteral("required"), {}}},
      {QStringLiteral("browser_focus"),
       {QStringLiteral("focus"), QStringLiteral("required"), {}}},
      {QStringLiteral("browser_reveal"),
       {QStringLiteral("reveal"), QStringLiteral("required"), {}}},
  };
}

// Advanced (gated) input command specs.
QHash<QString, CmdSpec> advancedInputCommandSpecs() {
  return {
      {QStringLiteral("browser_js_click"),
       {QStringLiteral("jsClick"), QStringLiteral("required"), {}}},
  };
}

// Gated infrastructure command specs (Batch 4): the ones that reshape or render
// the PAGE.
QHash<QString, CmdSpec> renderingCommandSpecs() {
  return {
      {QStringLiteral("browser_emulate"),
       {QStringLiteral("emulate"),
        QStringLiteral("none"),
        {{QStringLiteral("width"), QStringLiteral("int"), false},
         {QStringLiteral("height"), QStringLiteral("int"), false},
         {QStringLiteral("device_scale_factor"), QStringLiteral("number"),
          false},
         {QStringLiteral("mobile"), QStringLiteral("bool"), false},
         {QStringLiteral("user_agent"), QStringLiteral("string"), false},
         {QStringLiteral("touch"), QStringLiteral("bool"), false},
         {QStringLiteral("color_scheme"), QStringLiteral("string"), false},
         {QStringLiteral("reduced_motion"), QStringLiteral("string"), false},
         {QStringLiteral("media"), QStringLiteral("string"), false},
         {QStringLiteral("timezone_id"), QStringLiteral("string"), false},
         {QStringLiteral("locale"), QStringLiteral("string"), false},
         {QStringLiteral("offline"), QStringLiteral("bool"), false},
         {QStringLiteral("network_preset"), QStringLiteral("string"), false},
         {QStringLiteral("cpu_throttle"), QStringLiteral("number"), false},
         {QStringLiteral("reset"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_print"),
       {QStringLiteral("print"),
        QStringLiteral("none"),
        {{QStringLiteral("landscape"), QStringLiteral("bool"), false},
         {QStringLiteral("scale"), QStringLiteral("number"), false},
         {QStringLiteral("paper_width"), QStringLiteral("number"), false},
         {QStringLiteral("paper_height"), QStringLiteral("number"), false},
         {QStringLiteral("margin_top"), QStringLiteral("number"), false},
         {QStringLiteral("margin_bottom"), QStringLiteral("number"), false},
         {QStringLiteral("margin_left"), QStringLiteral("number"), false},
         {QStringLiteral("margin_right"), QStringLiteral("number"), false},
         {QStringLiteral("print_background"), QStringLiteral("bool"), false},
         {QStringLiteral("display_header_footer"), QStringLiteral("bool"),
          false},
         {QStringLiteral("header_template"), QStringLiteral("string"), false},
         {QStringLiteral("footer_template"), QStringLiteral("string"), false},
         {QStringLiteral("prefer_css_page_size"), QStringLiteral("bool"),
          false},
         {QStringLiteral("page_ranges"), QStringLiteral("string"), false},
         {QStringLiteral("filename"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_performance"),
       {QStringLiteral("performance"),
        QStringLiteral("none"),
        {{QStringLiteral("action"), QStringLiteral("string"), false},
         {QStringLiteral("keep_cache"), QStringLiteral("bool"), false},
         {QStringLiteral("save"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_audit"),
       {QStringLiteral("audit"),
        QStringLiteral("none"),
        {{QStringLiteral("only"), QStringLiteral("string"), false},
         {QStringLiteral("rule"), QStringLiteral("string"), false},
         {QStringLiteral("level"), QStringLiteral("string"), false}}}},
  };
}

// Gated infrastructure command specs (Batch 4): the ones that touch
// ORIGIN-SCOPED state -- permissions, storage, cookies, downloads and
// credentials. Each of these acts on whatever tab is active when it lands,
// which is why several carry an explicit origin expectation.
QHash<QString, CmdSpec> infraCommandSpecs() {
  return {
      // Its fields, each a ref and a value, are checked and resolved by
      // applyFillFormFields: the spec carries no scalar arguments.
      {QStringLiteral("browser_fill_form"),
       {QStringLiteral("fillForm"),
        QStringLiteral("none"),
        {{QStringLiteral("submit"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_permission"),
       {QStringLiteral("permission"),
        QStringLiteral("none"),
        {{QStringLiteral("name"), QStringLiteral("string"), true},
         {QStringLiteral("setting"), QStringLiteral("string"), true},
         {QStringLiteral("origin"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_storage"),
       {QStringLiteral("storage"),
        QStringLiteral("none"),
        {{QStringLiteral("action"), QStringLiteral("string"), true},
         {QStringLiteral("area"), QStringLiteral("string"), false},
         {QStringLiteral("key"), QStringLiteral("string"), false},
         {QStringLiteral("value"), QStringLiteral("string"), false},
         {QStringLiteral("prefix"), QStringLiteral("string"), false},
         // The origin the caller BELIEVES it is acting on. Storage is
         // per-origin, and the op targets whatever tab is active when it lands
         // -- a focus change between plan and execution silently retargets it
         // at another site. Declaring the expectation lets the extension refuse
         // instead of reading the wrong origin's storage.
         {QStringLiteral("expect_origin"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_cookies"),
       {QStringLiteral("cookies"),
        QStringLiteral("none"),
        {{QStringLiteral("action"), QStringLiteral("string"), true},
         {QStringLiteral("url"), QStringLiteral("string"), false},
         {QStringLiteral("name"), QStringLiteral("string"), false},
         {QStringLiteral("value"), QStringLiteral("string"), false},
         {QStringLiteral("path"), QStringLiteral("string"), false},
         {QStringLiteral("secure"), QStringLiteral("bool"), false},
         {QStringLiteral("http_only"), QStringLiteral("bool"), false},
         {QStringLiteral("same_site"), QStringLiteral("string"), false},
         {QStringLiteral("expires_days"), QStringLiteral("number"), false},
         {QStringLiteral("include_values"), QStringLiteral("bool"), false}}}},
      {QStringLiteral("browser_download"),
       {QStringLiteral("download"),
        QStringLiteral("none"),
        {{QStringLiteral("action"), QStringLiteral("string"), false},
         {QStringLiteral("url"), QStringLiteral("string"), false},
         {QStringLiteral("filename"), QStringLiteral("string"), false},
         {QStringLiteral("download_id"), QStringLiteral("int"), false},
         {QStringLiteral("timeout_ms"), QStringLiteral("int"), false}}}},
      {QStringLiteral("browser_record_start"),
       {QStringLiteral("recordStart"),
        QStringLiteral("none"),
        {{QStringLiteral("filename"), QStringLiteral("string"), false},
         {QStringLiteral("resolution"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_record_stop"),
       {QStringLiteral("recordStop"), QStringLiteral("none"), {}}},
      {QStringLiteral("browser_http_auth"),
       {QStringLiteral("httpAuth"),
        QStringLiteral("none"),
        {{QStringLiteral("username"), QStringLiteral("string"), false},
         {QStringLiteral("password"), QStringLiteral("string"), false},
         {QStringLiteral("clear"), QStringLiteral("bool"), false},
         // Credentials are armed against whichever tab is active at execution
         // time. A popup or focus change between the operator's decision and
         // this call would arm them for an attacker's origin, and the later
         // same-origin check would then validate against that wrong origin.
         // Naming the intended origin is what makes the arming refusable.
         {QStringLiteral("origin"), QStringLiteral("string"), false}}}},
      {QStringLiteral("browser_route"),
       {QStringLiteral("route"),
        QStringLiteral("none"),
        {{QStringLiteral("action"), QStringLiteral("string"), true},
         {QStringLiteral("url"), QStringLiteral("string"), false},
         {QStringLiteral("method"), QStringLiteral("string"), false},
         {QStringLiteral("resource_type"), QStringLiteral("string"), false},
         {QStringLiteral("times"), QStringLiteral("int"), false},
         {QStringLiteral("status"), QStringLiteral("int"), false},
         {QStringLiteral("body"), QStringLiteral("string"), false},
         {QStringLiteral("content_type"), QStringLiteral("string"), false},
         {QStringLiteral("route_id"), QStringLiteral("int"), false}}}},
  };
}

// Browser-window (chrome.windows) command specs.
QHash<QString, CmdSpec> windowCommandSpecs() {
  return {
      {QStringLiteral("browser_windows"),
       {QStringLiteral("listWindows"), QStringLiteral("none"), {}}},
      {QStringLiteral("browser_window"),
       {QStringLiteral("window"),
        QStringLiteral("none"),
        {{QStringLiteral("action"), QStringLiteral("string"), true},
         {QStringLiteral("window_id"), QStringLiteral("int"), false},
         {QStringLiteral("url"), QStringLiteral("string"), false},
         {QStringLiteral("width"), QStringLiteral("int"), false},
         {QStringLiteral("height"), QStringLiteral("int"), false},
         {QStringLiteral("left"), QStringLiteral("int"), false},
         {QStringLiteral("top"), QStringLiteral("int"), false},
         {QStringLiteral("state"), QStringLiteral("string"), false}}}},
  };
}

const QHash<QString, CmdSpec> &commandSpecs() {
  static const QHash<QString, CmdSpec> kSpecs = [] {
    QHash<QString, CmdSpec> merged = interactionCommandSpecs();
    merged.insert(formCommandSpecs());
    merged.insert(pageAndTabCommandSpecs());
    merged.insert(inspectionCommandSpecs());
    merged.insert(advancedInputCommandSpecs());
    merged.insert(windowCommandSpecs());
    merged.insert(renderingCommandSpecs());
    merged.insert(infraCommandSpecs());
    return merged;
  }();
  return kSpecs;
}

// The commands that act on exactly one tab. Each takes an optional tab_id so a
// caller can name its own tab instead of riding the session's current one --
// which is shared by every agent on this server, so without it one agent
// opening a tab silently retargets the next call of every other. Kept as one
// list of extension commands, not of tools, so the schema property, the
// allowed-argument set and the frame field all follow from it together.
const QSet<QString> &tabScopedCommands() {
  static const QSet<QString> kCommands{
      QStringLiteral("snapshot"),    QStringLiteral("read"),
      QStringLiteral("navigate"),    QStringLiteral("back"),
      QStringLiteral("forward"),     QStringLiteral("reload"),
      QStringLiteral("click"),       QStringLiteral("clickAt"),
      QStringLiteral("hover"),       QStringLiteral("drag"),
      QStringLiteral("dialog"),      QStringLiteral("type"),
      QStringLiteral("select"),      QStringLiteral("setValue"),
      QStringLiteral("media"),       QStringLiteral("pressKey"),
      QStringLiteral("scroll"),      QStringLiteral("screenshot"),
      QStringLiteral("waitFor"),     QStringLiteral("console"),
      QStringLiteral("fillForm"),    QStringLiteral("network"),
      QStringLiteral("getValue"),    QStringLiteral("getAttribute"),
      QStringLiteral("box"),         QStringLiteral("focus"),
      QStringLiteral("reveal"),      QStringLiteral("jsClick"),
      QStringLiteral("emulate"),     QStringLiteral("print"),
      QStringLiteral("storage"),     QStringLiteral("download"),
      QStringLiteral("recordStart"), QStringLiteral("httpAuth"),
      QStringLiteral("route"),       QStringLiteral("upload"),
      QStringLiteral("closeTab"),    QStringLiteral("selectTab"),
      QStringLiteral("clipboard"),   QStringLiteral("listFrames"),
      QStringLiteral("performance"), QStringLiteral("audit"),
  };
  return kCommands;
}

// Commands that accept an optional frame_id to inspect or drive a subframe
// (including cross-origin OOPIFs) returned by browser_frames. Element-ref tools
// also inherit frame_id automatically from their bound ref via bindRefTab.
bool acceptsFrameId(const QString &cmd) {
  static const QSet<QString> kCommands{
      QStringLiteral("snapshot"), QStringLiteral("read"),
      QStringLiteral("waitFor"),  QStringLiteral("scroll"),
      QStringLiteral("pressKey"), QStringLiteral("upload")};
  return kCommands.contains(cmd);
}

const ArgSpec &frameIdArgSpec() {
  static const ArgSpec kSpec{QStringLiteral("frame_id"),
                             QStringLiteral("string"), false};
  return kSpec;
}

// Every tab-scoped command takes tab_id, and so does release, which uses it to
// let go of one tab rather than all of them.
bool acceptsTabId(const QString &cmd) {
  return commandIsTabScoped(cmd) || cmd == QLatin1String("release");
}

// The tab_id argument, validated exactly like any other int argument (type,
// int32 range) plus the positive check in argSemanticError.
const ArgSpec &tabIdArgSpec() {
  static const ArgSpec kSpec{QStringLiteral("tab_id"), QStringLiteral("int"),
                             false};
  return kSpec;
}

// The commands whose reply can end with a snapshot of the page once it has
// settled: everything that delivers input or loads a document. One call
// instead of an action and then a look.
bool takesActionSnapshot(const QString &cmd) {
  static const QSet<QString> kCommands{
      QStringLiteral("click"),    QStringLiteral("clickAt"),
      QStringLiteral("jsClick"),  QStringLiteral("type"),
      QStringLiteral("pressKey"), QStringLiteral("select"),
      QStringLiteral("setValue"), QStringLiteral("hover"),
      QStringLiteral("drag"),     QStringLiteral("upload"),
      QStringLiteral("scroll"),   QStringLiteral("navigate"),
      QStringLiteral("newTab"),   QStringLiteral("back"),
      QStringLiteral("forward"),  QStringLiteral("reload"),
      QStringLiteral("fillForm"), QStringLiteral("waitFor"),
      QStringLiteral("selectTab")};
  return kCommands.contains(cmd);
}

const ArgSpec &actionSnapshotArgSpec() {
  static const ArgSpec kSpec{QStringLiteral("snapshot"), QStringLiteral("bool"),
                             false};
  return kSpec;
}

// What browser_snapshot's filter and an action's snapshot_filter take.
const QString kOutlineFilters =
    QStringLiteral("\"all\", \"interactive\", \"viewport\" or \"changes\"");

bool isOutlineFilter(const QString &filter) {
  return filter == QLatin1String("all") ||
         filter == QLatin1String("interactive") ||
         filter == QLatin1String("viewport") ||
         filter == QLatin1String("changes");
}

const ArgSpec &actionSnapshotFilterArgSpec() {
  static const ArgSpec kSpec{QStringLiteral("snapshot_filter"),
                             QStringLiteral("string"), false};
  return kSpec;
}

// A form is filled in one command, so its fields are bounded the way one
// native message is: at most this many, each value at most this long, and all
// of them together at most this much.
constexpr qsizetype kMaxFormFields = 50;
constexpr qsizetype kMaxFormValueChars = qsizetype{32} * 1024;
constexpr qsizetype kMaxFormTotalChars = qsizetype{256} * 1024;

// Convert a legacy QJsonObject ref_index into an O(1) RefIndexMap, preserving
// explicit tabId presence and validity so malformed-tabId unit tests behave
// identically across both overloads.
RefIndexMap refIndexMapFromJson(const QJsonObject &ref_index) {
  RefIndexMap map;
  map.reserve(ref_index.size());
  for (auto it = ref_index.constBegin(); it != ref_index.constEnd(); ++it) {
    const QJsonObject obj = it.value().toObject();
    RefEntry entry;
    entry.backend_node_id =
        obj.value(QStringLiteral("backendNodeId")).toInteger();
    entry.role = obj.value(QStringLiteral("role")).toString();
    entry.name = obj.value(QStringLiteral("name")).toString();
    entry.frame_id = obj.value(QStringLiteral("frameId")).toString();
    if (obj.contains(QStringLiteral("tabId"))) {
      entry.has_tab_id = true;
      qint64 tab = 0;
      entry.tab_id_valid =
          tabIdFromJson(obj.value(QStringLiteral("tabId")), &tab);
      entry.tab_id = tab;
    }
    map[it.key()] = std::move(entry);
  }
  return map;
}

// Send the command to the tab @p ref's snapshot came from. A ref names a node
// in ONE document; the same backendNodeId on another tab is another node, so a
// ref acted on anywhere but its own tab is a silent wrong target. The binding
// therefore decides the tab, and a tab_id the caller also passed must agree:
// when they disagree neither is the safe one to pick, so the call is refused
// naming both. An entry with no tabId at all is unbound (an index built
// without bindings) and adds nothing. Empty on success.
QString bindRefTab(const QString &ref, const RefEntry &entry,
                   QJsonObject &command) {
  if (entry.has_tab_id) {
    if (!entry.tab_id_valid || entry.tab_id <= 0) {
      return QStringLiteral("Element ref '%1' is not bound to a valid tab; "
                            "call browser_snapshot to refresh")
          .arg(ref);
    }
    const QJsonValue asked = command.value(QStringLiteral("tab_id"));
    if (asked.isUndefined()) {
      command.insert(QStringLiteral("tab_id"), entry.tab_id);
    } else if (asked.toInteger() != entry.tab_id) {
      return QStringLiteral(
                 "Element ref '%1' belongs to tab %2, but tab_id %3 was "
                 "passed. A ref acts only on the tab its snapshot came from: "
                 "drop tab_id, or call browser_snapshot with tab_id %3 for "
                 "that tab's refs.")
          .arg(ref)
          .arg(entry.tab_id)
          .arg(asked.toInteger());
    }
  }
  const QJsonValue asked_frame = command.value(QStringLiteral("frame_id"));
  if (!entry.frame_id.isEmpty()) {
    if (asked_frame.isUndefined()) {
      command.insert(QStringLiteral("frame_id"), entry.frame_id);
    } else if (asked_frame.toString() != entry.frame_id) {
      return QStringLiteral(
                 "Element ref '%1' belongs to frame '%2', but frame_id '%3' "
                 "was passed. Drop frame_id or call browser_snapshot with "
                 "frame_id '%3' for that frame's refs.")
          .arg(ref, entry.frame_id, asked_frame.toString());
    }
  } else if (!asked_frame.isUndefined() && !asked_frame.toString().isEmpty()) {
    return QStringLiteral(
               "Element ref '%1' belongs to the main frame, but frame_id '%2' "
               "was passed.")
        .arg(ref, asked_frame.toString());
  }
  return QString();
}

// Resolve an optional/required `ref` argument to a backendNodeId via the
// current snapshot index. Returns an error string (empty on success) and, on
// success with a present ref, writes backendNodeId -- and the tab_id the ref
// is bound to -- into `command`.
QString resolveRef(const QJsonObject &args, const RefIndexMap &ref_index,
                   bool required, QJsonObject &command) {
  const QJsonValue ref_value = args.value(QStringLiteral("ref"));
  // A wrong-typed ref (e.g. a JSON number) must be REJECTED, not silently
  // coerced: toString() on a non-string yields "" which would otherwise look
  // like an absent ref and slip past a required check, or drop an optional ref
  // the caller actually supplied.
  if (args.contains(QStringLiteral("ref")) && !ref_value.isString()) {
    return QStringLiteral("ref must be a string");
  }
  const QString ref = ref_value.toString();
  if (ref.isEmpty()) {
    if (required) {
      return QStringLiteral("ref is required, or target: the element in words "
                            "(\"Save button\")");
    }
    return args.contains(QStringLiteral("ref"))
               ? QStringLiteral("ref must be a non-empty element ref")
               : QString();
  }
  const auto found = ref_index.constFind(ref);
  if (found == ref_index.constEnd()) {
    return QStringLiteral(
               "Unknown element ref '%1'; call browser_snapshot to refresh")
        .arg(ref);
  }
  const RefEntry &entry = found.value();
  QString unbound = bindRefTab(ref, entry, command);
  if (!unbound.isEmpty()) {
    return unbound;
  }
  command.insert(QStringLiteral("backendNodeId"), entry.backend_node_id);
  return QString();
}

// A JSON number is a valid "int" argument only if it is integral and within
// int32 range. A fractional (12.5) or out-of-range (1e18) value is rejected
// rather than passed to toInt(), which truncates the fraction and collapses an
// out-of-range magnitude to a real coordinate (often 0) -- exactly the
// (0,0)-click hazard the win32 side already guards against.
bool isRepresentableInt(double raw) {
  return std::isfinite(raw) &&
         raw >= static_cast<double>(std::numeric_limits<int>::min()) &&
         raw <= static_cast<double>(std::numeric_limits<int>::max()) &&
         static_cast<double>(static_cast<int>(raw)) == raw;
}

// Empty on a type match, else an error naming the expected JSON type. A
// wrong-typed value (e.g. a string where an int is required) is rejected rather
// than coerced: silent coercion would turn a malformed "x":"abc" into a real
// (0,0) command instead of surfacing the error.
QString argTypeMismatch(const QString &key, const QString &type,
                        const QJsonValue &value) {
  if (type == QLatin1String("int")) {
    if (!value.isDouble()) {
      return QStringLiteral("%1 must be a number").arg(key);
    }
    return isRepresentableInt(value.toDouble())
               ? QString()
               : QStringLiteral("%1 must be an integer within range").arg(key);
  }
  if (type == QLatin1String("number")) {
    return (value.isDouble() && std::isfinite(value.toDouble()))
               ? QString()
               : QStringLiteral("%1 must be a number").arg(key);
  }
  if (type == QLatin1String("bool")) {
    return value.isBool() ? QString()
                          : QStringLiteral("%1 must be a boolean").arg(key);
  }
  return value.isString() ? QString()
                          : QStringLiteral("%1 must be a string").arg(key);
}

// button: matched case-insensitively against the extension's mouseButton set;
// an empty button defers to the extension's "left" default. Empty on success.
QString buttonSemanticError(const QJsonValue &value) {
  const QString button = value.toString().toLower();
  if (!button.isEmpty() && button != QLatin1String("left") &&
      button != QLatin1String("right") && button != QLatin1String("middle")) {
    return QStringLiteral("button must be left, right, or middle");
  }
  return QString();
}

// click_count: the extension's clickCountOf accepts only 1, 2, or 3. Empty on
// success.
constexpr int kMinClickCount = 1;
constexpr int kMaxClickCount = 3;
QString clickCountSemanticError(const QJsonValue &value) {
  const int count = value.toInt();
  if (count < kMinClickCount || count > kMaxClickCount) {
    return QStringLiteral("click_count must be 1, 2, or 3");
  }
  return QString();
}

// direction: trimmed and lower-cased the same way the extension's
// scrollDirection is. Empty on success.
QString directionSemanticError(const QJsonValue &value) {
  const QString direction = value.toString().trimmed().toLower();
  if (direction != QLatin1String("up") && direction != QLatin1String("down") &&
      direction != QLatin1String("left") &&
      direction != QLatin1String("right")) {
    return QStringLiteral(
        "direction must be \"up\", \"down\", \"left\", or \"right\"");
  }
  return QString();
}

// Enum/range constraints for the small set of fields whose legal values the
// extension enforces downstream (background.js mouseButton / clickCountOf /
// scrollDirection). Type + int32-range are already checked; this refuses a
// well-typed but out-of-domain value -- a misspelled "rihgt" button, a
// click_count of 5, a "sideways" scroll -- at the contract boundary instead of
// letting it round-trip to the extension only to fail there. Kept in EXACT
// lockstep with the extension so nothing it accepts is rejected here: button is
// matched case-insensitively and an empty button defers to the extension's
// "left" default; direction is trimmed and lower-cased the same way. Empty on
// success or for a key that carries no modeled constraint.
// Pixels of a screenshot: never negative, and never past any image the browser
// can make (16,384 a side). A fraction is fine -- a view screenshot can be
// smaller than the device's pixels, and a zoom shows detail between them --
// but a magnitude no image has is a malformed call, refused here.
constexpr double kMaxScreenshotCoordinate = 16384;

bool isScreenshotCoordinate(const QString &key) {
  return key == QLatin1String("x") || key == QLatin1String("y") ||
         key == QLatin1String("from_x") || key == QLatin1String("from_y") ||
         key == QLatin1String("to_x") || key == QLatin1String("to_y");
}

QString argSemanticError(const QString &key, const QJsonValue &value) {
  // Chrome never issues tab id 0 or a negative one; refusing them here keeps a
  // placeholder or an off-by-one from reaching the extension as a real tab.
  if (key == QLatin1String("tab_id")) {
    return value.toInt() > 0
               ? QString()
               : QStringLiteral("tab_id must be a positive integer");
  }
  // Frame IDs come from browser_frames and must be printable, bounded tokens
  // so control characters cannot corrupt snapshot headers or CDP params.
  if (key == QLatin1String("frame_id")) {
    const QString frame = value.toString();
    if (frame.isEmpty() || frame.size() > 256 ||
        std::any_of(frame.cbegin(), frame.cend(), [](QChar ch) {
          return ch.unicode() < 0x20U || ch.unicode() == 0x7FU;
        })) {
      return QStringLiteral(
          "frame_id must be a non-empty frame id from browser_frames");
    }
    return QString();
  }
  // Pointer input, scroll edges, typing cadence, and network/download bounds.
  if (key == QLatin1String("button")) {
    return buttonSemanticError(value);
  }
  if (isScreenshotCoordinate(key)) {
    const double pixel = value.toDouble();
    return pixel >= 0 && pixel <= kMaxScreenshotCoordinate
               ? QString()
               : QStringLiteral("%1 must be a screenshot pixel, from 0 to %2")
                     .arg(key)
                     .arg(kMaxScreenshotCoordinate);
  }
  if (key == QLatin1String("click_count")) {
    return clickCountSemanticError(value);
  }
  if (key == QLatin1String("direction")) {
    return directionSemanticError(value);
  }
  if (key == QLatin1String("to")) {
    const QString edge = value.toString().trimmed().toLower();
    return edge == QLatin1String("top") || edge == QLatin1String("bottom") ||
                   edge == QLatin1String("left") ||
                   edge == QLatin1String("right")
               ? QString()
               : QStringLiteral(
                     "to must be \"top\", \"bottom\", \"left\", or \"right\"");
  }
  if (key == QLatin1String("delay_ms")) {
    const int ms = value.toInt(-1);
    return ms >= 0 && ms <= kMaxTypeDelayMs
               ? QString()
               : QStringLiteral("delay_ms must be between 0 and %1")
                     .arg(kMaxTypeDelayMs);
  }
  if (key == QLatin1String("response_status")) {
    const int status = value.toInt(0);
    return status >= 100 && status <= 599
               ? QString()
               : QStringLiteral("response_status must be between 100 and 599");
  }
  if (key == QLatin1String("download_id")) {
    return value.toInt(0) > 0
               ? QString()
               : QStringLiteral("download_id must be a positive integer");
  }
  // Device emulation, throttling, and PDF print margin constraints.
  if (key == QLatin1String("color_scheme")) {
    const QString v = value.toString();
    return v == QLatin1String("light") || v == QLatin1String("dark") ||
                   v == QLatin1String("no-preference")
               ? QString()
               : QStringLiteral("color_scheme must be \"light\", \"dark\", or "
                                "\"no-preference\"");
  }
  if (key == QLatin1String("reduced_motion")) {
    const QString v = value.toString();
    return v == QLatin1String("reduce") || v == QLatin1String("no-preference")
               ? QString()
               : QStringLiteral(
                     "reduced_motion must be \"reduce\" or \"no-preference\"");
  }
  if (key == QLatin1String("media")) {
    const QString v = value.toString();
    return v.isEmpty() || v == QLatin1String("screen") ||
                   v == QLatin1String("print")
               ? QString()
               : QStringLiteral("media must be \"screen\", \"print\", or \"\"");
  }
  if (key == QLatin1String("network_preset")) {
    const QString v = value.toString();
    return v == QLatin1String("none") || v == QLatin1String("offline") ||
                   v == QLatin1String("slow_3g") ||
                   v == QLatin1String("fast_3g") || v == QLatin1String("4g")
               ? QString()
               : QStringLiteral("network_preset must be \"none\", \"offline\", "
                                "\"slow_3g\", \"fast_3g\", or \"4g\"");
  }
  if (key == QLatin1String("cpu_throttle")) {
    const double rate = value.toDouble(0.0);
    return rate >= kMinCpuThrottle && rate <= kMaxCpuThrottle
               ? QString()
               : QStringLiteral("cpu_throttle must be between 1 and 20");
  }
  if (key == QLatin1String("margin_top") ||
      key == QLatin1String("margin_bottom") ||
      key == QLatin1String("margin_left") ||
      key == QLatin1String("margin_right")) {
    const double inches = value.toDouble(-1.0);
    return inches >= 0.0 && inches <= kMaxPrintMarginInches
               ? QString()
               : QStringLiteral("%1 must be between 0 and 20 inches").arg(key);
  }
  // Recording resolution, screenshot purpose, navigation wait, and embedded
  // action snapshot filter modes.
  if (key == QLatin1String("resolution")) {
    const QString resolution = value.toString();
    return resolution == QLatin1String("standard") ||
                   resolution == QLatin1String("full")
               ? QString()
               : QStringLiteral("resolution must be \"standard\" or \"full\"");
  }
  if (key == QLatin1String("purpose")) {
    const QString purpose = value.toString();
    return purpose == QLatin1String("view") ||
                   purpose == QLatin1String("presentation")
               ? QString()
               : QStringLiteral("purpose must be \"view\" or \"presentation\"");
  }
  if (key == QLatin1String("wait_until")) {
    const QString mode = value.toString();
    return mode == QLatin1String("load") ||
                   mode == QLatin1String("domcontentloaded") ||
                   mode == QLatin1String("commit")
               ? QString()
               : QStringLiteral("wait_until must be \"load\", "
                                "\"domcontentloaded\", or \"commit\"");
  }
  if (key == QLatin1String("snapshot_filter")) {
    return isOutlineFilter(value.toString())
               ? QString()
               : QStringLiteral("snapshot_filter must be ") + kOutlineFilters;
  }
  return QString();
}

QString copyArg(const QJsonObject &args, const ArgSpec &spec,
                QJsonObject &command) {
  if (!args.contains(spec.m_key)) {
    return spec.m_required ? QStringLiteral("%1 is required").arg(spec.m_key)
                           : QString();
  }
  const QJsonValue value = args.value(spec.m_key);
  QString mismatch = argTypeMismatch(spec.m_key, spec.m_type, value);
  if (!mismatch.isEmpty()) {
    return mismatch;
  }
  QString semantic = argSemanticError(spec.m_key, value);
  if (!semantic.isEmpty()) {
    return semantic;
  }
  if (spec.m_type == QLatin1String("int")) {
    command.insert(spec.m_key, value.toInt());
  } else if (spec.m_type == QLatin1String("number")) {
    command.insert(spec.m_key, value.toDouble());
  } else if (spec.m_type == QLatin1String("bool")) {
    command.insert(spec.m_key, value.toBool());
  } else {
    command.insert(spec.m_key, value.toString());
  }
  return QString();
}

ExtensionCommand fail(const QString &reason) {
  return {QJsonObject{}, false, reason};
}

// browser_drag's second ref endpoint (to_ref). A wrong-typed to_ref is rejected
// rather than coerced to "" (which would silently drop a supplied endpoint); an
// absent one is fine.
QString applyDragExtra(const QJsonObject &arguments,
                       const RefIndexMap &ref_index, QJsonObject &command) {
  const QJsonValue to_ref_value = arguments.value(QStringLiteral("to_ref"));
  if (arguments.contains(QStringLiteral("to_ref")) &&
      !to_ref_value.isString()) {
    return QStringLiteral("to_ref must be a string");
  }
  const QString to_ref = to_ref_value.toString();
  if (to_ref.isEmpty()) {
    return QString();
  }
  const auto to_it = ref_index.constFind(to_ref);
  if (to_it == ref_index.constEnd()) {
    return QStringLiteral(
               "Unknown element ref '%1'; call browser_snapshot to refresh")
        .arg(to_ref);
  }
  const RefEntry &to_entry = to_it.value();
  // A drag is one pointer gesture on one page. Its two ends on two tabs is not
  // a drag anyone can perform, and sending it would press on one tab and
  // release wherever the other end's coordinates happen to fall on it. Named
  // as a cross-tab drag rather than left to bindRefTab, whose message would
  // blame a tab_id the caller never passed.
  const QString from_ref = arguments.value(QStringLiteral("ref")).toString();
  if (!from_ref.isEmpty() && to_entry.has_tab_id && to_entry.tab_id_valid) {
    const auto from_it = ref_index.constFind(from_ref);
    if (from_it != ref_index.constEnd()) {
      const RefEntry &from_entry = from_it.value();
      if (from_entry.has_tab_id && from_entry.tab_id_valid &&
          from_entry.tab_id != to_entry.tab_id) {
        return QStringLiteral("to_ref '%1' is on tab %2 but ref '%3' is on tab "
                              "%4; a drag cannot cross tabs")
            .arg(to_ref)
            .arg(to_entry.tab_id)
            .arg(from_ref)
            .arg(from_entry.tab_id);
      }
      if (from_entry.frame_id != to_entry.frame_id) {
        return QStringLiteral("to_ref '%1' is in a different frame than ref "
                              "'%2'; a drag cannot cross frames")
            .arg(to_ref, from_ref);
      }
    }
  }
  QString unbound = bindRefTab(to_ref, to_entry, command);
  if (!unbound.isEmpty()) {
    return unbound;
  }
  command.insert(QStringLiteral("to_backendNodeId"), to_entry.backend_node_id);
  return QString();
}

// The tools that take an `agent` name: tab creation/selection (choosing the
// tab group and colour), plus tab listing and release (scoping ownership when
// multiple agents share one MCP server).
bool takesAgentName(const QString &tool) {
  return tool == QLatin1String("browser_new_tab") ||
         tool == QLatin1String("browser_select_tab") ||
         tool == QLatin1String("browser_tabs") ||
         tool == QLatin1String("browser_release");
}

// The tools that take a `profile`: the ones that open something new, and the
// two whose state lives per profile and that name no tab -- cookies and site
// permissions. Every other call goes to the profile its tab is in.
bool takesProfile(const QString &tool) {
  return tool == QLatin1String("browser_new_tab") ||
         tool == QLatin1String("browser_window") ||
         tool == QLatin1String("browser_cookies") ||
         tool == QLatin1String("browser_permission");
}

// Longest profile a call may name: an email address at its longest.
constexpr qsizetype kMaxProfileArgChars = 254;

// Longest agent name, in characters (code points). Short because it becomes a
// tab-group title in a tab strip that has room for a word, not a sentence.
constexpr qsizetype kMaxAgentNameChars = 24;

// A character an agent name may hold. QChar::isPrint already refuses every
// Other_* category -- control and format characters (bidi overrides that
// would reorder the title), unassigned code points, and lone surrogates; line
// and paragraph separators pass that rule and still break a one-line title.
bool agentNameCharIsPrintable(char32_t point) {
  const QChar::Category category = QChar::category(point);
  return QChar::isPrint(point) && category != QChar::Separator_Line &&
         category != QChar::Separator_Paragraph;
}

// browser_new_tab / browser_select_tab's `agent`: tabs given the same name
// share one tab group with its own colour, so the user can tell agents apart.
// The only normalization is trimming the ends; anything else wrong with it -- a
// control character, a lone surrogate, nothing left, more than 24 characters
// -- is refused rather than stripped or cut, because a name changed behind
// the caller's back lands its tabs in a group it did not ask for. Copied into
// the command trimmed. Empty on success.
QString applyAgentName(const QJsonObject &arguments, QJsonObject &command) {
  if (!arguments.contains(QStringLiteral("agent"))) {
    return QString();
  }
  const QJsonValue value = arguments.value(QStringLiteral("agent"));
  if (!value.isString()) {
    return QStringLiteral("agent must be a string");
  }
  const QString name = value.toString().trimmed();
  qsizetype characters = 0;
  qsizetype i = 0;
  while (i < name.size()) {
    char32_t point = name.at(i).unicode();
    // A well-formed pair is one character; a half on its own falls through as
    // a surrogate code point, which is not printable and is refused.
    if (QChar::isHighSurrogate(point) && i + 1 < name.size() &&
        name.at(i + 1).isLowSurrogate()) {
      point = QChar::surrogateToUcs4(name.at(i), name.at(i + 1));
      i += 2;
    } else {
      ++i;
    }
    if (!agentNameCharIsPrintable(point)) {
      return QStringLiteral(
          "agent must contain only printable characters (no control "
          "characters)");
    }
    ++characters;
  }
  if (characters < 1 || characters > kMaxAgentNameChars) {
    return QStringLiteral("agent must be 1 to %1 characters after trimming")
        .arg(kMaxAgentNameChars);
  }
  command.insert(QStringLiteral("agent"), name);
  return QString();
}

// A profile named by a call: a string of printable characters, 1 to 254 code
// points after trimming (rejecting control characters, bidi format controls,
// line/paragraph separators, and lone surrogates, matching applyAgentName). It
// is the server's to route by and never reaches the extension, so it is checked
// here and not copied into the command. Empty on success.
QString checkProfileArg(const QJsonObject &arguments) {
  if (!arguments.contains(QStringLiteral("profile"))) {
    return QString();
  }
  const QJsonValue value = arguments.value(QStringLiteral("profile"));
  if (!value.isString()) {
    return QStringLiteral("profile must be a string");
  }
  const QString profile = value.toString().trimmed();
  qsizetype characters = 0;
  qsizetype i = 0;
  while (i < profile.size()) {
    char32_t point = profile.at(i).unicode();
    if (QChar::isHighSurrogate(point) && i + 1 < profile.size() &&
        profile.at(i + 1).isLowSurrogate()) {
      point = QChar::surrogateToUcs4(profile.at(i), profile.at(i + 1));
      i += 2;
    } else {
      ++i;
    }
    if (!agentNameCharIsPrintable(point)) {
      return QStringLiteral("profile must contain only printable characters "
                            "(no control characters)");
    }
    ++characters;
  }
  if (characters < 1 || characters > kMaxProfileArgChars) {
    return QStringLiteral("profile must be 1 to %1 characters after trimming")
        .arg(kMaxProfileArgChars);
  }
  return QString();
}

// Which tab browser_select_tab and browser_close_tab mean. index is positional
// (from a listing) and tab_id is stable; given both they can disagree, and
// neither may silently win on a call that retargets the session or closes a
// tab. select_tab needs exactly one -- it has no "current tab" default to fall
// back on -- and close_tab at most one, keeping "neither" as the session's own
// tab. Empty on success.
QString tabChoiceError(const QString &tool, const QJsonObject &arguments) {
  const bool by_index = arguments.contains(QStringLiteral("index"));
  const bool by_id = arguments.contains(QStringLiteral("tab_id"));
  if (tool == QLatin1String("browser_select_tab") && by_index == by_id) {
    return QStringLiteral(
        "browser_select_tab needs exactly one of index or tab_id");
  }
  if (tool == QLatin1String("browser_close_tab") && by_index && by_id) {
    return QStringLiteral("browser_close_tab takes index or tab_id, not both");
  }
  return QString();
}

// browser_select's array-valued multi-select values. A present-but-non-array
// (or an array with a non-string entry) is rejected rather than silently
// ignored, so a malformed multi-select is surfaced instead of degrading to a
// single-value select.
QString applySelectValues(const QJsonObject &arguments, QJsonObject &command) {
  if (!arguments.contains(QStringLiteral("values"))) {
    return QString();
  }
  const QJsonValue values = arguments.value(QStringLiteral("values"));
  if (!values.isArray()) {
    return QStringLiteral("values must be an array of strings");
  }
  const QJsonArray items = values.toArray();
  if (!std::ranges::all_of(
          items, [](const QJsonValue &item) { return item.isString(); })) {
    return QStringLiteral("values must be an array of strings");
  }
  command.insert(QStringLiteral("values"), values);
  return QString();
}

// browser_download's own doc-string PROMISES an http(s) url and a filename that
// is a relative name with no absolute path and no "..". The extension
// (chrome.downloads path) enforces both, but they are mirrored here so the
// contract is self-enforcing rather than trusting a downstream layer to honor
// its documented guarantee. Kept byte-for-byte in step with background.js
// handleDownload so nothing the extension would accept is refused: the url is
// tested un-trimmed against the http(s) scheme, and a filename is only
// constrained when non-empty after trimming, rejecting a leading drive letter
// (a-zA-Z followed by ':'), '/' or '\\', or a ".." anywhere. True when the
// (non-empty) name begins with a Windows drive-letter prefix: an ASCII letter
// (a-zA-Z) immediately followed by ':'.
constexpr qsizetype kDriveLetterPrefixMinLength = 2; // "X:" -- letter + colon
bool hasDriveLetterPrefix(const QString &filename) {
  const QChar first = filename.at(0);
  const bool ascii_letter =
      (first >= QLatin1Char('a') && first <= QLatin1Char('z')) ||
      (first >= QLatin1Char('A') && first <= QLatin1Char('Z'));
  return ascii_letter && filename.size() >= kDriveLetterPrefixMinLength &&
         filename.at(1) == QLatin1Char(':');
}

// A download or recording filename is constrained when non-empty after
// trimming: it must be a relative name, rejecting a leading drive letter, a
// leading '/' or '\\', a ".." anywhere, ':' (drive/ADS), or control/format
// characters. Empty on success.
QString downloadFilenameError(const QString &filename, const QString &tool) {
  if (filename.isEmpty()) {
    return QString();
  }
  const QChar first = filename.at(0);
  if (hasDriveLetterPrefix(filename) || first == QLatin1Char('/') ||
      first == QLatin1Char('\\') || filename.contains(QStringLiteral("..")) ||
      filename.contains(QLatin1Char(':'))) {
    return QStringLiteral("%1 filename must be a relative name without '..'")
        .arg(tool);
  }
  if (std::any_of(filename.cbegin(), filename.cend(), [](QChar ch) {
        return ch.unicode() < 0x20 || ch.unicode() == 0x7F ||
               ch.category() == QChar::Other_Format;
      })) {
    return QStringLiteral("%1 filename must not contain control characters")
        .arg(tool);
  }
  return QString();
}

// Validate navigation URLs at the contract boundary in lockstep with
// background.js normalizeUrl: only http(s) URLs with a host or bare hostnames
// (e.g. "example.com/path") are permitted; javascript:/data:/file:/chrome: and
// control characters are rejected before reaching the extension.
QString navigationUrlError(const QString &raw, const QString &tool,
                           bool required) {
  const QString url = raw.trimmed();
  if (url.isEmpty()) {
    return required ? QStringLiteral("%1 needs an http(s) url").arg(tool)
                    : QString();
  }
  if (std::any_of(url.cbegin(), url.cend(), [](QChar ch) {
        return ch.unicode() < 0x20 || ch.unicode() == 0x7F;
      })) {
    return QStringLiteral("%1 url must not contain control characters")
        .arg(tool);
  }
  if (url.startsWith(QLatin1String("http://"), Qt::CaseInsensitive) ||
      url.startsWith(QLatin1String("https://"), Qt::CaseInsensitive)) {
    const QUrl parsed(url, QUrl::StrictMode);
    if (!parsed.isValid() || parsed.host().isEmpty()) {
      return QStringLiteral("%1 needs a valid http(s) url").arg(tool);
    }
    return QString();
  }
  static const QRegularExpression kBareHost(QRegularExpression::anchoredPattern(
      QStringLiteral("[A-Za-z0-9_.-]+\\.[A-Za-z]{2,}(?:[/:?#].*)?")));
  if (kBareHost.match(url).hasMatch()) {
    return QString();
  }
  return QStringLiteral("%1 needs an http(s) url").arg(tool);
}

// Reject nested quantifiers such as `(a+)+`, `(.*)*`, `(a{1,5})+` that cause
// catastrophic backtracking in JavaScript's RegExp engine.
bool hasNestedQuantifier(const QString &pattern) {
  QVector<bool> group_has_quantifier;
  bool in_char_class = false;
  qsizetype i = 0;
  while (i < pattern.size()) {
    const QChar ch = pattern.at(i);
    if (ch == QLatin1Char('\\')) {
      i += 2;
      continue;
    }
    if (ch == QLatin1Char('[')) {
      in_char_class = true;
      ++i;
      continue;
    }
    if (ch == QLatin1Char(']') && in_char_class) {
      in_char_class = false;
      ++i;
      continue;
    }
    if (in_char_class) {
      ++i;
      continue;
    }
    if (ch == QLatin1Char('(')) {
      group_has_quantifier.append(false);
      ++i;
      continue;
    }
    if (ch == QLatin1Char(')')) {
      const bool inner_quantified =
          !group_has_quantifier.isEmpty() && group_has_quantifier.takeLast();
      const bool next_is_quant =
          (i + 1 < pattern.size()) && (pattern.at(i + 1) == QLatin1Char('+') ||
                                       pattern.at(i + 1) == QLatin1Char('*') ||
                                       pattern.at(i + 1) == QLatin1Char('{'));
      if (inner_quantified && next_is_quant) {
        return true;
      }
      if ((inner_quantified || next_is_quant) &&
          !group_has_quantifier.isEmpty()) {
        group_has_quantifier.last() = true;
      }
      ++i;
      continue;
    }
    if ((ch == QLatin1Char('+') || ch == QLatin1Char('*') ||
         ch == QLatin1Char('{')) &&
        !group_has_quantifier.isEmpty()) {
      group_has_quantifier.last() = true;
    }
    ++i;
  }
  return false;
}

std::optional<QRegularExpression> compileFindRegex(const QString &pattern,
                                                   QString *error);

// Validate a caller-supplied basename for server-side output files (PDF / PNG):
// no path separators, no "..", no Windows reserved device names, and no control
// characters. Empty on success.
QString safeOutputFilenameError(const QString &raw, const QString &tool) {
  const QString name = raw.trimmed();
  if (name.isEmpty()) {
    return QString();
  }
  if (name.size() > kMaxOutputFilenameChars) {
    return QStringLiteral("%1 filename must be at most %2 characters")
        .arg(tool)
        .arg(kMaxOutputFilenameChars);
  }
  if (name.startsWith(QLatin1Char('.')) || name.contains(QLatin1Char('/')) ||
      name.contains(QLatin1Char('\\')) || name.contains(QLatin1Char(':')) ||
      name.contains(QStringLiteral(".."))) {
    return QStringLiteral(
               "%1 filename must be a plain filename without path separators")
        .arg(tool);
  }
  if (std::any_of(name.cbegin(), name.cend(), [](QChar ch) {
        return ch.unicode() < 0x20 || ch.unicode() == 0x7F ||
               ch.category() == QChar::Other_Format;
      })) {
    return QStringLiteral("%1 filename must not contain control characters")
        .arg(tool);
  }
  static const QRegularExpression kReserved(
      QStringLiteral("^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\\.|$)"),
      QRegularExpression::CaseInsensitiveOption);
  if (kReserved.match(name).hasMatch()) {
    return QStringLiteral("%1 filename uses a reserved device name").arg(tool);
  }
  return QString();
}

QString applyDownloadExtra(const QJsonObject &arguments) {
  const QString action =
      arguments.contains(QStringLiteral("action"))
          ? arguments.value(QStringLiteral("action")).toString()
          : QStringLiteral("download");
  if (action != QLatin1String("download") && action != QLatin1String("list") &&
      action != QLatin1String("wait")) {
    return QStringLiteral(
        "browser_download action must be \"download\", \"list\", or \"wait\"");
  }
  if (action == QLatin1String("download")) {
    if (arguments.contains(QStringLiteral("download_id"))) {
      return QStringLiteral("download_id is only for action \"wait\"");
    }
    const QString url = arguments.value(QStringLiteral("url")).toString();
    if (!url.startsWith(QLatin1String("http:"), Qt::CaseInsensitive) &&
        !url.startsWith(QLatin1String("https:"), Qt::CaseInsensitive)) {
      return QStringLiteral("browser_download needs an http(s) url");
    }
    const QString filename =
        arguments.value(QStringLiteral("filename")).toString().trimmed();
    return downloadFilenameError(filename, QStringLiteral("browser_download"));
  }
  if (arguments.contains(QStringLiteral("url")) ||
      arguments.contains(QStringLiteral("filename"))) {
    return QStringLiteral(
        "url and filename are only for browser_download action \"download\"");
  }
  if (action == QLatin1String("list") &&
      arguments.contains(QStringLiteral("download_id"))) {
    return QStringLiteral("download_id is only for action \"wait\"");
  }
  return QString();
}

QString applyHoverExtra(const QJsonObject &arguments) {
  const bool has_ref = arguments.contains(QStringLiteral("ref"));
  const bool has_x = arguments.contains(QStringLiteral("x"));
  const bool has_y = arguments.contains(QStringLiteral("y"));
  if (has_x != has_y) {
    return QStringLiteral(
        "browser_hover requires both x and y when hovering by coordinates");
  }
  if (has_ref && has_x) {
    return QStringLiteral("browser_hover takes ref or x/y, not both");
  }
  if (!has_ref && !has_x) {
    return QStringLiteral("browser_hover requires ref or x/y");
  }
  return QString();
}

QString applyScreenshotExtra(const QJsonObject &arguments,
                             QJsonObject &command) {
  for (const QString &key :
       {QStringLiteral("width"), QStringLiteral("height")}) {
    if (!arguments.contains(key)) {
      continue;
    }
    const int dim = arguments.value(key).toInt(0);
    if (dim < 1 || dim > static_cast<int>(kMaxScreenshotCoordinate)) {
      return QStringLiteral("%1 must be between 1 and %2")
          .arg(key)
          .arg(static_cast<int>(kMaxScreenshotCoordinate));
    }
  }
  const QString purpose = arguments.value(QStringLiteral("purpose")).toString();
  const QString fmt = arguments.value(QStringLiteral("format")).toString();
  if (arguments.contains(QStringLiteral("format"))) {
    if (fmt != QLatin1String("png") && fmt != QLatin1String("jpeg") &&
        fmt != QLatin1String("webp")) {
      return QStringLiteral("format must be \"png\", \"jpeg\", or \"webp\"");
    }
    if (fmt != QLatin1String("png") &&
        purpose == QLatin1String("presentation")) {
      return QStringLiteral("purpose \"presentation\" saves lossless PNG only");
    }
  }
  if (arguments.contains(QStringLiteral("quality"))) {
    const int quality = arguments.value(QStringLiteral("quality")).toInt(-1);
    if (quality < 1 || quality > 100) {
      return QStringLiteral("quality must be between 1 and 100");
    }
  }
  if (arguments.contains(QStringLiteral("filename"))) {
    if (purpose != QLatin1String("presentation")) {
      return QStringLiteral(
          "filename is only for browser_screenshot purpose \"presentation\"");
    }
    if (QString name_err = safeOutputFilenameError(
            arguments.value(QStringLiteral("filename")).toString(),
            QStringLiteral("browser_screenshot"));
        !name_err.isEmpty()) {
      return name_err;
    }
    // Handled server-side when writing the PNG file; never forwarded to Chrome.
    command.remove(QStringLiteral("filename"));
  }
  return QString();
}

// browser_upload's `paths`. Validated here and deliberately NOT copied into the
// command: the app reads those files itself and sends their bytes, so a local
// path never reaches the extension, let alone the page. A present-but-malformed
// list is refused rather than narrowed, because an upload that silently drops
// one of several files is an upload the caller cannot check.
QString applyUploadPaths(const QJsonObject &arguments) {
  const QJsonValue paths = arguments.value(QStringLiteral("paths"));
  if (!paths.isArray()) {
    return QStringLiteral("paths must be an array of file paths");
  }
  const QJsonArray items = paths.toArray();
  if (items.isEmpty()) {
    return QStringLiteral("paths must name at least one file");
  }
  if (!std::ranges::all_of(items, [](const QJsonValue &item) {
        return item.isString() && !item.toString().trimmed().isEmpty();
      })) {
    return QStringLiteral("paths must be an array of non-empty file paths");
  }
  return QString();
}

// The most text and HTML one browser_clipboard write may carry, together, in
// UTF-8. Chrome accepts at most 1 MiB in one message from this server, and the
// command's own framing shares that frame; a larger write is refused here, by
// name, rather than failing as a frame that never arrives. Files have no such
// limit: they travel in chunks.
constexpr qsizetype kMaxClipboardWriteBytes = qsizetype{512} * 1024;

// browser_clipboard's arguments, by action. Each action takes only what it
// uses -- write its content, copy/cut/paste a ref, paste `plain` -- so a call
// that hands paste some text, or read a path, is refused rather than having
// half of it silently ignored.
QString applyClipboardArgs(const QJsonObject &arguments) {
  static const QStringList kActions{
      QStringLiteral("write"), QStringLiteral("read"), QStringLiteral("clear"),
      QStringLiteral("copy"),  QStringLiteral("cut"),  QStringLiteral("paste")};
  const QString action = arguments.value(QStringLiteral("action")).toString();
  if (!kActions.contains(action)) {
    return QStringLiteral(
        "action must be write, read, clear, copy, cut, or paste");
  }
  const bool writes = action == QLatin1String("write");
  for (const QString &key : {QStringLiteral("text"), QStringLiteral("html"),
                             QStringLiteral("paths")}) {
    if (arguments.contains(key) && !writes) {
      return QStringLiteral("%1 is only for action write").arg(key);
    }
  }
  if (arguments.contains(QStringLiteral("ref")) &&
      action != QLatin1String("copy") && action != QLatin1String("cut") &&
      action != QLatin1String("paste")) {
    return QStringLiteral("ref is only for actions copy, cut and paste");
  }
  if (arguments.contains(QStringLiteral("plain")) &&
      action != QLatin1String("paste")) {
    return QStringLiteral("plain is only for action paste");
  }
  if (arguments.contains(QStringLiteral("include_image")) &&
      action != QLatin1String("read")) {
    return QStringLiteral("include_image is only for action read");
  }
  if (!writes) {
    return QString();
  }
  if (!arguments.contains(QStringLiteral("text")) &&
      !arguments.contains(QStringLiteral("html")) &&
      !arguments.contains(QStringLiteral("paths"))) {
    return QStringLiteral("write needs text, html, or paths");
  }
  if (arguments.contains(QStringLiteral("paths"))) {
    const QString paths = applyUploadPaths(arguments);
    if (!paths.isEmpty()) {
      return paths;
    }
  }
  const qsizetype bytes =
      arguments.value(QStringLiteral("text")).toString().toUtf8().size() +
      arguments.value(QStringLiteral("html")).toString().toUtf8().size();
  if (bytes > kMaxClipboardWriteBytes) {
    return QStringLiteral(
        "text and html may be at most 512 KiB together; write a larger text "
        "from a file with paths");
  }
  return QString();
}

// browser_route's arguments, by action, for the reason applyClipboardArgs
// gives. What a rule may say is the extension's to check; this is what one
// message can carry.
QString applyRouteArgs(const QJsonObject &arguments, QJsonObject &command) {
  static const QHash<QString, QStringList> kTakes{
      {QStringLiteral("block"),
       {QStringLiteral("url"), QStringLiteral("method"),
        QStringLiteral("resource_type"), QStringLiteral("times")}},
      {QStringLiteral("respond"),
       {QStringLiteral("url"), QStringLiteral("method"),
        QStringLiteral("resource_type"), QStringLiteral("times"),
        QStringLiteral("status"), QStringLiteral("body"),
        QStringLiteral("content_type"), QStringLiteral("headers")}},
      {QStringLiteral("list"), {}},
      {QStringLiteral("clear"), {QStringLiteral("route_id")}}};
  const QString action = arguments.value(QStringLiteral("action")).toString();
  const auto takes = kTakes.constFind(action);
  if (takes == kTakes.constEnd()) {
    return QStringLiteral("action must be block, respond, list, or clear");
  }
  for (auto it = arguments.constBegin(); it != arguments.constEnd(); ++it) {
    if (it.key() != QLatin1String("action") &&
        it.key() != QLatin1String("tab_id") && !takes->contains(it.key())) {
      return QStringLiteral("%1 is not for action %2").arg(it.key(), action);
    }
  }
  if (takes->contains(QStringLiteral("url")) &&
      arguments.value(QStringLiteral("url")).toString().trimmed().isEmpty()) {
    return QStringLiteral("%1 needs url").arg(action);
  }
  const QJsonValue headers = arguments.value(QStringLiteral("headers"));
  if (!headers.isUndefined()) {
    if (!headers.isObject()) {
      return QStringLiteral("headers must be an object of name: value");
    }
    command.insert(QStringLiteral("headers"), headers);
  }
  const qsizetype bytes =
      arguments.value(QStringLiteral("body")).toString().toUtf8().size() +
      QJsonDocument(headers.toObject()).toJson(QJsonDocument::Compact).size();
  if (bytes > kMaxClipboardWriteBytes) {
    return QStringLiteral("body and headers may be at most 512 KiB together");
  }
  return QString();
}

// Tool-specific extras the generic ref/scalar-arg copiers do not cover. Returns
// an error string (empty on success).
// browser_fill_form's fields: an array of {ref, value}, each ref resolved to
// its node and all of them on one tab, sent on as {ref, backendNodeId, value}
// -- the ref rides along so a field the page refuses can be named by it.
QString applyFillFormFields(const QJsonObject &arguments,
                            const RefIndexMap &ref_index,
                            QJsonObject &command) {
  const QJsonValue fields_value = arguments.value(QStringLiteral("fields"));
  if (!fields_value.isArray()) {
    return QStringLiteral(
        "fields is required: an array of {ref, value}, one per field");
  }
  const QJsonArray fields = fields_value.toArray();
  if (fields.isEmpty() || fields.size() > kMaxFormFields) {
    return QStringLiteral("fields must hold 1 to %1 entries")
        .arg(kMaxFormFields);
  }
  QJsonArray resolved;
  QSet<QString> seen;
  qsizetype total_chars = 0;
  QString first_ref;
  qint64 first_tab = 0;
  QString first_frame;
  // Validate each {ref, value} entry and reject duplicate or cross-tab refs
  // before mutating any control on the page.
  for (qsizetype index = 0; index < fields.size(); ++index) {
    const QString where = QStringLiteral("fields[%1]").arg(index);
    if (!fields.at(index).isObject()) {
      return where + QStringLiteral(" must be an object: {ref, value}");
    }
    const QJsonObject field = fields.at(index).toObject();
    // Refuse unexpected keys on each field entry so typos fail closed.
    for (auto it = field.constBegin(); it != field.constEnd(); ++it) {
      if (it.key() != QLatin1String("ref") &&
          it.key() != QLatin1String("value")) {
        return QStringLiteral("%1 has an unknown key '%2'")
            .arg(where, it.key());
      }
    }
    const QJsonValue ref_value = field.value(QStringLiteral("ref"));
    if (!ref_value.isString() || ref_value.toString().isEmpty()) {
      return where + QStringLiteral(".ref must be an element ref");
    }
    const QJsonValue value = field.value(QStringLiteral("value"));
    if (!value.isString()) {
      return where + QStringLiteral(".value must be a string (\"true\" or "
                                    "\"false\" for a checkbox)");
    }
    const QString ref = ref_value.toString();
    const QString text = value.toString();
    if (text.size() > kMaxFormValueChars) {
      return QStringLiteral("%1.value is longer than %2 characters")
          .arg(where)
          .arg(kMaxFormValueChars);
    }
    total_chars += text.size();
    if (total_chars > kMaxFormTotalChars) {
      return QStringLiteral("the values together are longer than %1 "
                            "characters; fill the form in more than one call")
          .arg(kMaxFormTotalChars);
    }
    if (seen.contains(ref)) {
      return QStringLiteral("%1: ref '%2' is already in fields")
          .arg(where, ref);
    }
    seen.insert(ref);
    const auto found = ref_index.constFind(ref);
    if (found == ref_index.constEnd()) {
      return QStringLiteral(
                 "Unknown element ref '%1'; call browser_snapshot to refresh")
          .arg(ref);
    }
    const RefEntry &entry = found.value();
    const qint64 tab =
        entry.has_tab_id && entry.tab_id_valid ? entry.tab_id : 0;
    if (index == 0) {
      first_ref = ref;
      first_tab = tab;
      first_frame = entry.frame_id;
    } else if (tab != first_tab) {
      return QStringLiteral("ref '%1' is on tab %2 but ref '%3' is on tab %4; "
                            "a form is filled on one tab")
          .arg(ref)
          .arg(tab)
          .arg(first_ref)
          .arg(first_tab);
    } else if (entry.frame_id != first_frame) {
      return QStringLiteral("ref '%1' is in a different frame than ref '%2'; a "
                            "form is filled in one frame")
          .arg(ref, first_ref);
    }
    // Bind every field ref to the same tab so a single fill_form call cannot
    // straddle two documents.
    QString unbound = bindRefTab(ref, entry, command);
    if (!unbound.isEmpty()) {
      return unbound;
    }
    resolved.append(
        QJsonObject{{QStringLiteral("ref"), ref},
                    {QStringLiteral("backendNodeId"), entry.backend_node_id},
                    {QStringLiteral("value"), text}});
  }
  command.insert(QStringLiteral("fields"), resolved);
  // Optional submit_ref resolves a submit button on the same tab (mutually
  // exclusive with submit:true so the caller's intent is unambiguous).
  if (arguments.contains(QStringLiteral("submit_ref"))) {
    if (arguments.value(QStringLiteral("submit")).toBool()) {
      return QStringLiteral(
          "browser_fill_form takes either submit or submit_ref, not both");
    }
    const QJsonValue submit_value =
        arguments.value(QStringLiteral("submit_ref"));
    if (!submit_value.isString() || submit_value.toString().isEmpty()) {
      return QStringLiteral("submit_ref must be an element ref");
    }
    const QString submit_ref = submit_value.toString();
    const auto submit_found = ref_index.constFind(submit_ref);
    if (submit_found == ref_index.constEnd()) {
      return QStringLiteral(
                 "Unknown element ref '%1'; call browser_snapshot to refresh")
          .arg(submit_ref);
    }
    const RefEntry &submit_entry = submit_found.value();
    const qint64 submit_tab =
        submit_entry.has_tab_id && submit_entry.tab_id_valid
            ? submit_entry.tab_id
            : 0;
    if (submit_tab != first_tab) {
      return QStringLiteral("submit_ref '%1' is on tab %2 but ref '%3' is on "
                            "tab %4; a form is filled on one tab")
          .arg(submit_ref)
          .arg(submit_tab)
          .arg(first_ref)
          .arg(first_tab);
    }
    if (submit_entry.frame_id != first_frame) {
      return QStringLiteral("submit_ref '%1' is in a different frame than ref "
                            "'%2'; a form is filled in one frame")
          .arg(submit_ref, first_ref);
    }
    QString unbound = bindRefTab(submit_ref, submit_entry, command);
    if (!unbound.isEmpty()) {
      return unbound;
    }
    command.insert(QStringLiteral("submit_backendNodeId"),
                   submit_entry.backend_node_id);
  }
  return {};
}

// Read-only CSS properties allowed on browser_box(computed_styles:[...]),
// replacing ad-hoc getComputedStyle eval probes without exposing arbitrary JS.
const QSet<QString> &allowedComputedStyleProperties() {
  static const QSet<QString> kAllowed{
      QStringLiteral("display"),
      QStringLiteral("visibility"),
      QStringLiteral("opacity"),
      QStringLiteral("pointer-events"),
      QStringLiteral("position"),
      QStringLiteral("z-index"),
      QStringLiteral("overflow"),
      QStringLiteral("overflow-x"),
      QStringLiteral("overflow-y"),
      QStringLiteral("color"),
      QStringLiteral("background-color"),
      QStringLiteral("font-size"),
      QStringLiteral("font-weight"),
      QStringLiteral("font-family"),
      QStringLiteral("line-height"),
      QStringLiteral("text-align"),
      QStringLiteral("text-decoration"),
      QStringLiteral("cursor"),
      QStringLiteral("width"),
      QStringLiteral("height"),
      QStringLiteral("min-width"),
      QStringLiteral("max-width"),
      QStringLiteral("min-height"),
      QStringLiteral("max-height"),
      QStringLiteral("margin"),
      QStringLiteral("margin-top"),
      QStringLiteral("margin-right"),
      QStringLiteral("margin-bottom"),
      QStringLiteral("margin-left"),
      QStringLiteral("padding"),
      QStringLiteral("padding-top"),
      QStringLiteral("padding-right"),
      QStringLiteral("padding-bottom"),
      QStringLiteral("padding-left"),
      QStringLiteral("border"),
      QStringLiteral("border-radius"),
      QStringLiteral("box-sizing"),
      QStringLiteral("flex-direction"),
      QStringLiteral("justify-content"),
      QStringLiteral("align-items"),
      QStringLiteral("gap"),
      QStringLiteral("grid-template-columns"),
      QStringLiteral("transform"),
      QStringLiteral("transition"),
      QStringLiteral("animation-name"),
      QStringLiteral("content-visibility"),
      QStringLiteral("user-select"),
      QStringLiteral("white-space"),
      QStringLiteral("text-overflow"),
  };
  return kAllowed;
}

// Validate browser_type keystroke/delay_ms bounds so a slow per-keystroke call
// cannot exceed the bridge timeout.
QString applyTypeExtra(const QJsonObject &arguments) {
  const bool keystroke = arguments.value(QStringLiteral("keystroke")).toBool();
  const int delay_ms = arguments.value(QStringLiteral("delay_ms")).toInt(0);
  if (!keystroke && delay_ms <= 0) {
    return QString();
  }
  const qsizetype len =
      arguments.value(QStringLiteral("text")).toString().size();
  if (len > kMaxKeystrokeChars) {
    return QStringLiteral(
               "browser_type with keystroke/delay_ms supports at most %1 "
               "characters")
        .arg(kMaxKeystrokeChars);
  }
  if (static_cast<qint64>(len) * delay_ms > kMaxKeystrokeTotalDelayMs) {
    return QStringLiteral(
               "browser_type text length * delay_ms exceeds %1 ms budget")
        .arg(kMaxKeystrokeTotalDelayMs);
  }
  return QString();
}

// Validate browser_press_key state ("press" | "down" | "up").
QString applyPressKeyExtra(const QJsonObject &arguments) {
  if (!arguments.contains(QStringLiteral("state"))) {
    return QString();
  }
  const QString state = arguments.value(QStringLiteral("state")).toString();
  if (state != QLatin1String("press") && state != QLatin1String("down") &&
      state != QLatin1String("up")) {
    return QStringLiteral("state must be \"press\", \"down\", or \"up\"");
  }
  return QString();
}

// Validate browser_scroll edge jumping (`to` is mutually exclusive with
// `direction` and `amount`).
QString applyScrollExtra(const QJsonObject &arguments) {
  if (arguments.contains(QStringLiteral("to")) &&
      (arguments.contains(QStringLiteral("direction")) ||
       arguments.contains(QStringLiteral("amount")))) {
    return QStringLiteral(
        "browser_scroll takes either to or direction/amount, not both");
  }
  return QString();
}

// Validate one browser_wait_for condition object (either top-level or an entry
// inside `any`). Rejects malformed regexes, nested quantifiers, and invalid
// modifier pairings (visible without selector, case_sensitive/exclude_editable
// without text, response_status without response_url, absent with
// response_url). Supports single conditions plus combined selector+text (text
// within selector).
QString validateWaitCondition(const QJsonObject &cond, bool in_any) {
  static const QSet<QString> kSubKeys{QStringLiteral("text"),
                                      QStringLiteral("case_sensitive"),
                                      QStringLiteral("exclude_editable"),
                                      QStringLiteral("url_contains"),
                                      QStringLiteral("url_regex"),
                                      QStringLiteral("selector"),
                                      QStringLiteral("visible"),
                                      QStringLiteral("response_url"),
                                      QStringLiteral("response_status"),
                                      QStringLiteral("network_idle"),
                                      QStringLiteral("idle_ms"),
                                      QStringLiteral("absent")};
  if (in_any) {
    for (auto it = cond.constBegin(); it != cond.constEnd(); ++it) {
      if (!kSubKeys.contains(it.key())) {
        return QStringLiteral("Unknown wait condition key '%1' in any")
            .arg(it.key());
      }
    }
    // Check scalar types for sub-condition entries since copyArg only runs on
    // top-level keys.
    for (const QString &str_key :
         {QStringLiteral("text"), QStringLiteral("url_contains"),
          QStringLiteral("url_regex"), QStringLiteral("selector"),
          QStringLiteral("response_url")}) {
      if (cond.contains(str_key) && !cond.value(str_key).isString()) {
        return QStringLiteral("%1 must be a string").arg(str_key);
      }
    }
    for (const QString &bool_key :
         {QStringLiteral("visible"), QStringLiteral("case_sensitive"),
          QStringLiteral("exclude_editable"), QStringLiteral("network_idle"),
          QStringLiteral("absent")}) {
      if (cond.contains(bool_key) && !cond.value(bool_key).isBool()) {
        return QStringLiteral("%1 must be a boolean").arg(bool_key);
      }
    }
    for (const QString &int_key :
         {QStringLiteral("response_status"), QStringLiteral("idle_ms")}) {
      if (cond.contains(int_key)) {
        if (QString err = argTypeMismatch(int_key, QStringLiteral("int"),
                                          cond.value(int_key));
            !err.isEmpty()) {
          return err;
        }
      }
    }
    if (cond.contains(QStringLiteral("response_status"))) {
      const int status = cond.value(QStringLiteral("response_status")).toInt(0);
      if (status < 100 || status > 599) {
        return QStringLiteral("response_status must be between 100 and 599");
      }
    }
  }
  // Count mutually exclusive primary wait predicates; selector + text is the
  // sole compound form (match text inside elements matching selector).
  const bool has_text =
      !cond.value(QStringLiteral("text")).toString().isEmpty();
  const bool has_url_contains =
      !cond.value(QStringLiteral("url_contains")).toString().isEmpty();
  const QString url_regex = cond.value(QStringLiteral("url_regex")).toString();
  const bool has_url_regex = !url_regex.isEmpty();
  const bool has_selector =
      !cond.value(QStringLiteral("selector")).toString().isEmpty();
  const bool has_response =
      !cond.value(QStringLiteral("response_url")).toString().isEmpty();
  const bool has_idle = cond.value(QStringLiteral("network_idle")).toBool();
  const int count =
      static_cast<int>(has_text) + static_cast<int>(has_url_contains) +
      static_cast<int>(has_url_regex) + static_cast<int>(has_selector) +
      static_cast<int>(has_response) + static_cast<int>(has_idle);
  const bool selector_with_text = count == 2 && has_selector && has_text;
  if (count != 1 && !selector_with_text) {
    return QStringLiteral(
        "browser_wait_for needs exactly one of text, url_contains, url_regex, "
        "selector (optionally with text), response_url, or network_idle");
  }
  // Enforce modifier prerequisites so callers get immediate feedback instead of
  // silently ignored flags (e.g. visible without selector, absent on network).
  if (cond.contains(QStringLiteral("visible")) && !has_selector) {
    return QStringLiteral("visible is only valid with selector");
  }
  if (cond.contains(QStringLiteral("case_sensitive")) && !has_text) {
    return QStringLiteral("case_sensitive is only valid with text");
  }
  if (cond.contains(QStringLiteral("exclude_editable")) && !has_text) {
    return QStringLiteral("exclude_editable is only valid with text");
  }
  if (cond.contains(QStringLiteral("response_status")) && !has_response) {
    return QStringLiteral("response_status is only valid with response_url");
  }
  if (cond.value(QStringLiteral("absent")).toBool() && has_response) {
    return QStringLiteral("absent cannot be combined with response_url");
  }
  // Guard regex length, catastrophic backtracking (nested quantifiers), and
  // syntax before the extension evaluates url_regex.
  if (has_url_regex) {
    if (url_regex.size() > kMaxFindTextChars) {
      return QStringLiteral("url_regex takes at most %1 characters")
          .arg(kMaxFindTextChars);
    }
    if (hasNestedQuantifier(url_regex)) {
      return QStringLiteral(
          "url_regex cannot use nested quantifiers (ReDoS protection)");
    }
    QString regex_error;
    if (!compileFindRegex(url_regex, &regex_error).has_value()) {
      return regex_error;
    }
  }
  return QString();
}

// Validate browser_wait_for top-level conditions or `any` OR-list.
QString applyWaitForExtra(const QJsonObject &arguments, QJsonObject &command) {
  if (arguments.contains(QStringLiteral("any"))) {
    static const QStringList kSingleConditionKeys{
        QStringLiteral("text"),
        QStringLiteral("case_sensitive"),
        QStringLiteral("exclude_editable"),
        QStringLiteral("url_contains"),
        QStringLiteral("url_regex"),
        QStringLiteral("selector"),
        QStringLiteral("visible"),
        QStringLiteral("response_url"),
        QStringLiteral("response_status"),
        QStringLiteral("network_idle"),
        QStringLiteral("absent")};
    if (std::any_of(kSingleConditionKeys.cbegin(), kSingleConditionKeys.cend(),
                    [&arguments](const QString &conflict) {
                      return arguments.contains(conflict);
                    })) {
      return QStringLiteral("browser_wait_for takes either any or a single "
                            "condition, not both");
    }
    const QJsonValue any_val = arguments.value(QStringLiteral("any"));
    if (!any_val.isArray()) {
      return QStringLiteral("any must be an array of wait conditions");
    }
    const QJsonArray items = any_val.toArray();
    if (items.isEmpty() || items.size() > kMaxWaitAnyConditions) {
      return QStringLiteral("any must hold 1 to %1 conditions")
          .arg(kMaxWaitAnyConditions);
    }
    for (qsizetype i = 0; i < items.size(); ++i) {
      if (!items.at(i).isObject()) {
        return QStringLiteral("any[%1] must be a condition object").arg(i);
      }
      const QString err = validateWaitCondition(items.at(i).toObject(), true);
      if (!err.isEmpty()) {
        return QStringLiteral("any[%1]: %2").arg(i).arg(err);
      }
    }
    command.insert(QStringLiteral("any"), items);
    return QString();
  }
  return validateWaitCondition(arguments, false);
}

// Validate browser_box's optional computed_styles allowlist array.
QString applyBoxExtra(const QJsonObject &arguments, QJsonObject &command) {
  if (!arguments.contains(QStringLiteral("computed_styles"))) {
    return QString();
  }
  const QJsonValue val = arguments.value(QStringLiteral("computed_styles"));
  if (!val.isArray()) {
    return QStringLiteral("computed_styles must be an array of CSS properties");
  }
  const QJsonArray items = val.toArray();
  if (items.isEmpty() || items.size() > kMaxComputedStyles) {
    return QStringLiteral("computed_styles must hold 1 to %1 properties")
        .arg(kMaxComputedStyles);
  }
  QJsonArray normalized_props;
  const QSet<QString> &allowed = allowedComputedStyleProperties();
  for (const QJsonValue entry : items) {
    if (!entry.isString()) {
      return QStringLiteral("computed_styles entries must be strings");
    }
    const QString prop = entry.toString().trimmed().toLower();
    if (!allowed.contains(prop)) {
      return QStringLiteral(
                 "computed_styles property '%1' is not in the read-only "
                 "allowlist")
          .arg(prop);
    }
    normalized_props.append(prop);
  }
  command.insert(QStringLiteral("computed_styles"), normalized_props);
  return QString();
}

// Validate browser_emulate geolocation object, timezone_id, and locale syntax.
QString applyEmulateExtra(const QJsonObject &arguments, QJsonObject &command) {
  if (arguments.contains(QStringLiteral("timezone_id"))) {
    const QString tz =
        arguments.value(QStringLiteral("timezone_id")).toString().trimmed();
    static const QRegularExpression kTz(
        QStringLiteral("^[A-Za-z0-9_/+.-]{1,64}$"));
    if (!kTz.match(tz).hasMatch()) {
      return QStringLiteral("timezone_id must be a valid IANA timezone ID");
    }
    command.insert(QStringLiteral("timezone_id"), tz);
  }
  if (arguments.contains(QStringLiteral("locale"))) {
    const QString loc =
        arguments.value(QStringLiteral("locale")).toString().trimmed();
    static const QRegularExpression kLoc(
        QStringLiteral("^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$"));
    if (loc.size() > 35 || !kLoc.match(loc).hasMatch()) {
      return QStringLiteral("locale must be a valid BCP-47 locale tag");
    }
    command.insert(QStringLiteral("locale"), loc);
  }
  if (!arguments.contains(QStringLiteral("geolocation"))) {
    return QString();
  }
  const QJsonValue geo_val = arguments.value(QStringLiteral("geolocation"));
  if (!geo_val.isObject()) {
    return QStringLiteral(
        "geolocation must be an object with latitude and longitude");
  }
  const QJsonObject geo = geo_val.toObject();
  for (auto it = geo.constBegin(); it != geo.constEnd(); ++it) {
    if (it.key() != QLatin1String("latitude") &&
        it.key() != QLatin1String("longitude") &&
        it.key() != QLatin1String("accuracy")) {
      return QStringLiteral("Unknown geolocation key '%1'").arg(it.key());
    }
  }
  if (!geo.value(QStringLiteral("latitude")).isDouble() ||
      !geo.value(QStringLiteral("longitude")).isDouble()) {
    return QStringLiteral(
        "geolocation requires numeric latitude (-90..90) and longitude "
        "(-180..180)");
  }
  const double lat = geo.value(QStringLiteral("latitude")).toDouble();
  const double lon = geo.value(QStringLiteral("longitude")).toDouble();
  if (!std::isfinite(lat) || lat < -90.0 || lat > 90.0 || !std::isfinite(lon) ||
      lon < -180.0 || lon > 180.0) {
    return QStringLiteral(
        "geolocation latitude must be -90..90 and longitude -180..180");
  }
  double accuracy = 100.0;
  if (geo.contains(QStringLiteral("accuracy"))) {
    if (!geo.value(QStringLiteral("accuracy")).isDouble()) {
      return QStringLiteral("geolocation accuracy must be a positive number");
    }
    accuracy = geo.value(QStringLiteral("accuracy")).toDouble();
    if (!std::isfinite(accuracy) || accuracy <= 0.0 || accuracy > 1'000'000.0) {
      return QStringLiteral("geolocation accuracy must be > 0 and <= 1000000");
    }
  }
  command.insert(QStringLiteral("geolocation"),
                 QJsonObject{{QStringLiteral("latitude"), lat},
                             {QStringLiteral("longitude"), lon},
                             {QStringLiteral("accuracy"), accuracy}});
  return QString();
}

// Validate browser_print header/footer templates and server-side filename.
QString applyPrintExtra(const QJsonObject &arguments, QJsonObject &command) {
  for (const QString &tpl_key :
       {QStringLiteral("header_template"), QStringLiteral("footer_template")}) {
    if (arguments.contains(tpl_key) &&
        arguments.value(tpl_key).toString().size() > kMaxPrintTemplateChars) {
      return QStringLiteral("%1 must be at most %2 characters")
          .arg(tpl_key)
          .arg(kMaxPrintTemplateChars);
    }
  }
  if (arguments.contains(QStringLiteral("filename"))) {
    if (QString err = safeOutputFilenameError(
            arguments.value(QStringLiteral("filename")).toString(),
            QStringLiteral("browser_print"));
        !err.isEmpty()) {
      return err;
    }
    // Handled server-side when saving the PDF; never forwarded to Chrome.
    command.remove(QStringLiteral("filename"));
  }
  return QString();
}

const QStringList &performanceActions() {
  static const QStringList kActions{
      QStringLiteral("load"), QStringLiteral("start"), QStringLiteral("stop"),
      QStringLiteral("memory")};
  return kActions;
}

// Validate browser_performance's action, and the options only some of them
// have.
QString applyPerformanceExtra(const QJsonObject &arguments) {
  const QString action =
      arguments.contains(QStringLiteral("action"))
          ? arguments.value(QStringLiteral("action")).toString()
          : QStringLiteral("load");
  if (!performanceActions().contains(action)) {
    return QStringLiteral("browser_performance action must be one of: ") +
           performanceActions().join(QStringLiteral(", "));
  }
  if (action != QLatin1String("load") &&
      arguments.contains(QStringLiteral("keep_cache"))) {
    return QStringLiteral("keep_cache is only for action \"load\"");
  }
  if (action == QLatin1String("start") &&
      arguments.contains(QStringLiteral("save"))) {
    return QStringLiteral("save is not for action \"start\"; give it to the "
                          "\"stop\" that ends it");
  }
  return QString();
}

// What browser_audit can look at. The extension knows the rules by name.
const QStringList &auditSections() {
  static const QStringList kSections{
      QStringLiteral("accessibility"), QStringLiteral("search"),
      QStringLiteral("practices"), QStringLiteral("issues")};
  return kSections;
}

const QStringList &auditLevels() {
  static const QStringList kLevels{QStringLiteral("AA"), QStringLiteral("AAA")};
  return kLevels;
}

// Validate browser_audit's choices.
QString applyAuditExtra(const QJsonObject &arguments) {
  static const QRegularExpression kRuleName(
      QStringLiteral("\\A[a-z][a-z0-9-]{1,63}\\z"));
  const QString only_key = QStringLiteral("only");
  const QString rule_key = QStringLiteral("rule");
  const QString level_key = QStringLiteral("level");
  if (arguments.contains(only_key) &&
      !auditSections().contains(arguments.value(only_key).toString())) {
    return QStringLiteral("browser_audit only must be one of: ") +
           auditSections().join(QStringLiteral(", "));
  }
  if (arguments.contains(level_key) &&
      !auditLevels().contains(arguments.value(level_key).toString())) {
    return QStringLiteral("browser_audit level must be \"AA\" or \"AAA\"");
  }
  if (arguments.contains(rule_key)) {
    if (!kRuleName.match(arguments.value(rule_key).toString()).hasMatch()) {
      return QStringLiteral(
          "browser_audit rule must be the name of a rule, as a report has it");
    }
    if (arguments.contains(only_key) || arguments.contains(level_key)) {
      return QStringLiteral("rule already says what to look at; leave out "
                            "only and level");
    }
  }
  return QString();
}

// Validate browser_group_tabs / browser_ungroup_tabs optional `tab_ids` array.
QString applyGroupTabIds(const QJsonObject &arguments, QJsonObject &command) {
  if (!arguments.contains(QStringLiteral("tab_ids"))) {
    return QString();
  }
  if (arguments.contains(QStringLiteral("tab_indices"))) {
    return QStringLiteral("Pass either tab_indices or tab_ids, not both");
  }
  const QJsonValue val = arguments.value(QStringLiteral("tab_ids"));
  if (!val.isArray()) {
    return QStringLiteral("tab_ids must be an array of positive integers");
  }
  const QJsonArray items = val.toArray();
  if (items.isEmpty() || items.size() > kMaxGroupTabIds) {
    return QStringLiteral("tab_ids must hold 1 to %1 tab ids")
        .arg(kMaxGroupTabIds);
  }
  QJsonArray resolved;
  for (const QJsonValue entry : items) {
    qint64 tab_id = 0;
    if (!tabIdFromJson(entry, &tab_id)) {
      return QStringLiteral("tab_ids must contain positive integer tab ids");
    }
    resolved.append(tab_id);
  }
  command.insert(QStringLiteral("tab_ids"), resolved);
  return QString();
}

// Validate browser_window actions ("new" | "focus" | "close" | "resize" |
// "state") and their geometry/state arguments.
QString applyWindowExtra(const QJsonObject &arguments) {
  const QString action =
      arguments.value(QStringLiteral("action")).toString().toLower();
  if (action != QLatin1String("new") && action != QLatin1String("focus") &&
      action != QLatin1String("close") && action != QLatin1String("resize") &&
      action != QLatin1String("state")) {
    return QStringLiteral(
        "browser_window action must be new, focus, close, resize, or state");
  }
  const bool has_bounds = arguments.contains(QStringLiteral("width")) ||
                          arguments.contains(QStringLiteral("height")) ||
                          arguments.contains(QStringLiteral("left")) ||
                          arguments.contains(QStringLiteral("top"));
  if (has_bounds && action != QLatin1String("resize") &&
      action != QLatin1String("new")) {
    return QStringLiteral(
        "width, height, left, and top are only for action resize or new");
  }
  if (action == QLatin1String("resize") && !has_bounds) {
    return QStringLiteral(
        "browser_window resize requires at least one of width, height, left, "
        "or top");
  }
  for (const QString &dim_key :
       {QStringLiteral("width"), QStringLiteral("height")}) {
    if (arguments.contains(dim_key)) {
      const int dim = arguments.value(dim_key).toInt(0);
      if (dim < kMinWindowDim ||
          dim > static_cast<int>(kMaxScreenshotCoordinate)) {
        return QStringLiteral("%1 must be between %2 and %3")
            .arg(dim_key)
            .arg(kMinWindowDim)
            .arg(static_cast<int>(kMaxScreenshotCoordinate));
      }
    }
  }
  for (const QString &pos_key :
       {QStringLiteral("left"), QStringLiteral("top")}) {
    if (arguments.contains(pos_key)) {
      const int pos = arguments.value(pos_key).toInt(0);
      if (pos < -kMaxWindowCoord || pos > kMaxWindowCoord) {
        return QStringLiteral("%1 must be between -%2 and %2")
            .arg(pos_key)
            .arg(kMaxWindowCoord);
      }
    }
  }
  if (arguments.contains(QStringLiteral("state"))) {
    if (action != QLatin1String("state")) {
      return QStringLiteral("state is only for action \"state\"");
    }
    const QString st = arguments.value(QStringLiteral("state")).toString();
    if (st != QLatin1String("normal") && st != QLatin1String("minimized") &&
        st != QLatin1String("maximized") && st != QLatin1String("fullscreen")) {
      return QStringLiteral(
          "state must be \"normal\", \"minimized\", \"maximized\", or "
          "\"fullscreen\"");
    }
  } else if (action == QLatin1String("state")) {
    return QStringLiteral(
        "browser_window state requires state (normal, minimized, maximized, "
        "or fullscreen)");
  }
  return QString();
}

QString applyToolExtras(const QString &tool, const QJsonObject &arguments,
                        const RefIndexMap &ref_index, QJsonObject &command) {
  // Multi-field form fill and optional profile selection come first because
  // they validate cross-tab/cross-frame bindings up front.
  if (tool == QLatin1String("browser_fill_form")) {
    return applyFillFormFields(arguments, ref_index, command);
  }
  if (takesProfile(tool)) {
    const QString profile = checkProfileArg(arguments);
    if (!profile.isEmpty()) {
      return profile;
    }
  }
  // Navigation and window lifecycle tools enforce safe http(s) URL schemes.
  if (tool == QLatin1String("browser_navigate")) {
    return navigationUrlError(arguments.value(QStringLiteral("url")).toString(),
                              tool, true);
  }
  if (tool == QLatin1String("browser_new_tab") ||
      tool == QLatin1String("browser_window")) {
    if (arguments.contains(QStringLiteral("url"))) {
      const QString url_err = navigationUrlError(
          arguments.value(QStringLiteral("url")).toString(), tool, false);
      if (!url_err.isEmpty()) {
        return url_err;
      }
    }
    if (tool == QLatin1String("browser_window")) {
      return applyWindowExtra(arguments);
    }
  }
  // Input, wait, emulation, print, tab-grouping, and screenshot validation.
  if (tool == QLatin1String("browser_type")) {
    return applyTypeExtra(arguments);
  }
  if (tool == QLatin1String("browser_press_key")) {
    return applyPressKeyExtra(arguments);
  }
  if (tool == QLatin1String("browser_scroll")) {
    return applyScrollExtra(arguments);
  }
  if (tool == QLatin1String("browser_wait_for")) {
    return applyWaitForExtra(arguments, command);
  }
  if (tool == QLatin1String("browser_box")) {
    return applyBoxExtra(arguments, command);
  }
  if (tool == QLatin1String("browser_emulate")) {
    return applyEmulateExtra(arguments, command);
  }
  if (tool == QLatin1String("browser_print")) {
    return applyPrintExtra(arguments, command);
  }
  if (tool == QLatin1String("browser_performance")) {
    return applyPerformanceExtra(arguments);
  }
  if (tool == QLatin1String("browser_audit")) {
    return applyAuditExtra(arguments);
  }
  if (tool == QLatin1String("browser_group_tabs") ||
      tool == QLatin1String("browser_ungroup_tabs")) {
    return applyGroupTabIds(arguments, command);
  }
  if (tool == QLatin1String("browser_hover")) {
    return applyHoverExtra(arguments);
  }
  if (tool == QLatin1String("browser_screenshot")) {
    return applyScreenshotExtra(arguments, command);
  }
  if (tool == QLatin1String("browser_record_start")) {
    const QString filename =
        arguments.value(QStringLiteral("filename")).toString().trimmed();
    return downloadFilenameError(filename,
                                 QStringLiteral("browser_record_start"));
  }
  // Snapshot, find, read, drag, select, file transfer, clipboard, and tab
  // selection rules.
  if (tool == QLatin1String("browser_find")) {
    FindQuery query;
    return findQueryFrom(arguments, &query);
  }
  if (tool == QLatin1String("browser_snapshot")) {
    OutlineOptions options;
    return outlineOptionsFrom(arguments, &options);
  }
  if (tool == QLatin1String("browser_read")) {
    if (arguments.contains(QStringLiteral("format"))) {
      const QString fmt = arguments.value(QStringLiteral("format")).toString();
      if (fmt != QLatin1String("text") && fmt != QLatin1String("html")) {
        return QStringLiteral(
            "browser_read format must be \"text\" or \"html\".");
      }
    }
    ReadRequest request;
    QString error = readRequestFrom(arguments, &request);
    if (error.isEmpty()) {
      // The page size always travels, so the extension pages the text in the
      // page rather than sending the whole of it.
      command.insert(QStringLiteral("offset"), request.offset);
      command.insert(QStringLiteral("max_chars"), request.max_chars);
    }
    return error;
  }
  if (tool == QLatin1String("browser_drag")) {
    return applyDragExtra(arguments, ref_index, command);
  }
  if (tool == QLatin1String("browser_select")) {
    return applySelectValues(arguments, command);
  }
  if (tool == QLatin1String("browser_download")) {
    return applyDownloadExtra(arguments);
  }
  if (tool == QLatin1String("browser_upload")) {
    return applyUploadPaths(arguments);
  }
  if (tool == QLatin1String("browser_clipboard")) {
    return applyClipboardArgs(arguments);
  }
  if (tool == QLatin1String("browser_route")) {
    return applyRouteArgs(arguments, command);
  }
  if (takesAgentName(tool)) {
    const QString agent = applyAgentName(arguments, command);
    if (!agent.isEmpty()) {
      return agent;
    }
  }
  if (tool == QLatin1String("browser_select_tab") ||
      tool == QLatin1String("browser_close_tab")) {
    return tabChoiceError(tool, arguments);
  }
  return QString();
}

// The set of argument keys a tool legitimately accepts: its scalar arg specs,
// the ref/to_ref endpoints, tab_id for a command that takes one, and
// browser_select's `values`. Mirrors the additionalProperties:false the schema
// advertises so a caller cannot smuggle an unmodeled key past this layer.
const QSet<QString> &allowedArgKeys(const QString &tool) {
  static const QHash<QString, QSet<QString>> kAllowedByTool = [] {
    QHash<QString, QSet<QString>> map;
    const auto &specs = commandSpecs();
    for (auto it = specs.cbegin(); it != specs.cend(); ++it) {
      const QString &name = it.key();
      const CmdSpec &spec = it.value();
      QSet<QString> allowed;
      if (spec.m_ref_mode != QLatin1String("none")) {
        allowed.insert(QStringLiteral("ref"));
      }
      if (acceptsTabId(spec.m_cmd)) {
        allowed.insert(tabIdArgSpec().m_key);
      }
      if (acceptsFrameId(spec.m_cmd)) {
        allowed.insert(frameIdArgSpec().m_key);
      }
      for (const ArgSpec &arg : spec.m_args) {
        allowed.insert(arg.m_key);
      }
      if (takesActionSnapshot(spec.m_cmd)) {
        allowed.insert(actionSnapshotArgSpec().m_key);
        allowed.insert(actionSnapshotFilterArgSpec().m_key);
      }
      if (name == QLatin1String("browser_fill_form")) {
        allowed.insert(QStringLiteral("fields"));
        allowed.insert(QStringLiteral("submit_ref"));
      }
      if (name == QLatin1String("browser_drag")) {
        allowed.insert(QStringLiteral("to_ref"));
      }
      if (name == QLatin1String("browser_select")) {
        allowed.insert(QStringLiteral("values"));
      }
      if (name == QLatin1String("browser_upload") ||
          name == QLatin1String("browser_clipboard")) {
        allowed.insert(QStringLiteral("paths"));
      }
      if (name == QLatin1String("browser_find")) {
        allowed.insert(QStringLiteral("queries"));
        allowed.insert(QStringLiteral("include"));
      }
      if (name == QLatin1String("browser_wait_for")) {
        allowed.insert(QStringLiteral("any"));
      }
      if (name == QLatin1String("browser_box")) {
        allowed.insert(QStringLiteral("computed_styles"));
      }
      if (name == QLatin1String("browser_route")) {
        allowed.insert(QStringLiteral("headers"));
      }
      if (name == QLatin1String("browser_emulate")) {
        allowed.insert(QStringLiteral("geolocation"));
      }
      if (name == QLatin1String("browser_group_tabs") ||
          name == QLatin1String("browser_ungroup_tabs")) {
        allowed.insert(QStringLiteral("tab_ids"));
      }
      if (takesAgentName(name)) {
        allowed.insert(QStringLiteral("agent"));
      }
      if (takesProfile(name)) {
        allowed.insert(QStringLiteral("profile"));
      }
      map.insert(name, allowed);
    }
    return map;
  }();
  static const QSet<QString> kEmpty;
  const auto it = kAllowedByTool.constFind(tool);
  return it != kAllowedByTool.constEnd() ? it.value() : kEmpty;
}

// Reject an argument object carrying any key the tool does not model. Fails
// closed rather than ignoring the extra: an unknown key is a malformed call
// (typo, wrong tool, injection attempt), not something to silently drop.
QString rejectUnknownArgs(const QString &tool, const QJsonObject &args) {
  const QSet<QString> &allowed = allowedArgKeys(tool);
  for (auto it = args.constBegin(); it != args.constEnd(); ++it) {
    if (!allowed.contains(it.key())) {
      return QStringLiteral("Unknown argument '%1' for %2").arg(it.key(), tool);
    }
  }
  return QString();
}

// -- Catalog -----------------------------------------------------------------

// Self-evident typed / enum / bounded schema helpers omitting redundant prose
// when the property name and type/enum/bounds already convey the full contract.
QJsonObject bareProperty(const QString &type) {
  return QJsonObject{{QStringLiteral("type"), type}};
}

QJsonObject bareChoiceProperty(const QStringList &choices) {
  return QJsonObject{
      {QStringLiteral("type"), QStringLiteral("string")},
      {QStringLiteral("enum"), QJsonArray::fromStringList(choices)}};
}

QJsonObject bareBoundedInteger(int minimum, int maximum) {
  return QJsonObject{{QStringLiteral("type"), QStringLiteral("integer")},
                     {QStringLiteral("minimum"), minimum},
                     {QStringLiteral("maximum"), maximum}};
}

QJsonObject stringProperty(const QString &description) {
  return QJsonObject{{QStringLiteral("type"), QStringLiteral("string")},
                     {QStringLiteral("description"), description}};
}

QJsonObject typedProperty(const QString &type, const QString &description) {
  return QJsonObject{{QStringLiteral("type"), type},
                     {QStringLiteral("description"), description}};
}

// An integer property with its bounds advertised, so a client that validates
// schemas refuses an out-of-range value before it is sent; the same bounds are
// enforced here whatever the client does.
QJsonObject boundedInteger(const QString &description, int minimum,
                           int maximum) {
  QJsonObject property = typedProperty(QStringLiteral("integer"), description);
  property.insert(QStringLiteral("minimum"), minimum);
  property.insert(QStringLiteral("maximum"), maximum);
  return property;
}

// A string property that takes one of a fixed set of values.
QJsonObject choiceProperty(const QString &description,
                           const QStringList &choices) {
  QJsonObject property = stringProperty(description);
  property.insert(QStringLiteral("enum"), QJsonArray::fromStringList(choices));
  return property;
}

// A tab_id property. The minimum is advertised as well as enforced
// (argSemanticError), so a client that validates schemas refuses a 0 before it
// is sent.
QJsonObject tabIdProperty(const QString &description) {
  QJsonObject property = typedProperty(QStringLiteral("integer"), description);
  property.insert(QStringLiteral("minimum"), 1);
  return property;
}

// The `agent` property on the tools that make a tab this session's. Length is
// advertised as well as enforced (applyAgentName); maxLength counts UTF-16
// units in some validators, which only ever makes them stricter than ours.
// The Chrome profile a call opens its tab or window in, or reads cookies and
// sets permissions in.
// Told in full once, where a tab is opened in one: a catalog is paid for by
// every session.
QJsonObject profileProperty(
    const QString &what = QStringLiteral("Profile, as in browser_new_tab.")) {
  QJsonObject property = stringProperty(what);
  property.insert(QStringLiteral("minLength"), 1);
  property.insert(QStringLiteral("maxLength"),
                  static_cast<int>(kMaxProfileArgChars));
  return property;
}

QJsonObject agentProperty() {
  QJsonObject property = stringProperty(QStringLiteral(
      "Agent name, e.g. \"research\"; its tabs share one tab group."));
  property.insert(QStringLiteral("minLength"), 1);
  property.insert(QStringLiteral("maxLength"),
                  static_cast<int>(kMaxAgentNameChars));
  return property;
}

QJsonObject bareTabIdProperty() {
  return QJsonObject{{QStringLiteral("type"), QStringLiteral("integer")},
                     {QStringLiteral("minimum"), 1}};
}

// Add tab_id to every tab-scoped tool's schema, from the command specs rather
// than by hand in thirty-odd schemas: a tool whose command acts on one tab
// gets it and no other tool does, by construction, and a new tab-scoped tool
// cannot ship without it. A tool that declares its own tab_id (select_tab and
// close_tab, where omitting it means something different) keeps that one.
QJsonArray withTabIdArguments(const QJsonArray &tools,
                              const QHash<QString, CmdSpec> &specs) {
  QJsonArray out;
  for (const QJsonValue value : tools) {
    QJsonObject tool = value.toObject();
    const auto spec =
        specs.constFind(tool.value(QStringLiteral("name")).toString());
    if (spec != specs.constEnd() && commandIsTabScoped(spec->m_cmd)) {
      QJsonObject schema = tool.value(QStringLiteral("inputSchema")).toObject();
      QJsonObject properties =
          schema.value(QStringLiteral("properties")).toObject();
      if (!properties.contains(QStringLiteral("tab_id"))) {
        properties.insert(QStringLiteral("tab_id"), bareTabIdProperty());
        schema.insert(QStringLiteral("properties"), properties);
        tool.insert(QStringLiteral("inputSchema"), schema);
      }
    }
    out.append(tool);
  }
  return out;
}

// The snapshot an action can return, offered on every tool whose command
// takes it (takesActionSnapshot), from one compact definition.
QJsonArray withActionSnapshotArguments(const QJsonArray &tools,
                                       const QHash<QString, CmdSpec> &specs) {
  QJsonArray out;
  for (const QJsonValue value : tools) {
    QJsonObject tool = value.toObject();
    const auto spec =
        specs.constFind(tool.value(QStringLiteral("name")).toString());
    if (spec != specs.constEnd() && takesActionSnapshot(spec->m_cmd)) {
      QJsonObject schema = tool.value(QStringLiteral("inputSchema")).toObject();
      QJsonObject properties =
          schema.value(QStringLiteral("properties")).toObject();
      properties.insert(actionSnapshotArgSpec().m_key,
                        bareProperty(QStringLiteral("boolean")));
      // "all" is what leaving it out means, so only the others are offered.
      const QStringList filters{QStringLiteral("changes"),
                                QStringLiteral("interactive"),
                                QStringLiteral("viewport")};
      properties.insert(
          actionSnapshotFilterArgSpec().m_key,
          spec.key() == QLatin1String("browser_click")
              ? choiceProperty(QStringLiteral("changes: only the lines that "
                                              "differ from your last look."),
                               filters)
              : bareChoiceProperty(filters));
      schema.insert(QStringLiteral("properties"), properties);
      tool.insert(QStringLiteral("inputSchema"), schema);
    }
    out.append(tool);
  }
  return out;
}

QJsonArray withFrameIdArguments(const QJsonArray &tools,
                                const QHash<QString, CmdSpec> &specs) {
  QJsonArray out;
  for (const QJsonValue value : tools) {
    QJsonObject tool = value.toObject();
    const QString name = tool.value(QStringLiteral("name")).toString();
    const auto spec = specs.constFind(name);
    if (spec != specs.constEnd() && acceptsFrameId(spec->m_cmd)) {
      QJsonObject schema = tool.value(QStringLiteral("inputSchema")).toObject();
      QJsonObject properties =
          schema.value(QStringLiteral("properties")).toObject();
      if (!properties.contains(frameIdArgSpec().m_key)) {
        properties.insert(frameIdArgSpec().m_key,
                          name == QLatin1String("browser_snapshot")
                              ? stringProperty(QStringLiteral(
                                    "Subframe/OOPIF id from browser_frames."))
                              : bareProperty(QStringLiteral("string")));
        schema.insert(QStringLiteral("properties"), properties);
        tool.insert(QStringLiteral("inputSchema"), schema);
      }
    }
    out.append(tool);
  }
  return out;
}

// The tools that take `target`, an element described in words, in place of a
// ref. browser_drag takes two; browser_fill_form's are in its own schema.
bool takesTarget(const QString &tool) {
  static const QSet<QString> kTools{
      QStringLiteral("browser_box"),
      QStringLiteral("browser_click"),
      QStringLiteral("browser_clipboard"),
      QStringLiteral("browser_drag"),
      QStringLiteral("browser_focus"),
      QStringLiteral("browser_get_attribute"),
      QStringLiteral("browser_get_value"),
      QStringLiteral("browser_hover"),
      QStringLiteral("browser_js_click"),
      QStringLiteral("browser_media"),
      QStringLiteral("browser_reveal"),
      QStringLiteral("browser_scroll"),
      QStringLiteral("browser_select"),
      QStringLiteral("browser_set_value"),
      QStringLiteral("browser_type"),
      QStringLiteral("browser_upload"),
  };
  return kTools.contains(tool);
}

// Offer `target` beside `ref`, and stop requiring the ref: one of the two is
// needed, which the server says itself, since a schema's anyOf is refused by
// some clients. The words that explain it are on browser_click alone.
QJsonArray withTargetArguments(const QJsonArray &tools) {
  QJsonArray out;
  for (const QJsonValue value : tools) {
    QJsonObject tool = value.toObject();
    const QString name = tool.value(QStringLiteral("name")).toString();
    if (takesTarget(name)) {
      QJsonObject schema = tool.value(QStringLiteral("inputSchema")).toObject();
      QJsonObject properties =
          schema.value(QStringLiteral("properties")).toObject();
      properties.insert(QStringLiteral("target"),
                        name == QLatin1String("browser_click")
                            ? stringProperty(QStringLiteral(
                                  "Instead of ref: words naming one element, "
                                  "e.g. \"Save button\"."))
                            : bareProperty(QStringLiteral("string")));
      if (name == QLatin1String("browser_drag")) {
        properties.insert(QStringLiteral("to_target"),
                          bareProperty(QStringLiteral("string")));
      }
      schema.insert(QStringLiteral("properties"), properties);
      QJsonArray required;
      for (const QJsonValue key :
           schema.value(QStringLiteral("required")).toArray()) {
        if (key.toString() != QLatin1String("ref")) {
          required.append(key);
        }
      }
      if (required.isEmpty()) {
        schema.remove(QStringLiteral("required"));
      } else {
        schema.insert(QStringLiteral("required"), required);
      }
      tool.insert(QStringLiteral("inputSchema"), schema);
    }
    out.append(tool);
  }
  return out;
}

QJsonObject toolSchema(const QJsonObject &properties,
                       const QJsonArray &required) {
  QJsonObject schema{{QStringLiteral("type"), QStringLiteral("object")},
                     {QStringLiteral("properties"), properties},
                     {QStringLiteral("additionalProperties"), false}};
  if (!required.isEmpty()) {
    schema.insert(QStringLiteral("required"), required);
  }
  return schema;
}

QJsonObject toolEntry(const QString &name, const QString &description,
                      const QJsonObject &schema) {
  return QJsonObject{{QStringLiteral("name"), name},
                     {QStringLiteral("description"), description},
                     {QStringLiteral("inputSchema"), schema}};
}

// Register navigation, snapshot/search, history, reading, and screenshot tool
// schemas for the MCP tools/list catalog.
void appendNavTools(QJsonArray &tools) {
  // Primary page navigation with configurable load readiness (load/DCL/commit).
  tools.append(toolEntry(
      QStringLiteral("browser_navigate"),
      QStringLiteral("Navigate tab to an http(s) URL (bare host -> https)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("url"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("wait_until"),
               choiceProperty(QStringLiteral("Default \"load\"."),
                              {QStringLiteral("load"),
                               QStringLiteral("domcontentloaded"),
                               QStringLiteral("commit")})}},
          QJsonArray{QStringLiteral("url")})));
  // Accessibility outline capture with subtree, depth, filter, and diff modes.
  tools.append(toolEntry(
      QStringLiteral("browser_snapshot"),
      QStringLiteral(
          "Capture page element outline with [ref]s for element tools. Prefer "
          "browser_find to locate a single element."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"),
               stringProperty(QStringLiteral("Subtree root ref."))},
              {QStringLiteral("depth"),
               boundedInteger(QStringLiteral("Max depth below root."), 0,
                              kMaxOutlineDepth)},
              {QStringLiteral("filter"),
               bareChoiceProperty({QStringLiteral("all"),
                                   QStringLiteral("changes"),
                                   QStringLiteral("interactive"),
                                   QStringLiteral("viewport")})},
              {QStringLiteral("max_chars"),
               boundedInteger(QStringLiteral("Char cap (default 30000)."),
                              kMinOutlineChars, kMaxOutlineChars)},
              {QStringLiteral("if_changed"),
               typedProperty(
                   QStringLiteral("boolean"),
                   QStringLiteral("Short unchanged reply or mark new refs "
                                  "with *."))}},
          {})));
  // Single-capture text, natural-phrase, multi-query, or regex search.
  tools.append(toolEntry(
      QStringLiteral("browser_find"),
      QStringLiteral("Find elements by text, query, queries (up to 10 in one "
                     "capture), or regex; returns lines with refs."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("text"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("query"),
               stringProperty(QStringLiteral(
                   "Natural phrase, e.g. \"Send message button\"."))},
              {QStringLiteral("queries"),
               QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                           {QStringLiteral("items"),
                            bareProperty(QStringLiteral("string"))},
                           {QStringLiteral("minItems"), 1},
                           {QStringLiteral("maxItems"),
                            static_cast<int>(kMaxFindQueries)}}},
              {QStringLiteral("regex"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("role"),
               stringProperty(QStringLiteral("ARIA role filter."))},
              {QStringLiteral("max_results"),
               bareBoundedInteger(1, kMaxFindResults)},
              {QStringLiteral("include"),
               QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                           {QStringLiteral("items"),
                            bareChoiceProperty({QStringLiteral("href")})}}}},
          {})));
  // History traversal and reload tools share the active tab context.
  tools.append(toolEntry(QStringLiteral("browser_back"),
                         QStringLiteral("Go back one entry in tab history."),
                         toolSchema({}, {})));
  tools.append(toolEntry(QStringLiteral("browser_forward"),
                         QStringLiteral("Go forward one entry in tab history."),
                         toolSchema({}, {})));
  tools.append(toolEntry(
      QStringLiteral("browser_reload"), QStringLiteral("Reload tab."),
      toolSchema(
          QJsonObject{{QStringLiteral("ignore_cache"),
                       bareProperty(QStringLiteral("boolean"))},
                      {QStringLiteral("wait_until"),
                       bareChoiceProperty({QStringLiteral("load"),
                                           QStringLiteral("domcontentloaded"),
                                           QStringLiteral("commit")})}},
          {})));
  // Paged text/HTML extraction scoped to page, main region, selector, or ref.
  tools.append(toolEntry(
      QStringLiteral("browser_read"),
      QStringLiteral(
          "Read page text (default) or html in 30k-char pages (continue via "
          "offset=next_offset)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("format"),
               bareChoiceProperty(
                   {QStringLiteral("text"), QStringLiteral("html")})},
              {QStringLiteral("max_chars"),
               bareBoundedInteger(1, static_cast<int>(kMaxReadChars))},
              {QStringLiteral("offset"),
               bareBoundedInteger(0, std::numeric_limits<int>::max())},
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("selector"),
               stringProperty(QStringLiteral(
                   "CSS selector (first visible match; all:true for all)."))},
              {QStringLiteral("all"), bareProperty(QStringLiteral("boolean"))},
              {QStringLiteral("mode"),
               bareChoiceProperty({QStringLiteral("main")})}},
          {})));
  // Visual capture with viewport sizing, zoom crops, and opt-in JPEG/WebP.
  tools.append(toolEntry(
      QStringLiteral("browser_screenshot"),
      QStringLiteral(
          "Screenshot tab at 1px/CSS px (max 1568px). Zoom with ref or "
          "x/y/width/height; purpose \"presentation\" saves full-res PNG to "
          "file."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("full_page"),
               bareProperty(QStringLiteral("boolean"))},
              {QStringLiteral("include_control_overlay"),
               typedProperty(QStringLiteral("boolean"),
                             QStringLiteral("Keep control frame/cursor."))},
              {QStringLiteral("ref"),
               stringProperty(QStringLiteral("Zoom to element ref."))},
              {QStringLiteral("purpose"),
               bareChoiceProperty(
                   {QStringLiteral("view"), QStringLiteral("presentation")})},
              {QStringLiteral("format"),
               bareChoiceProperty({QStringLiteral("png"),
                                   QStringLiteral("jpeg"),
                                   QStringLiteral("webp")})},
              {QStringLiteral("quality"), bareBoundedInteger(1, 100)},
              {QStringLiteral("filename"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("x"), bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("y"), bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("width"),
               bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("height"),
               bareProperty(QStringLiteral("integer"))}},
          {})));
}

// Register primary DOM-ref input actions: click, type, key chords, scroll,
// and JS dialog arming.
void appendActionTools(QJsonArray &tools) {
  // Browser-level pointer click on a ref with optional button/count/modifiers.
  tools.append(toolEntry(
      QStringLiteral("browser_click"),
      QStringLiteral("Click element [ref] at browser level (user mouse "
                     "untouched)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("button"),
               bareChoiceProperty({QStringLiteral("left"),
                                   QStringLiteral("right"),
                                   QStringLiteral("middle")})},
              {QStringLiteral("click_count"), bareBoundedInteger(1, 3)},
              {QStringLiteral("modifiers"),
               stringProperty(QStringLiteral("e.g. \"Control+Shift\"."))}},
          QJsonArray{QStringLiteral("ref")})));
  // Text input with optional pre-clear, per-keystroke cadence, and Enter.
  tools.append(toolEntry(
      QStringLiteral("browser_type"),
      QStringLiteral("Type text into element [ref]."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("text"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("clear"),
               typedProperty(QStringLiteral("boolean"),
                             QStringLiteral("Clear existing text first."))},
              {QStringLiteral("submit"),
               typedProperty(QStringLiteral("boolean"),
                             QStringLiteral("Press Enter after typing."))},
              {QStringLiteral("keystroke"),
               bareProperty(QStringLiteral("boolean"))},
              {QStringLiteral("delay_ms"),
               bareBoundedInteger(0, kMaxTypeDelayMs)}},
          QJsonArray{QStringLiteral("text"), QStringLiteral("ref")})));
  // Named keys, F1-F12, key down/up holds, and platform chords.
  tools.append(toolEntry(
      QStringLiteral("browser_press_key"),
      QStringLiteral("Press or hold a key or chord, e.g. \"Enter\", \"F5\", "
                     "\"Shift+Tab\", \"ControlOrMeta+A\" (Meta on macOS)."),
      toolSchema(QJsonObject{{QStringLiteral("keys"),
                              bareProperty(QStringLiteral("string"))},
                             {QStringLiteral("state"),
                              bareChoiceProperty({QStringLiteral("press"),
                                                  QStringLiteral("down"),
                                                  QStringLiteral("up")})}},
                 QJsonArray{QStringLiteral("keys")})));
  // Smooth page/container scrolling (vertical/horizontal) or jump to edge.
  tools.append(toolEntry(
      QStringLiteral("browser_scroll"),
      QStringLiteral(
          "Scroll page or element [ref] in direction or jump to edge; reports "
          "scrolled px, hit target, and room."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("direction"),
               bareChoiceProperty({QStringLiteral("up"), QStringLiteral("down"),
                                   QStringLiteral("left"),
                                   QStringLiteral("right")})},
              {QStringLiteral("amount"),
               typedProperty(QStringLiteral("integer"),
                             QStringLiteral("Pixels."))},
              {QStringLiteral("to"),
               bareChoiceProperty(
                   {QStringLiteral("top"), QStringLiteral("bottom"),
                    QStringLiteral("left"), QStringLiteral("right")})}},
          {})));
  // One-shot dialog arming for the next JS confirm()/prompt() on the tab.
  tools.append(toolEntry(
      QStringLiteral("browser_dialog"),
      QStringLiteral(
          "Pre-arm action for the NEXT JS dialog (alert auto-accepts; "
          "confirm/prompt auto-dismiss unless armed \"accept\") and report "
          "last dialog."),
      toolSchema(QJsonObject{{QStringLiteral("action"),
                              bareChoiceProperty({QStringLiteral("accept"),
                                                  QStringLiteral("dismiss")})},
                             {QStringLiteral("text"),
                              stringProperty(QStringLiteral(
                                  "Prompt text when accepting."))}},
                 {})));
}

// Register coordinate click, hover, and drag pointer tools.
void appendPointerTools(QJsonArray &tools) {
  // Coordinate click for canvas/image-map targets without DOM refs.
  tools.append(toolEntry(
      QStringLiteral("browser_click_at"),
      QStringLiteral("Click screenshot pixel (x,y) for ref-less targets "
                     "(canvas/image maps); prefer browser_click."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("x"), bareProperty(QStringLiteral("number"))},
              {QStringLiteral("y"), bareProperty(QStringLiteral("number"))},
              {QStringLiteral("button"),
               bareChoiceProperty({QStringLiteral("left"),
                                   QStringLiteral("right"),
                                   QStringLiteral("middle")})},
              {QStringLiteral("click_count"), bareBoundedInteger(1, 3)},
              {QStringLiteral("modifiers"),
               stringProperty(QStringLiteral("e.g. \"Control+Shift\"."))}},
          QJsonArray{QStringLiteral("x"), QStringLiteral("y")})));
  // Pointer hover by ref or screenshot coordinates with optional dwell.
  tools.append(toolEntry(
      QStringLiteral("browser_hover"),
      QStringLiteral(
          "Hover element [ref] or screenshot (x,y) (give one, not both) to "
          "reveal menus/tooltips."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("x"), bareProperty(QStringLiteral("number"))},
              {QStringLiteral("y"), bareProperty(QStringLiteral("number"))},
              {QStringLiteral("duration_ms"),
               bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("modifiers"),
               stringProperty(QStringLiteral("e.g. \"Control+Shift\"."))}},
          {})));
  // Interpolated pointer drag between refs or screenshot coordinates.
  tools.append(toolEntry(
      QStringLiteral("browser_drag"),
      QStringLiteral("Drag from [ref] or from_x/from_y to to_ref or to_x/to_y "
                     "(screenshot pixels)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("to_ref"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("from_x"),
               bareProperty(QStringLiteral("number"))},
              {QStringLiteral("from_y"),
               bareProperty(QStringLiteral("number"))},
              {QStringLiteral("to_x"), bareProperty(QStringLiteral("number"))},
              {QStringLiteral("to_y"), bareProperty(QStringLiteral("number"))},
              {QStringLiteral("steps"),
               bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("hold_ms"),
               bareProperty(QStringLiteral("integer"))}},
          {})));
}

void appendFillFormTool(QJsonArray &tools) {
  const QJsonObject field{
      {QStringLiteral("type"), QStringLiteral("object")},
      {QStringLiteral("properties"),
       QJsonObject{
           {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
           {QStringLiteral("target"), bareProperty(QStringLiteral("string"))},
           {QStringLiteral("value"),
            stringProperty(
                QStringLiteral("Text, option text, or \"true\"/\"false\"."))}}},
      {QStringLiteral("required"), QJsonArray{QStringLiteral("value")}},
      {QStringLiteral("additionalProperties"), false}};
  tools.append(toolEntry(
      QStringLiteral("browser_fill_form"),
      QStringLiteral(
          "Fill text, select, checkbox and radio fields, each by ref or "
          "target (its label), in one call; optionally submit."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("fields"),
               QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                           {QStringLiteral("items"), field},
                           {QStringLiteral("minItems"), 1},
                           {QStringLiteral("maxItems"),
                            static_cast<int>(kMaxFormFields)}}},
              {QStringLiteral("submit"),
               typedProperty(QStringLiteral("boolean"),
                             QStringLiteral("Enter after last field."))},
              {QStringLiteral("submit_ref"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("submit_target"),
               bareProperty(QStringLiteral("string"))}},
          QJsonArray{QStringLiteral("fields")})));
}

// Register form control, upload, media playback, and isolated clipboard tools.
void appendFormControlTools(QJsonArray &tools) {
  appendFillFormTool(tools);
  // Single and multi-select option picking by value, label, or index.
  tools.append(toolEntry(
      QStringLiteral("browser_select"),
      QStringLiteral("Select option(s) in <select> [ref] by value, label, "
                     "index, or values (give one)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("value"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("label"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("index"),
               bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("values"),
               QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                           {QStringLiteral("items"),
                            bareProperty(QStringLiteral("string"))}}}},
          QJsonArray{QStringLiteral("ref")})));
  // Local file upload routed directly to an input ref or caught chooser.
  tools.append(toolEntry(
      QStringLiteral("browser_upload"),
      QStringLiteral(
          "Attach local files (absolute paths) to a file input [ref], or "
          "without ref to the intercepted file chooser."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("paths"),
               QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                           {QStringLiteral("items"),
                            bareProperty(QStringLiteral("string"))}}}},
          QJsonArray{QStringLiteral("paths")})));
  // Direct value/checked assignment for non-text controls (sliders, dates).
  tools.append(toolEntry(
      QStringLiteral("browser_set_value"),
      QStringLiteral(
          "Set value/checked on range, date, color, checkbox, radio, or "
          "custom control [ref]. Text inputs: browser_type."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("value"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("checked"),
               bareProperty(QStringLiteral("boolean"))}},
          QJsonArray{QStringLiteral("ref")})));
  // Audio/video element playback and volume/seek controls.
  tools.append(toolEntry(
      QStringLiteral("browser_media"),
      QStringLiteral(
          "Control <audio>/<video> [ref] playback and return state."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("action"),
               bareChoiceProperty(
                   {QStringLiteral("play"), QStringLiteral("pause"),
                    QStringLiteral("mute"), QStringLiteral("unmute"),
                    QStringLiteral("seek"), QStringLiteral("volume"),
                    QStringLiteral("rate")})},
              {QStringLiteral("value"),
               stringProperty(
                   QStringLiteral("Seconds (seek), 0..1 (volume), or rate."))}},
          QJsonArray{QStringLiteral("ref"), QStringLiteral("action")})));
  // Per-agent isolated clipboard that never reads or mutates the OS clipboard.
  tools.append(toolEntry(
      QStringLiteral("browser_clipboard"),
      QStringLiteral(
          "Agent-isolated clipboard (never touches OS clipboard): stage "
          "text/HTML/files or copy/cut/paste in tab."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("action"),
               bareChoiceProperty(
                   {QStringLiteral("write"), QStringLiteral("read"),
                    QStringLiteral("clear"), QStringLiteral("copy"),
                    QStringLiteral("cut"), QStringLiteral("paste")})},
              {QStringLiteral("text"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("html"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("paths"),
               QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                           {QStringLiteral("items"),
                            bareProperty(QStringLiteral("string"))}}},
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("plain"),
               typedProperty(QStringLiteral("boolean"),
                             QStringLiteral("paste: plain text only."))},
              {QStringLiteral("include_image"),
               bareProperty(QStringLiteral("boolean"))}},
          QJsonArray{QStringLiteral("action")})));
}

// Register tab lifecycle, console/network diagnostics, and tab-group tools.
void appendTabTools(QJsonArray &tools) {
  // Read-only tab listing and buffered console/network diagnostics.
  tools.append(toolEntry(
      QStringLiteral("browser_tabs"),
      QStringLiteral("List tabs with tab_id, index, profile, title, and URL."),
      toolSchema(QJsonObject{{QStringLiteral("all_windows"),
                              bareProperty(QStringLiteral("boolean"))},
                             {QStringLiteral("agent"),
                              bareProperty(QStringLiteral("string"))}},
                 {})));
  tools.append(toolEntry(
      QStringLiteral("browser_console"),
      QStringLiteral(
          "Read buffered page console logs, exceptions, and browser errors."),
      toolSchema(
          QJsonObject{{QStringLiteral("level"),
                       bareChoiceProperty(
                           {QStringLiteral("error"), QStringLiteral("warning"),
                            QStringLiteral("info"), QStringLiteral("log"),
                            QStringLiteral("debug")})},
                      {QStringLiteral("source"),
                       bareChoiceProperty({QStringLiteral("console"),
                                           QStringLiteral("exception"),
                                           QStringLiteral("browser")})},
                      {QStringLiteral("text"),
                       stringProperty(QStringLiteral("Substring filter."))},
                      {QStringLiteral("limit"),
                       typedProperty(QStringLiteral("integer"),
                                     QStringLiteral("Default 50."))},
                      {QStringLiteral("all_history"),
                       bareProperty(QStringLiteral("boolean"))},
                      {QStringLiteral("clear"),
                       bareProperty(QStringLiteral("boolean"))}},
          {})));
  tools.append(toolEntry(
      QStringLiteral("browser_network"),
      QStringLiteral(
          "Read buffered page requests (status, timing, errors) and in_flight "
          "count."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("failed_only"),
               typedProperty(QStringLiteral("boolean"),
                             QStringLiteral("Only failures / status >= 400."))},
              {QStringLiteral("url_contains"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("resource_type"),
               stringProperty(
                   QStringLiteral("e.g. fetch, xhr, document, script."))},
              {QStringLiteral("method"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("request_id"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("limit"),
               typedProperty(QStringLiteral("integer"),
                             QStringLiteral("Default 50."))},
              {QStringLiteral("clear"),
               bareProperty(QStringLiteral("boolean"))}},
          {})));
  // Session tab targeting, background tab creation, closing, and release.
  tools.append(toolEntry(
      QStringLiteral("browser_select_tab"),
      QStringLiteral(
          "Bind session to an existing tab by tab_id or browser_tabs index "
          "(give one; stays in background)."),
      toolSchema(QJsonObject{{QStringLiteral("index"),
                              bareProperty(QStringLiteral("integer"))},
                             {QStringLiteral("tab_id"),
                              tabIdProperty(QStringLiteral("Chrome tab id."))},
                             {QStringLiteral("agent"), agentProperty()}},
                 {})));
  tools.append(toolEntry(
      QStringLiteral("browser_new_tab"),
      QStringLiteral("Open a background tab; later calls take its tab_id."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("url"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("wait_until"),
               choiceProperty(QStringLiteral("Default \"load\"."),
                              {QStringLiteral("load"),
                               QStringLiteral("domcontentloaded"),
                               QStringLiteral("commit")})},
              {QStringLiteral("agent"), agentProperty()},
              {QStringLiteral("profile"),
               profileProperty(
                   QStringLiteral("Chrome profile name/email (default: last "
                                  "used); \"clean\": a separate empty browser, "
                                  "deleted on release; \"saved:<name>\": one "
                                  "that keeps its sign-ins."))}},
          {})));
  tools.append(toolEntry(
      QStringLiteral("browser_close_tab"),
      QStringLiteral(
          "Close tab by tab_id or browser_tabs index (or current tab if "
          "omitted)."),
      toolSchema(QJsonObject{{QStringLiteral("index"),
                              bareProperty(QStringLiteral("integer"))},
                             {QStringLiteral("tab_id"),
                              tabIdProperty(
                                  QStringLiteral("Chrome tab id to close."))}},
                 {})));
  // Hand borrowed tabs back and close session-opened tabs when work finishes.
  tools.append(toolEntry(
      QStringLiteral("browser_release"),
      QStringLiteral(
          "Call when your task is done: closes opened tabs, hands borrowed "
          "tabs back (never closed). All, or those of tab_id or agent."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("tab_id"),
               tabIdProperty(
                   QStringLiteral("This tab (and popups it opened)."))},
              {QStringLiteral("agent"),
               stringProperty(QStringLiteral("All tabs of this agent."))},
              {QStringLiteral("keep_open"),
               typedProperty(
                   QStringLiteral("boolean"),
                   QStringLiteral("Keep opened tabs open for user."))},
              {QStringLiteral("delete_saved"),
               stringProperty(QStringLiteral(
                   "Instead: delete this \"saved:<name>\" browser."))}},
          {})));
  // Tab-group organization helpers for user-visible tab grouping.
  const QJsonObject tab_ids_prop{
      {QStringLiteral("type"), QStringLiteral("array")},
      {QStringLiteral("items"), bareTabIdProperty()},
      {QStringLiteral("minItems"), 1},
      {QStringLiteral("maxItems"), static_cast<int>(kMaxGroupTabIds)}};
  tools.append(toolEntry(
      QStringLiteral("browser_group_tabs"),
      QStringLiteral("Group tabs into a named/colored Chrome tab group."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("tab_indices"),
               stringProperty(QStringLiteral(
                   "Comma-separated indices (default active)."))},
              {QStringLiteral("tab_ids"), tab_ids_prop},
              {QStringLiteral("title"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("color"),
               bareChoiceProperty(
                   {QStringLiteral("grey"), QStringLiteral("blue"),
                    QStringLiteral("red"), QStringLiteral("yellow"),
                    QStringLiteral("green"), QStringLiteral("pink"),
                    QStringLiteral("purple"), QStringLiteral("cyan"),
                    QStringLiteral("orange")})}},
          {})));
  tools.append(toolEntry(
      QStringLiteral("browser_ungroup_tabs"),
      QStringLiteral("Remove tabs from their Chrome tab group."),
      toolSchema(
          QJsonObject{{QStringLiteral("tab_indices"),
                       stringProperty(QStringLiteral(
                           "Comma-separated indices (default active)."))},
                      {QStringLiteral("tab_ids"), tab_ids_prop}},
          {})));
}

void appendWaitForTool(QJsonArray &tools) {
  const QJsonObject cond_props{
      {QStringLiteral("text"), bareProperty(QStringLiteral("string"))},
      {QStringLiteral("case_sensitive"),
       bareProperty(QStringLiteral("boolean"))},
      {QStringLiteral("exclude_editable"),
       bareProperty(QStringLiteral("boolean"))},
      {QStringLiteral("url_contains"), bareProperty(QStringLiteral("string"))},
      {QStringLiteral("url_regex"), bareProperty(QStringLiteral("string"))},
      {QStringLiteral("selector"), bareProperty(QStringLiteral("string"))},
      {QStringLiteral("visible"), bareProperty(QStringLiteral("boolean"))},
      {QStringLiteral("response_url"), bareProperty(QStringLiteral("string"))},
      {QStringLiteral("response_status"), bareBoundedInteger(100, 599)},
      {QStringLiteral("network_idle"), bareProperty(QStringLiteral("boolean"))},
      {QStringLiteral("idle_ms"), bareProperty(QStringLiteral("integer"))},
      {QStringLiteral("absent"), bareProperty(QStringLiteral("boolean"))}};
  QJsonObject props = cond_props;
  props.insert(
      QStringLiteral("any"),
      QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                  {QStringLiteral("items"), toolSchema(cond_props, {})},
                  {QStringLiteral("minItems"), 1},
                  {QStringLiteral("maxItems"),
                   static_cast<int>(kMaxWaitAnyConditions)}});
  props.insert(QStringLiteral("timeout_ms"),
               typedProperty(QStringLiteral("integer"),
                             QStringLiteral("Default 8000, max 120000.")));
  tools.append(toolEntry(
      QStringLiteral("browser_wait_for"),
      QStringLiteral(
          "Wait for text, url_contains, url_regex, selector (+visible/+text), "
          "response_url, network_idle, or any([...]). Prefer text/selector "
          "over network_idle."),
      toolSchema(props, {})));
}

void appendInspectionTools(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_frames"),
      QStringLiteral("List main, same-origin, and cross-origin OOPIF frames "
                     "(frame_id, url, origin, cross_origin, oopif)."),
      toolSchema(QJsonObject{{QStringLiteral("full_urls"),
                              typedProperty(
                                  QStringLiteral("boolean"),
                                  QStringLiteral("Return untruncated URLs."))}},
                 {})));
  tools.append(toolEntry(
      QStringLiteral("browser_get_value"),
      QStringLiteral("Read control [ref] value, checked, selected, disabled."),
      toolSchema(QJsonObject{{QStringLiteral("ref"),
                              bareProperty(QStringLiteral("string"))}},
                 QJsonArray{QStringLiteral("ref")})));
  tools.append(toolEntry(
      QStringLiteral("browser_get_attribute"),
      QStringLiteral(
          "Read one or all attributes (plus validationMessage, validity, "
          "visibility, pointer-events) on [ref]."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("name"), stringProperty(QStringLiteral(
                                           "Attribute name (omit for all)."))}},
          QJsonArray{QStringLiteral("ref")})));
  tools.append(toolEntry(
      QStringLiteral("browser_box"),
      QStringLiteral(
          "Read [ref] CSS box, screenshot_center, visibility, occlusion, and "
          "optional computed_styles."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("ref"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("computed_styles"),
               QJsonObject{{QStringLiteral("type"), QStringLiteral("array")},
                           {QStringLiteral("items"),
                            bareProperty(QStringLiteral("string"))},
                           {QStringLiteral("minItems"), 1},
                           {QStringLiteral("maxItems"),
                            static_cast<int>(kMaxComputedStyles)}}}},
          QJsonArray{QStringLiteral("ref")})));
  tools.append(toolEntry(
      QStringLiteral("browser_focus"),
      QStringLiteral("Focus element [ref] without clicking."),
      toolSchema(QJsonObject{{QStringLiteral("ref"),
                              bareProperty(QStringLiteral("string"))}},
                 QJsonArray{QStringLiteral("ref")})));
  tools.append(toolEntry(
      QStringLiteral("browser_reveal"),
      QStringLiteral("Scroll element [ref] into view."),
      toolSchema(QJsonObject{{QStringLiteral("ref"),
                              bareProperty(QStringLiteral("string"))}},
                 QJsonArray{QStringLiteral("ref")})));
}

void appendWindowTools(QJsonArray &tools) {
  tools.append(
      toolEntry(QStringLiteral("browser_windows"),
                QStringLiteral(
                    "List open browser windows (window_id, state, tab_count)."),
                toolSchema({}, {})));
  tools.append(toolEntry(
      QStringLiteral("browser_window"),
      QStringLiteral(
          "Open, bind (focus), resize, set state, or close a Chrome window "
          "(prefer browser_new_tab)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("action"),
               bareChoiceProperty(
                   {QStringLiteral("new"), QStringLiteral("focus"),
                    QStringLiteral("close"), QStringLiteral("resize"),
                    QStringLiteral("state")})},
              {QStringLiteral("window_id"),
               bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("url"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("width"),
               bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("height"),
               bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("left"), bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("top"), bareProperty(QStringLiteral("integer"))},
              {QStringLiteral("state"),
               bareChoiceProperty({QStringLiteral("normal"),
                                   QStringLiteral("minimized"),
                                   QStringLiteral("maximized"),
                                   QStringLiteral("fullscreen")})},
              {QStringLiteral("profile"), profileProperty()}},
          QJsonArray{QStringLiteral("action")})));
}

void appendInfraTools(QJsonArray &tools) {
  const QJsonObject geo_schema = toolSchema(
      QJsonObject{
          {QStringLiteral("latitude"), bareProperty(QStringLiteral("number"))},
          {QStringLiteral("longitude"), bareProperty(QStringLiteral("number"))},
          {QStringLiteral("accuracy"), bareProperty(QStringLiteral("number"))}},
      QJsonArray{QStringLiteral("latitude"), QStringLiteral("longitude")});
  tools.append(toolEntry(
      QStringLiteral("browser_emulate"),
      QStringLiteral(
          "Emulate viewport, DPR, mobile, touch, UA, media/scheme, geo, "
          "tz/locale, network, or CPU on tab (reset:true restores)."),
      toolSchema(
          QJsonObject{{QStringLiteral("width"),
                       bareProperty(QStringLiteral("integer"))},
                      {QStringLiteral("height"),
                       bareProperty(QStringLiteral("integer"))},
                      {QStringLiteral("device_scale_factor"),
                       bareProperty(QStringLiteral("number"))},
                      {QStringLiteral("mobile"),
                       bareProperty(QStringLiteral("boolean"))},
                      {QStringLiteral("user_agent"),
                       bareProperty(QStringLiteral("string"))},
                      {QStringLiteral("touch"),
                       bareProperty(QStringLiteral("boolean"))},
                      {QStringLiteral("color_scheme"),
                       bareChoiceProperty({QStringLiteral("light"),
                                           QStringLiteral("dark"),
                                           QStringLiteral("no-preference")})},
                      {QStringLiteral("reduced_motion"),
                       bareChoiceProperty({QStringLiteral("reduce"),
                                           QStringLiteral("no-preference")})},
                      {QStringLiteral("media"),
                       bareChoiceProperty({QStringLiteral("screen"),
                                           QStringLiteral("print"),
                                           QStringLiteral("")})},
                      {QStringLiteral("geolocation"), geo_schema},
                      {QStringLiteral("timezone_id"),
                       bareProperty(QStringLiteral("string"))},
                      {QStringLiteral("locale"),
                       bareProperty(QStringLiteral("string"))},
                      {QStringLiteral("offline"),
                       bareProperty(QStringLiteral("boolean"))},
                      {QStringLiteral("network_preset"),
                       bareChoiceProperty(
                           {QStringLiteral("none"), QStringLiteral("offline"),
                            QStringLiteral("slow_3g"),
                            QStringLiteral("fast_3g"), QStringLiteral("4g")})},
                      {QStringLiteral("cpu_throttle"),
                       bareProperty(QStringLiteral("number"))},
                      {QStringLiteral("reset"),
                       bareProperty(QStringLiteral("boolean"))}},
          {})));
}

void appendPrintTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_print"),
      QStringLiteral(
          "Save tab as PDF to Downloads/ChromeControlMCP and return its path."),
      toolSchema(QJsonObject{{QStringLiteral("landscape"),
                              bareProperty(QStringLiteral("boolean"))},
                             {QStringLiteral("scale"),
                              bareProperty(QStringLiteral("number"))},
                             {QStringLiteral("paper_width"),
                              bareProperty(QStringLiteral("number"))},
                             {QStringLiteral("paper_height"),
                              bareProperty(QStringLiteral("number"))},
                             {QStringLiteral("margin_top"),
                              bareProperty(QStringLiteral("number"))},
                             {QStringLiteral("margin_bottom"),
                              bareProperty(QStringLiteral("number"))},
                             {QStringLiteral("margin_left"),
                              bareProperty(QStringLiteral("number"))},
                             {QStringLiteral("margin_right"),
                              bareProperty(QStringLiteral("number"))},
                             {QStringLiteral("print_background"),
                              bareProperty(QStringLiteral("boolean"))},
                             {QStringLiteral("display_header_footer"),
                              bareProperty(QStringLiteral("boolean"))},
                             {QStringLiteral("header_template"),
                              bareProperty(QStringLiteral("string"))},
                             {QStringLiteral("footer_template"),
                              bareProperty(QStringLiteral("string"))},
                             {QStringLiteral("prefer_css_page_size"),
                              bareProperty(QStringLiteral("boolean"))},
                             {QStringLiteral("page_ranges"),
                              bareProperty(QStringLiteral("string"))},
                             {QStringLiteral("filename"),
                              bareProperty(QStringLiteral("string"))}},
                 {})));
}

void appendPerformanceTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_performance"),
      QStringLiteral(
          "Measure how fast a page is: Core Web Vitals and what they are owed "
          "to (largest paint, shifts, long tasks, scripts, requests). Reloads "
          "it, or measures its use from start to stop. memory: heap, objects "
          "by class, detached elements, and what grew since the last look."),
      toolSchema(QJsonObject{{QStringLiteral("action"),
                              bareChoiceProperty(performanceActions())},
                             {QStringLiteral("keep_cache"),
                              bareProperty(QStringLiteral("boolean"))},
                             {QStringLiteral("save"),
                              typedProperty(
                                  QStringLiteral("boolean"),
                                  QStringLiteral("To a file for DevTools."))}},
                 {})));
}

void appendAuditTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_audit"),
      QStringLiteral("Find what is wrong with the page as it is: accessibility "
                     "(axe-core, WCAG), search engines, good practice, and "
                     "Chrome's own issues. Changes nothing."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("only"), bareChoiceProperty(auditSections())},
              {QStringLiteral("rule"),
               typedProperty(QStringLiteral("string"),
                             QStringLiteral("Every element of one rule."))},
              {QStringLiteral("level"), bareChoiceProperty(auditLevels())}},
          {})));
}

void appendPermissionTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_permission"),
      QStringLiteral("Set a site permission (setting=\"allow\" requires "
                     "explicit origin)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("name"),
               bareChoiceProperty(
                   {QStringLiteral("geolocation"),
                    QStringLiteral("notifications"), QStringLiteral("camera"),
                    QStringLiteral("microphone"), QStringLiteral("images"),
                    QStringLiteral("javascript"), QStringLiteral("popups"),
                    QStringLiteral("automatic_downloads")})},
              {QStringLiteral("profile"), profileProperty()},
              {QStringLiteral("setting"),
               bareChoiceProperty({QStringLiteral("allow"),
                                   QStringLiteral("block"),
                                   QStringLiteral("ask")})},
              {QStringLiteral("origin"),
               stringProperty(QStringLiteral("Origin (required for allow)."))},
          },
          QJsonArray{QStringLiteral("name"), QStringLiteral("setting")})));
}

void appendStorageTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_storage"),
      QStringLiteral("Read or write tab localStorage/sessionStorage."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("action"),
               bareChoiceProperty({QStringLiteral("get"), QStringLiteral("set"),
                                   QStringLiteral("remove"),
                                   QStringLiteral("clear"),
                                   QStringLiteral("keys")})},
              {QStringLiteral("area"),
               bareChoiceProperty(
                   {QStringLiteral("local"), QStringLiteral("session")})},
              {QStringLiteral("key"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("value"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("prefix"),
               stringProperty(QStringLiteral("Key prefix filter for keys."))},
              {QStringLiteral("expect_origin"),
               stringProperty(QStringLiteral("Expected tab origin guard."))}},
          QJsonArray{QStringLiteral("action")})));
}

void appendCookiesTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_cookies"),
      QStringLiteral(
          "Get, set (confined to url domain), or remove cookies for a url "
          "(default: active tab)."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("action"),
               bareChoiceProperty({QStringLiteral("get"), QStringLiteral("set"),
                                   QStringLiteral("remove")})},
              {QStringLiteral("profile"), profileProperty()},
              {QStringLiteral("url"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("name"),
               stringProperty(
                   QStringLiteral("Filter on get; required on set/remove."))},
              {QStringLiteral("value"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("path"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("secure"),
               bareProperty(QStringLiteral("boolean"))},
              {QStringLiteral("http_only"),
               bareProperty(QStringLiteral("boolean"))},
              {QStringLiteral("same_site"),
               bareChoiceProperty({QStringLiteral("no_restriction"),
                                   QStringLiteral("lax"),
                                   QStringLiteral("strict")})},
              {QStringLiteral("expires_days"),
               bareProperty(QStringLiteral("number"))},
              {QStringLiteral("include_values"),
               typedProperty(QStringLiteral("boolean"),
                             QStringLiteral("On get, also return HttpOnly "
                                            "values (withheld by default)."))}},
          QJsonArray{QStringLiteral("action")})));
}

void appendDownloadTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_download"),
      QStringLiteral(
          "Download an http(s) URL (default), or list/wait on session-"
          "triggered downloads."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("action"),
               bareChoiceProperty({QStringLiteral("download"),
                                   QStringLiteral("list"),
                                   QStringLiteral("wait")})},
              {QStringLiteral("url"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("filename"),
               stringProperty(QStringLiteral("Relative filename, no \"..\"."))},
              {QStringLiteral("download_id"), bareTabIdProperty()},
              {QStringLiteral("timeout_ms"),
               typedProperty(QStringLiteral("integer"),
                             QStringLiteral("Default 30000."))}},
          {})));
}

void appendRecordTools(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_record_start"),
      QStringLiteral(
          "Start recording tab to a .webm video until browser_record_stop."),
      toolSchema(QJsonObject{{QStringLiteral("filename"),
                              stringProperty(
                                  QStringLiteral("Relative .webm filename."))},
                             {QStringLiteral("resolution"),
                              bareChoiceProperty({QStringLiteral("standard"),
                                                  QStringLiteral("full")})}},
                 {})));
  tools.append(toolEntry(
      QStringLiteral("browser_record_stop"),
      QStringLiteral(
          "Stop recording and return saved .webm path, duration, and JSON "
          "timeline path."),
      toolSchema(QJsonObject{}, {})));
}

void appendHttpAuthTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_http_auth"),
      QStringLiteral("Pre-arm HTTP Basic/Digest credentials for 401s on tab "
                     "(clear:true disarms)."),
      toolSchema(QJsonObject{{QStringLiteral("username"),
                              bareProperty(QStringLiteral("string"))},
                             {QStringLiteral("password"),
                              bareProperty(QStringLiteral("string"))},
                             {QStringLiteral("clear"),
                              bareProperty(QStringLiteral("boolean"))},
                             {QStringLiteral("origin"),
                              stringProperty(QStringLiteral(
                                  "Expected origin guard (recommended)."))}},
                 {})));
}

void appendRouteTool(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_route"),
      QStringLiteral(
          "Block this tab's matching requests, or respond to them in the "
          "server's place (data only, never documents or scripts), until "
          "cleared; newest match wins. list shows hits; clear takes route_id "
          "or drops all. Loaded pages need a reload."),
      toolSchema(
          QJsonObject{
              {QStringLiteral("action"),
               bareChoiceProperty(
                   {QStringLiteral("block"), QStringLiteral("respond"),
                    QStringLiteral("list"), QStringLiteral("clear")})},
              {QStringLiteral("url"),
               stringProperty(QStringLiteral(
                   "Whole address; * matches anything: \"*/api/items*\"."))},
              {QStringLiteral("method"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("resource_type"),
               bareProperty(QStringLiteral("string"))},
              {QStringLiteral("times"),
               typedProperty(QStringLiteral("integer"),
                             QStringLiteral("Uses before it stops."))},
              {QStringLiteral("status"),
               typedProperty(QStringLiteral("integer"),
                             QStringLiteral("Default 200."))},
              {QStringLiteral("body"), bareProperty(QStringLiteral("string"))},
              {QStringLiteral("content_type"),
               stringProperty(
                   QStringLiteral("Default by body: JSON or text."))},
              {QStringLiteral("headers"),
               bareProperty(QStringLiteral("object"))},
              {QStringLiteral("route_id"),
               bareProperty(QStringLiteral("integer"))}},
          QJsonArray{QStringLiteral("action")})));
}

void appendAdvancedInputTools(QJsonArray &tools) {
  tools.append(toolEntry(
      QStringLiteral("browser_js_click"),
      QStringLiteral(
          "Fallback DOM click() on [ref] when browser_click is occluded or "
          "ignored."),
      toolSchema(QJsonObject{{QStringLiteral("ref"),
                              bareProperty(QStringLiteral("string"))}},
                 QJsonArray{QStringLiteral("ref")})));
}

// Cap how many omitted-frame URLs are listed so a page spawning hundreds of
// cross-origin iframes cannot flood the outline.
constexpr int kMaxOmittedFramesListed = 20;

// Cross-origin (out-of-process) iframes are not reached by the single-pass
// capture. Rather than a bare "some content is missing", list the omitted
// frames' URLs so the model can navigate into a frame it needs. Each URL is
// page-derived, so it is collapsed to one line and length-capped (a newline in
// a URL could otherwise forge an outline line); refs are only ever trusted from
// ref_index, never parsed from this text. Falls back to the older boolean-only
// note when an extension does not send the URL list.
//
// The list is cut twice -- once by the extension's own cap, once by this one --
// and either cut has to be stated. The extension's cut arrives as
// omittedFramesTruncated rather than as a longer array, so the note does not
// depend on the two caps being kept numerically in step: raising one alone
// would otherwise turn a cut list back into an apparently complete one.
// Trim long query/fragment strings (>80 chars) in omitted-frame URLs printed
// at the foot of snapshots so base64 runner states do not bloat every outline.
QString shortenOmittedFrameUrl(const QString &raw) {
  QString clean = oneLine(raw, kMaxUrlChars);
  if (clean.isEmpty()) {
    return clean;
  }
  const qsizetype q = clean.indexOf(QLatin1Char('?'));
  if (q < 0) {
    return clean;
  }
  const qsizetype h = clean.indexOf(QLatin1Char('#'), q);
  const QString query = h < 0 ? clean.mid(q) : clean.mid(q, h - q);
  const QString hash = h < 0 ? QString() : clean.mid(h);
  constexpr qsizetype kMaxQueryChars = 81; // '?' + 80 chars
  constexpr qsizetype kMaxHashChars = 41;  // '#' + 40 chars
  if (query.size() <= kMaxQueryChars && hash.size() <= kMaxHashChars) {
    return clean;
  }
  QString out = clean.left(q);
  out += query.size() > kMaxQueryChars
             ? query.left(kMaxQueryChars) + QStringLiteral("\u2026")
             : query;
  if (!hash.isEmpty()) {
    out += hash.size() > kMaxHashChars
               ? hash.left(kMaxHashChars) + QStringLiteral("\u2026")
               : hash;
  }
  return out;
}

void appendOmittedFramesNote(const QJsonObject &capture, QString &outline) {
  const int blocked = capture.value(QStringLiteral("blockedFrames")).toInt();
  if (blocked > 0) {
    outline +=
        QStringLiteral("  ... (%1 left out: on an origin this server's "
                       "policy blocks)\n")
            .arg(blocked == 1 ? QStringLiteral("1 iframe")
                              : QStringLiteral("%1 iframes").arg(blocked));
  }
  const QJsonArray frames =
      capture.value(QStringLiteral("omittedFrames")).toArray();
  if (!frames.isEmpty()) {
    outline +=
        QStringLiteral("  ... (cross-origin iframe content not included; call "
                       "browser_frames and pass frame_id to inspect or "
                       "interact inside a frame):\n");
    bool cut = capture.value(QStringLiteral("omittedFramesTruncated")).toBool();
    int listed = 0;
    for (const QJsonValue value : frames) {
      if (listed >= kMaxOmittedFramesListed) {
        cut = true;
        break;
      }
      const QString url = shortenOmittedFrameUrl(value.toString());
      if (url.isEmpty()) {
        continue;
      }
      outline += QStringLiteral("    - %1\n").arg(url);
      ++listed;
    }
    if (cut) {
      outline += QStringLiteral("    ... (more omitted frames)\n");
    }
    return;
  }
  if (capture.value(QStringLiteral("iframesOmitted")).toBool()) {
    outline += QStringLiteral("  ... (cross-origin iframe content is not "
                              "included in this snapshot; call browser_frames "
                              "to inspect subframes)\n");
  }
}

// -- Shown lines: slimming, options, elision, find ---------------------------

// One renderable capture record, before slimming decides whether it shows.
struct RawLine {
  QJsonObject node;
  QString role;
  QString name;
  QString ref;
  QString state_suffix;
  int raw_depth{0};
  bool interactable{false};
};

// A record's line: role, name, ref and state, without indentation. role is
// untrusted, so it arrives escaped and capped like name: a hostile role cannot
// inject newlines, brackets or quotes and forge outline lines or [ref=]
// entries.
QString nodeLineText(const RawLine &raw) {
  QString line = QStringLiteral("- ") + raw.role;
  if (!raw.name.isEmpty()) {
    line += QStringLiteral(" \"") + raw.name + QLatin1Char('"');
  }
  if (!raw.ref.isEmpty()) {
    line += QStringLiteral(" [ref=") + raw.ref + QLatin1Char(']');
  }
  if (!raw.state_suffix.isEmpty()) {
    line += QLatin1Char(' ') + raw.state_suffix;
  }
  return line;
}

// A text record that only repeats words its parent's name already says: a
// link "Send message" with a text child "Send message", or the inline text
// runs Chrome splits a text node into. The parent carries the words (and the
// ref); the child adds nothing but a line. Compared on the page's own names,
// not the capped ones the outline prints, so a long label still matches.
bool repeatsParentName(const RawLine &line, const RawLine &parent) {
  const bool text = line.role == QLatin1String("statictext") ||
                    line.role == QLatin1String("inlinetextbox");
  if (!text || !line.ref.isEmpty()) {
    return false;
  }
  // A heading that shows some words and hides others: the hidden ones keep a
  // line of their own, or nothing would say they are hidden. A control's name
  // is what it is called however it was written (an icon with a label for
  // screen readers), and says enough.
  const auto invisible = [](const RawLine &raw) {
    return raw.node.value(QStringLiteral("invisible")).toBool();
  };
  if (invisible(line) && !invisible(parent) && !parent.interactable) {
    return false;
  }
  // An inline run is one laid-out line of its text node, by definition part
  // of it -- however long the text, and however its name was capped.
  if (line.role == QLatin1String("inlinetextbox") &&
      parent.role == QLatin1String("statictext")) {
    return true;
  }
  const QString words =
      line.node.value(QStringLiteral("name")).toString().simplified();
  const QString said =
      parent.node.value(QStringLiteral("name")).toString().simplified();
  return !words.isEmpty() && !said.isEmpty() &&
         said.contains(words, Qt::CaseInsensitive);
}

// An unnamed, stateless record with no ref and nothing to act on: a wrapper.
// One holding a single shown line folds into it.
bool isBareWrapper(const RawLine &line) {
  return line.ref.isEmpty() && !line.interactable && line.name.isEmpty() &&
         !roleIsHeading(line.role) && !roleIsContainer(line.role) &&
         line.state_suffix.isEmpty();
}

// Visual indentation clamped to kMaxIndentDepth levels (40 spaces) without
// clamping logical tree depth, returning a zero-allocation view.
QStringView indentFor(int depth) {
  static constexpr QStringView kSpaces(
      u"                                        ");
  static_assert(kSpaces.size() == static_cast<qsizetype>(kMaxIndentDepth) *
                                      kSpacesPerIndentLevel);
  const qsizetype clamped =
      static_cast<qsizetype>(std::clamp(depth, 0, kMaxIndentDepth)) *
      kSpacesPerIndentLevel;
  return kSpaces.first(clamped);
}

// Each record's nearest renderable ancestor, from the raw depths: records
// arrive in document (pre-)order, so the ancestors are the open stack.
QVector<qsizetype> rawParents(const QVector<RawLine> &raw) {
  QVector<qsizetype> parent(raw.size(), -1);
  QVector<qsizetype> open;
  for (qsizetype i = 0; i < raw.size(); ++i) {
    while (!open.isEmpty() &&
           raw.at(open.last()).raw_depth >= raw.at(i).raw_depth) {
      open.removeLast();
    }
    parent.replace(i, open.isEmpty() ? -1 : open.last());
    open.append(i);
  }
  return parent;
}

// The renderable records as the lines a snapshot shows. Two rules remove only
// repetition -- text that repeats its parent's name, and wrappers holding a
// single shown line -- and indentation then counts shown ancestors, not the
// page's raw nesting, which reached 40 spaces under dropped wrappers.
QVector<SnapshotLine> slimLines(const QVector<RawLine> &raw) {
  const qsizetype count = raw.size();
  const QVector<qsizetype> parent = rawParents(raw);
  QVector<bool> shown(count, true);
  // Skip bare wrappers when checking whether a text node repeats its
  // ancestor's accessible name (e.g. link "Send" > strong > statictext "Send").
  const auto nearestNamedAncestor = [&parent, &raw](qsizetype i) {
    qsizetype up = parent.at(i);
    while (up >= 0 && isBareWrapper(raw.at(up))) {
      up = parent.at(up);
    }
    return up;
  };
  for (qsizetype i = 0; i < count; ++i) {
    const qsizetype anc = nearestNamedAncestor(i);
    shown.replace(i, anc < 0 || !repeatsParentName(raw.at(i), raw.at(anc)));
  }
  const auto shownParent = [&parent, &shown](qsizetype i) {
    qsizetype up = parent.at(i);
    while (up >= 0 && !shown.at(up)) {
      up = parent.at(up);
    }
    return up;
  };
  // Bottom-up pass: count shown children and fold bare wrappers holding 0 or 1
  // shown child (propagating their child count up when folded so nested chains
  // and empty ghost wrappers both collapse in one O(N) pass).
  QVector<int> children(count, 0);
  for (qsizetype i = count - 1; i >= 0; --i) {
    if (!shown.at(i)) {
      continue;
    }
    if (children.at(i) <= 1 && isBareWrapper(raw.at(i))) {
      shown.replace(i, false);
      const qsizetype up = shownParent(i);
      if (up >= 0 && children.at(i) == 1) {
        children.replace(up, children.at(up) + 1);
      }
      continue;
    }
    const qsizetype up = shownParent(i);
    if (up >= 0) {
      children.replace(up, children.at(up) + 1);
    }
  }
  QVector<SnapshotLine> lines;
  QVector<qsizetype> line_of(count, -1);
  for (qsizetype i = 0; i < count; ++i) {
    if (!shown.at(i)) {
      continue;
    }
    const qsizetype up = shownParent(i);
    SnapshotLine line;
    line.text = nodeLineText(raw.at(i));
    line.role = raw.at(i).role;
    line.name = raw.at(i).name;
    line.placeholder = escapeName(
        raw.at(i).node.value(QStringLiteral("placeholder")).toString());
    line.value =
        oneLine(raw.at(i).node.value(QStringLiteral("value")).toString(),
                kMaxValueChars);
    line.href = oneLine(raw.at(i).node.value(QStringLiteral("href")).toString(),
                        kMaxUrlChars);
    line.ref = raw.at(i).ref;
    line.parent = up < 0 ? -1 : line_of.at(up);
    // Keep unclamped logical depth so subtree and depth-option checks stay
    // faithful on deeply nested DOMs; only visual indentation is clamped in
    // indentFor().
    line.depth = up < 0 ? 0 : lines.at(line_of.at(up)).depth + 1;
    line.interactable = raw.at(i).interactable;
    line.editable = raw.at(i).node.value(QStringLiteral("editable")).toBool();
    line.offscreen = raw.at(i).node.value(QStringLiteral("offscreen")).toBool();
    line.invisible = raw.at(i).node.value(QStringLiteral("invisible")).toBool();
    line.ground = raw.at(i).node.value(QStringLiteral("ground")).toBool();
    line_of.replace(i, lines.size());
    lines.append(line);
  }
  // Propagate direct/nested statictext words onto interactive ancestors (e.g.
  // <a aria-label="6 hours ago">6h</a>) so browser_find matches visible text
  // as well as aria-label.
  for (qsizetype i = 0; i < lines.size(); ++i) {
    if (lines.at(i).role != QLatin1String("statictext") ||
        lines.at(i).name.isEmpty() || lines.at(i).invisible) {
      continue;
    }
    qsizetype up = lines.at(i).parent;
    while (up >= 0 && !lines.at(up).interactable) {
      up = lines.at(up).parent;
    }
    if (up >= 0 && !lines.at(up).ground &&
        lines.at(up).visible_text.size() < kMaxNameChars) {
      if (!lines[up].visible_text.isEmpty()) {
        lines[up].visible_text += QLatin1Char(' ');
      }
      lines[up].visible_text += lines.at(i).name;
    }
  }
  return lines;
}

// One line of an outline being built: which snapshot line, under which entry,
// at what depth here, and its text with indentation and newline.
struct OutlineEntry {
  qsizetype line{0};
  qsizetype parent{-1};
  int depth{0};
  QString rendered;
};

// Each entry's subtree end, one past its last descendant, from the depths.
QVector<qsizetype> subtreeEnds(const QVector<OutlineEntry> &entries) {
  const qsizetype count = entries.size();
  QVector<qsizetype> ends(count, count);
  QVector<qsizetype> open;
  for (qsizetype i = 0; i < count; ++i) {
    while (!open.isEmpty() &&
           entries.at(open.last()).depth >= entries.at(i).depth) {
      ends.replace(open.last(), i);
      open.removeLast();
    }
    open.append(i);
  }
  return ends;
}

// What a collapsed region's line says about the lines it stands for, and how
// to reach them.
QString omittedStub(qsizetype hidden, const QString &ref) {
  if (ref.isEmpty()) {
    return QStringLiteral(" (%1 lines omitted; browser_find reaches them)")
        .arg(hidden);
  }
  return QStringLiteral(
             " (%1 lines omitted: browser_snapshot ref=%2, or browser_find)")
      .arg(QString::number(hidden), ref);
}

// Which entries an elided outline keeps whatever it costs: the lines on
// screen -- or, with no positions, the top half of the budget -- every
// landmark and heading, and the ancestors of each.
QVector<bool> elisionKeeps(const QVector<OutlineEntry> &entries,
                           const SnapshotView &view, int max_chars) {
  const qsizetype count = entries.size();
  QVector<bool> kept(count, false);
  qsizetype running = 0;
  for (qsizetype i = 0; i < count; ++i) {
    const SnapshotLine &line = view.lines.at(entries.at(i).line);
    const bool on_screen =
        view.positions ? !line.offscreen : running < max_chars / 2;
    running += entries.at(i).rendered.size();
    if (on_screen || roleIsLandmark(line.role) || roleIsHeading(line.role)) {
      for (qsizetype up = i; up >= 0 && !kept.at(up);
           up = entries.at(up).parent) {
        kept.replace(up, true);
      }
    }
  }
  return kept;
}

// One way to shorten an elided outline: hide entries [first, end) behind a
// stub. A region's stub rides on its own first line (`own_line` false, the
// region's root is `anchor`); a run of sibling regions under one parent gets a
// stub line of its own (`own_line` true, the parent is `anchor`, -1 at the
// top). `saved` is the characters it takes off.
struct Elision {
  qsizetype first{0};
  qsizetype end{0};
  qsizetype anchor{-1};
  qsizetype saved{0};
  bool own_line{false};
};

// The ref a stub names: the region's root, or the parent of a run.
QString elisionRef(const QVector<OutlineEntry> &entries,
                   const SnapshotView &view, const Elision &elision) {
  return elision.anchor < 0
             ? QString()
             : view.lines.at(entries.at(elision.anchor).line).ref;
}

// Every region and every run of sibling regions that holds none of what
// elisionKeeps names, with what hiding it would save.
QVector<Elision> elisionCandidates(const QVector<OutlineEntry> &entries,
                                   const SnapshotView &view,
                                   const QVector<qsizetype> &ends,
                                   const QVector<qsizetype> &kept_before,
                                   const QVector<qsizetype> &chars_before) {
  const qsizetype count = entries.size();
  const auto free_of_kept = [&kept_before](qsizetype from, qsizetype to) {
    return kept_before.at(to) == kept_before.at(from);
  };
  QVector<Elision> candidates;
  const auto consider = [&](Elision elision) {
    const qsizetype stub =
        omittedStub(elision.end - elision.first,
                    elisionRef(entries, view, elision))
            .size() +
        (elision.own_line
             ? indentFor(entries.at(elision.first).depth).size() + 6
             : 0);
    elision.saved =
        chars_before.at(elision.end) - chars_before.at(elision.first) - stub;
    if (elision.saved > 0) {
      candidates.append(elision);
    }
  };
  for (qsizetype i = 0; i < count; ++i) {
    if (ends.at(i) - i >= 2 && free_of_kept(i + 1, ends.at(i))) {
      consider({i + 1, ends.at(i), i, 0, false});
    }
  }
  // Runs: consecutive children of one parent, each wholly free of kept
  // lines. Parents in document order, so equal savings break the same way on
  // every run.
  QMap<qsizetype, QVector<qsizetype>> children;
  for (qsizetype i = 0; i < count; ++i) {
    auto kids = children.find(entries.at(i).parent);
    if (kids == children.end()) {
      kids = children.insert(entries.at(i).parent, {});
    }
    kids->append(i);
  }
  for (auto it = children.cbegin(); it != children.cend(); ++it) {
    qsizetype run_first = -1;
    qsizetype run_end = -1;
    int run_children = 0;
    const auto close_run = [&]() {
      // One child alone is its own region, which keeps its line and names
      // its own ref; a run is two siblings or more.
      if (run_first >= 0 && run_children >= 2) {
        consider({run_first, run_end, it.key(), 0, true});
      }
      run_first = -1;
    };
    for (const qsizetype child : it.value()) {
      if (free_of_kept(child, ends.at(child))) {
        if (run_first < 0) {
          run_first = child;
          run_children = 0;
        }
        run_end = ends.at(child);
        ++run_children;
      } else {
        close_run();
      }
    }
    close_run();
  }
  return candidates;
}

// Fit an outline to max_chars without cutting it at the tail: what
// elisionKeeps names stays, and the largest regions -- or runs of sibling
// regions -- holding none of it collapse to one line with a count and a way
// in. Only when what must stay is itself over the cap is the rest cut, at a
// line boundary, saying so.
QString elideOutline(const QVector<OutlineEntry> &entries,
                     const SnapshotView &view, int max_chars) {
  const qsizetype count = entries.size();
  const QVector<qsizetype> ends = subtreeEnds(entries);
  const QVector<bool> kept = elisionKeeps(entries, view, max_chars);
  QVector<qsizetype> kept_before(count + 1, 0);
  QVector<qsizetype> chars_before(count + 1, 0);
  for (qsizetype i = 0; i < count; ++i) {
    kept_before.replace(i + 1, kept_before.at(i) + (kept.at(i) ? 1 : 0));
    chars_before.replace(i + 1,
                         chars_before.at(i) + entries.at(i).rendered.size());
  }
  QVector<Elision> candidates =
      elisionCandidates(entries, view, ends, kept_before, chars_before);
  // Largest first: anything holding another candidate saves more than it, so
  // the outer one collapses and the ones inside are never counted twice.
  std::stable_sort(
      candidates.begin(), candidates.end(),
      [](const Elision &a, const Elision &b) { return a.saved > b.saved; });
  qsizetype total = chars_before.at(count);
  QVector<bool> hidden(count, false);
  QVector<qsizetype> tail_stub(count, -1);
  QVector<qsizetype> line_stub(count, -1);
  for (qsizetype c = 0; c < candidates.size(); ++c) {
    const Elision &elision = candidates.at(c);
    if (total <= max_chars) {
      break;
    }
    const bool overlaps = (!elision.own_line && hidden.at(elision.anchor)) ||
                          std::any_of(hidden.cbegin() + elision.first,
                                      hidden.cbegin() + elision.end,
                                      [](bool is_hidden) { return is_hidden; });
    if (overlaps) {
      continue;
    }
    std::fill(hidden.begin() + elision.first, hidden.begin() + elision.end,
              true);
    if (elision.own_line) {
      line_stub.replace(elision.first, c);
    } else {
      tail_stub.replace(elision.anchor, c);
    }
    total -= elision.saved;
  }
  const auto stubFor = [&](qsizetype c) {
    const Elision &elision = candidates.at(c);
    return omittedStub(elision.end - elision.first,
                       elisionRef(entries, view, elision));
  };
  QString text;
  text.reserve(std::min<qsizetype>(chars_before.at(count), max_chars + 256));
  for (qsizetype i = 0; i < count; ++i) {
    if (line_stub.at(i) >= 0) {
      text.append(indentFor(entries.at(i).depth));
      text.append(QLatin1String("- ..."));
      text.append(stubFor(line_stub.at(i)));
      text.append(QLatin1Char('\n'));
    }
    if (hidden.at(i)) {
      continue;
    }
    if (tail_stub.at(i) >= 0) {
      text.append(entries.at(i).rendered.chopped(1));
      text.append(stubFor(tail_stub.at(i)));
      text.append(QLatin1Char('\n'));
    } else {
      text.append(entries.at(i).rendered);
    }
  }
  if (text.size() > max_chars) {
    const qsizetype cut = text.lastIndexOf(QLatin1Char('\n'), max_chars - 1);
    const qsizetype keep = cut < 0 ? 0 : cut + 1;
    const qsizetype rest = text.mid(keep).count(QLatin1Char('\n'));
    text = text.left(keep) +
           QStringLiteral("  ... (%1 more lines: narrow with browser_snapshot "
                          "ref or filter, or raise max_chars)\n")
               .arg(rest);
  }
  return text + QStringLiteral("  ... (shortened to fit max_chars %1: "
                               "browser_snapshot ref=<a region> reads one "
                               "part, browser_find locates an element)\n")
                    .arg(max_chars);
}

// Roles a find names in words: "field" means any text entry, "menu" any menu
// item. A role word not listed here matches only itself.
const QHash<QString, QStringList> &roleWords() {
  static const QStringList kEntry{
      QStringLiteral("textbox"), QStringLiteral("searchbox"),
      QStringLiteral("combobox"), QStringLiteral("spinbutton")};
  static const QStringList kChoice{QStringLiteral("combobox"),
                                   QStringLiteral("listbox")};
  static const QHash<QString, QStringList> kWords{
      {QStringLiteral("button"), {QStringLiteral("button")}},
      {QStringLiteral("link"), {QStringLiteral("link")}},
      {QStringLiteral("field"), kEntry},
      {QStringLiteral("input"), kEntry},
      {QStringLiteral("textbox"), kEntry},
      {QStringLiteral("editor"), kEntry},
      {QStringLiteral("editable"), kEntry},
      {QStringLiteral("checkbox"), {QStringLiteral("checkbox")}},
      {QStringLiteral("radio"), {QStringLiteral("radio")}},
      {QStringLiteral("tab"), {QStringLiteral("tab")}},
      {QStringLiteral("menu"),
       {QStringLiteral("menu"), QStringLiteral("menuitem"),
        QStringLiteral("menuitemcheckbox"), QStringLiteral("menuitemradio")}},
      {QStringLiteral("heading"), {QStringLiteral("heading")}},
      {QStringLiteral("image"),
       {QStringLiteral("image"), QStringLiteral("img")}},
      {QStringLiteral("video"), {QStringLiteral("video")}},
      {QStringLiteral("audio"), {QStringLiteral("audio")}},
      {QStringLiteral("media"),
       {QStringLiteral("video"), QStringLiteral("audio")}},
      {QStringLiteral("dropdown"), kChoice},
      {QStringLiteral("select"), kChoice},
      {QStringLiteral("option"), {QStringLiteral("option")}},
      {QStringLiteral("switch"), {QStringLiteral("switch")}},
      {QStringLiteral("slider"), {QStringLiteral("slider")}},
      {QStringLiteral("dialog"),
       {QStringLiteral("dialog"), QStringLiteral("alertdialog")}},
      // As an outline spells them. Roles that are also everyday words ("row",
      // "status") are not here: they are likelier part of a name.
      {QStringLiteral("combobox"), {QStringLiteral("combobox")}},
      {QStringLiteral("listbox"), {QStringLiteral("listbox")}},
      {QStringLiteral("searchbox"), {QStringLiteral("searchbox")}},
      {QStringLiteral("spinbutton"), {QStringLiteral("spinbutton")}},
      {QStringLiteral("menuitem"), {QStringLiteral("menuitem")}},
      {QStringLiteral("treeitem"), {QStringLiteral("treeitem")}},
      {QStringLiteral("gridcell"), {QStringLiteral("gridcell")}}};
  return kWords;
}

// The role word @p word stands for, plural or not; empty when it is not one.
QString roleWordKey(const QString &word) {
  if (roleWords().contains(word)) {
    return word;
  }
  if (word.endsWith(QLatin1Char('s')) &&
      roleWords().contains(word.chopped(1))) {
    return word.chopped(1);
  }
  return {};
}

QSet<QString> rolesFor(const QString &role) {
  const QString key = roleWordKey(role);
  if (key.isEmpty()) {
    return {role};
  }
  const QStringList &roles = roleWords().value(key);
  return {roles.cbegin(), roles.cend()};
}

// @p text for comparing with other text: one space between words, no case, and
// no backslashes from escapeName, which a phrase may or may not have.
QString normalized(const QString &text) {
  QString plain = text.simplified().toCaseFolded();
  for (qsizetype at = plain.indexOf(QLatin1Char('\\')); at >= 0;
       at = plain.indexOf(QLatin1Char('\\'), at + 1)) {
    if (at + 1 < plain.size() && (plain.at(at + 1) == QLatin1Char('"') ||
                                  plain.at(at + 1) == QLatin1Char('\\'))) {
      plain.remove(at, 1);
    }
  }
  return plain;
}

// An element written the way an outline writes it, button "Save as", or with
// quotes around its name alone; either way round, and after "the" or not.
struct QuotedName {
  QString name;
  QString role;
};

std::optional<QuotedName> quotedName(const QString &normalized_phrase) {
  static const QRegularExpression kForm(
      QStringLiteral("^(?:the )?(?:(\\w+) )?[\"'\\x{201c}\\x{2018}](.+)"
                     "[\"'\\x{201d}\\x{2019}](?: (\\w+))?$"),
      QRegularExpression::UseUnicodePropertiesOption);
  const QRegularExpressionMatch match = kForm.match(normalized_phrase);
  if (!match.hasMatch() || (match.hasCaptured(1) && match.hasCaptured(3))) {
    return std::nullopt;
  }
  return QuotedName{.name = match.captured(2),
                    .role = match.hasCaptured(1) ? match.captured(1)
                                                 : match.captured(3)};
}

QStringList wordsOf(const QString &text) {
  static const QRegularExpression kBetweenWords(
      QStringLiteral("[^\\p{L}\\p{N}]+"),
      QRegularExpression::UseUnicodePropertiesOption);
  return text.split(kBetweenWords, Qt::SkipEmptyParts);
}

// Whether a name that has the other words of a phrase must have @p word too: a
// single letter is not worth missing one for.
bool countsAsWord(const QString &word) {
  return word.size() >= kMinOverlapWordChars ||
         (!word.isEmpty() && word.at(0).isDigit());
}

// Whether the match of @p length at @p at in @p haystack starts and ends on a
// word boundary.
bool wordBounded(const QString &haystack, qsizetype at, qsizetype length) {
  const qsizetype after = at + length;
  return (at == 0 || !haystack.at(at - 1).isLetterOrNumber()) &&
         (after >= haystack.size() || !haystack.at(after).isLetterOrNumber());
}

// Compile a caller-supplied browser_find regex with ReDoS defenses: reject
// PCRE2 control verbs, backreferences, and recursion/subroutine calls, and
// prepend PCRE2 match/depth limits so pathological patterns cannot hang the
// MCP server thread.
std::optional<QRegularExpression> compileFindRegex(const QString &pattern,
                                                   QString *error) {
  // Scan unescaped tokens for PCRE2 verbs (*...), backreferences (\1..\9, \g,
  // \k), and recursion/subroutine calls ((?R, (?0..(?9, (?&, (?P>, (?+, (?-).
  bool in_char_class = false;
  qsizetype i = 0;
  while (i < pattern.size()) {
    const QChar ch = pattern.at(i);
    if (ch == QLatin1Char('\\')) {
      if (i + 1 < pattern.size()) {
        const QChar next = pattern.at(i + 1);
        if (!in_char_class &&
            ((next >= QLatin1Char('1') && next <= QLatin1Char('9')) ||
             next == QLatin1Char('g') || next == QLatin1Char('k'))) {
          if (error != nullptr) {
            *error = QStringLiteral(
                "regex backreferences are not supported in browser_find.");
          }
          return std::nullopt;
        }
        i += 2;
        continue;
      }
      ++i;
      continue;
    }
    if (ch == QLatin1Char('[')) {
      in_char_class = true;
      ++i;
      continue;
    }
    if (ch == QLatin1Char(']') && in_char_class) {
      in_char_class = false;
      ++i;
      continue;
    }
    if (in_char_class || ch != QLatin1Char('(') || i + 1 >= pattern.size()) {
      ++i;
      continue;
    }
    const QChar next = pattern.at(i + 1);
    if (next == QLatin1Char('*')) {
      if (error != nullptr) {
        *error = QStringLiteral(
            "regex control verbs (*...) are not permitted in browser_find.");
      }
      return std::nullopt;
    }
    if (next == QLatin1Char('?') && i + 2 < pattern.size()) {
      const QChar sub = pattern.at(i + 2);
      const bool is_recursion =
          sub == QLatin1Char('R') || sub == QLatin1Char('&') ||
          sub == QLatin1Char('+') || sub == QLatin1Char('-') ||
          (sub >= QLatin1Char('0') && sub <= QLatin1Char('9')) ||
          (sub == QLatin1Char('P') && i + 3 < pattern.size() &&
           pattern.at(i + 3) == QLatin1Char('>'));
      if (is_recursion) {
        if (error != nullptr) {
          *error = QStringLiteral(
              "regex recursion and subroutine calls are not supported in "
              "browser_find.");
        }
        return std::nullopt;
      }
    }
    ++i;
  }
  const QString bounded =
      QStringLiteral("(*LIMIT_MATCH=10000)(*LIMIT_DEPTH=200)") + pattern;
  QRegularExpression compiled(
      bounded, QRegularExpression::CaseInsensitiveOption |
                   QRegularExpression::UseUnicodePropertiesOption |
                   QRegularExpression::DontCaptureOption);
  if (!compiled.isValid()) {
    if (error != nullptr) {
      const qsizetype prefix_len =
          QStringLiteral("(*LIMIT_MATCH=10000)(*LIMIT_DEPTH=200)").size();
      const qsizetype offset =
          std::max<qsizetype>(0, compiled.patternErrorOffset() - prefix_len);
      *error = QStringLiteral("regex does not compile: %1 (at character %2).")
                   .arg(compiled.errorString(), QString::number(offset));
    }
    return std::nullopt;
  }
  return compiled;
}

// How well a normalised name matches a normalised needle: whole name, start,
// a whole word, anywhere; and for a phrase, how many of its words the name
// has. Zero is no match. @p wanted_words is pre-split by matchLines() so the
// word-boundary regex does not run once per DOM node.
int nameScore(const QString &name, const QString &needle, bool natural,
              const QStringList &wanted_words) {
  if (name.isEmpty() || needle.isEmpty()) {
    return 0;
  }
  if (name == needle) {
    return kScoreExact;
  }
  if (name.startsWith(needle)) {
    return kScorePrefix;
  }
  const qsizetype at = name.indexOf(needle);
  if (at >= 0) {
    return wordBounded(name, at, needle.size()) ? kScoreWord : kScoreSubstring;
  }
  if (!natural || wanted_words.isEmpty()) {
    return 0;
  }
  const QStringList have = wordsOf(name);
  const auto matched = std::count_if(
      wanted_words.cbegin(), wanted_words.cend(),
      [&have](const QString &word) { return have.contains(word); });
  if (matched * 2 < wanted_words.size()) {
    return 0;
  }
  if (matched == wanted_words.size()) {
    return kScoreSubstring;
  }
  return std::min(
      kScoreSomeWords,
      kScoreOverlapBase +
          static_cast<int>(kScoreOverlapSpan * matched / wanted_words.size()));
}

struct FindMatch {
  qsizetype line{0};
  int score{0};
  // How well the words match, without what being actionable or on screen adds.
  int words{0};
};

// The least `words` of a name, placeholder or visible text that holds what was
// asked for, rather than sharing some words with it or having it as its value.
constexpr int kScoreHolds = kScoreSubstring - 2;

// Every line matching the needle (or the pattern), within @p roles when any
// are given, best first and in page order among equals.
QVector<FindMatch> matchLines(const SnapshotView &view, const QString &needle,
                              bool natural, const QRegularExpression *pattern,
                              const QSet<QString> &roles) {
  QStringList wanted_words;
  if (natural && !needle.isEmpty()) {
    wanted_words = wordsOf(needle);
    wanted_words.removeIf(
        [](const QString &word) { return !countsAsWord(word); });
  }
  constexpr auto kRegexBudget = std::chrono::milliseconds(300);
  const auto regex_deadline =
      pattern != nullptr ? std::chrono::steady_clock::now() + kRegexBudget
                         : std::chrono::steady_clock::time_point{};
  const bool wants_text_entry = roles.contains(QStringLiteral("textbox"));
  QVector<FindMatch> matches;
  for (qsizetype i = 0; i < view.lines.size(); ++i) {
    if (pattern != nullptr && (i % 32) == 0 &&
        std::chrono::steady_clock::now() >= regex_deadline) {
      break;
    }
    const SnapshotLine &line = view.lines.at(i);
    if (!roles.isEmpty() && !roles.contains(line.role) &&
        !(wants_text_entry && line.editable)) {
      continue;
    }
    int score = 0;
    if (pattern != nullptr) {
      if (pattern->match(line.name).hasMatch()) {
        score = kScoreRegex;
      } else if (!line.placeholder.isEmpty() &&
                 pattern->match(line.placeholder).hasMatch()) {
        score = kScoreRegex - 1;
      } else if (!line.visible_text.isEmpty() &&
                 pattern->match(line.visible_text).hasMatch()) {
        score = kScoreRegex - 2;
      } else if (!line.value.isEmpty() &&
                 pattern->match(line.value).hasMatch()) {
        score = kScoreValue;
      }
    } else if (needle.isEmpty()) {
      score = kScoreRoleOnly;
    } else {
      score = nameScore(normalized(line.name), needle, natural, wanted_words);
      if (score == 0 && !line.placeholder.isEmpty()) {
        const int ph_score = nameScore(normalized(line.placeholder), needle,
                                       natural, wanted_words);
        if (ph_score > 0) {
          score = std::max(1, ph_score - 1);
        }
      }
      if (score == 0 && !line.visible_text.isEmpty()) {
        const int vis_score = nameScore(normalized(line.visible_text), needle,
                                        natural, wanted_words);
        if (vis_score > 0) {
          score = std::max(1, vis_score - 2);
        }
      }
      if (score == 0 && normalized(line.value).contains(needle)) {
        score = kScoreValue;
      }
    }
    if (score == 0) {
      continue;
    }
    const int words = score;
    if (!line.ref.isEmpty()) {
      score += kBoostActionable;
    }
    if (view.positions && !line.offscreen) {
      score += kBoostOnScreen;
    }
    matches.append({i, score, words});
  }
  std::stable_sort(
      matches.begin(), matches.end(),
      [](const FindMatch &a, const FindMatch &b) { return a.score > b.score; });
  return matches;
}

// Where a match sits: off-screen when it is, then up to three containers above
// it, nearest first.
QString findContext(const SnapshotView &view, qsizetype at) {
  QStringList parts;
  for (qsizetype up = view.lines.at(at).parent;
       up >= 0 && parts.size() < kFindContextAncestors;
       up = view.lines.at(up).parent) {
    const SnapshotLine &line = view.lines.at(up);
    if (!roleIsContext(line.role)) {
      continue;
    }
    QString part = line.role;
    if (!line.name.isEmpty()) {
      part += QStringLiteral(" \"") + line.name + QLatin1Char('"');
    }
    if (!line.ref.isEmpty()) {
      part += QStringLiteral(" [ref=") + line.ref + QLatin1Char(']');
    }
    parts.append(part);
  }
  QString context = parts.isEmpty() ? QString()
                                    : QStringLiteral("in: ") +
                                          parts.join(QStringLiteral(" > "));
  if (view.positions && view.lines.at(at).offscreen) {
    context = context.isEmpty() ? QStringLiteral("off-screen")
                                : QStringLiteral("off-screen; ") + context;
  }
  return context;
}

// The share of character pairs two strings have in common (Dice's
// coefficient): 1 for the same text, 0 for nothing alike. Packs each 2-unit
// UTF-16 bigram into a quint32 to avoid per-bigram QString heap allocations.
double pairSimilarity(const QString &a, const QString &b) {
  if (a.size() < 2 || b.size() < 2) {
    return a == b ? 1.0 : 0.0;
  }
  const auto bigram = [](const QString &s, qsizetype i) -> quint32 {
    return (static_cast<quint32>(s.at(i).unicode()) << 16U) |
           static_cast<quint32>(s.at(i + 1).unicode());
  };
  QHash<quint32, int> pairs;
  pairs.reserve(a.size() - 1);
  for (qsizetype i = 0; i + 1 < a.size(); ++i) {
    const quint32 key = bigram(a, i);
    if (const auto it = pairs.find(key); it != pairs.end()) {
      ++it.value();
    } else {
      pairs.insert(key, 1);
    }
  }
  int shared = 0;
  for (qsizetype i = 0; i + 1 < b.size(); ++i) {
    const auto it = pairs.find(bigram(b, i));
    if (it != pairs.end() && it.value() > 0) {
      --it.value();
      ++shared;
    }
  }
  return 2.0 * shared / static_cast<double>(a.size() + b.size() - 2);
}

// Filter out raw HTML entity fragments (e.g. "&lt;", "&amp;", "&#39;") and
// punctuation-only strings so "Closest names" only suggests readable labels.
bool isUsefulClosestName(const QString &raw) {
  const QString trimmed = raw.trimmed();
  if (trimmed.size() < 2) {
    return false;
  }
  if (trimmed.startsWith(QLatin1Char('&')) &&
      trimmed.endsWith(QLatin1Char(';')) && trimmed.size() > 2 &&
      trimmed.size() <= 16 &&
      std::all_of(trimmed.cbegin() + 1, trimmed.cend() - 1, [](QChar ch) {
        return ch.isLetterOrNumber() || ch == QLatin1Char('#');
      })) {
    return false;
  }
  return std::count_if(trimmed.cbegin(), trimmed.cend(),
                       [](QChar ch) { return ch.isLetterOrNumber(); }) >= 2;
}

// The names on the page nearest to what a find looked for, as a sentence;
// empty when nothing is near.
QString closestNames(const SnapshotView &view, const QString &needle) {
  if (needle.isEmpty()) {
    return {};
  }
  struct Near {
    QString name;
    double similarity{0.0};
  };
  QVector<Near> near;
  QSet<QString> seen;
  const auto consider = [&needle, &near, &seen](const QString &candidate) {
    if (!isUsefulClosestName(candidate)) {
      return;
    }
    const QString norm = normalized(candidate);
    if (norm.isEmpty() || seen.contains(norm)) {
      return;
    }
    seen.insert(norm);
    const double similarity = pairSimilarity(norm, needle);
    if (similarity > 0.0) {
      near.append({candidate, similarity});
    }
  };
  for (const SnapshotLine &line : view.lines) {
    if (!line.name.isEmpty()) {
      consider(line.name);
    } else if (!line.placeholder.isEmpty()) {
      consider(line.placeholder);
    }
  }
  std::stable_sort(near.begin(), near.end(), [](const Near &a, const Near &b) {
    return a.similarity > b.similarity;
  });
  QStringList names;
  for (qsizetype i = 0; i < std::min(near.size(), kClosestNames); ++i) {
    names.append(QLatin1Char('"') + near.at(i).name + QLatin1Char('"'));
  }
  return names.isEmpty()
             ? QString()
             : QStringLiteral("Closest names: ") +
                   names.join(QStringLiteral(", ")) + QStringLiteral(". ");
}

// How a find names what it looked for, in its own replies.
QString describeFind(const FindQuery &query) {
  if (query.text.isEmpty() && query.regex.isEmpty() && !query.role.isEmpty()) {
    return QStringLiteral("role ") + query.role;
  }
  QString what =
      !query.regex.isEmpty()
          ? QStringLiteral("regex /") + query.regex + QLatin1Char('/')
          : (query.natural ? QStringLiteral("query \"")
                           : QStringLiteral("text \"")) +
                query.text + QLatin1Char('"');
  if (!query.role.isEmpty()) {
    what += QStringLiteral(" with role ") + query.role;
  }
  return what;
}

} // namespace

bool commandIsTabScoped(const QString &cmd) {
  return tabScopedCommands().contains(cmd);
}

bool toolTakesProfile(const QString &tool) { return takesProfile(tool); }

bool toolTakesTab(const QString &tool) {
  const auto spec = commandSpecs().constFind(tool);
  return spec != commandSpecs().constEnd() && acceptsTabId(spec->m_cmd);
}

bool tabIdFromJson(const QJsonValue &value, qint64 *out) {
  qint64 id = 0;
  if (!asBackendId(value, &id) || id > std::numeric_limits<int>::max()) {
    return false;
  }
  *out = id;
  return true;
}

qsizetype estimateSnapshotOutlineSize(const SnapshotView &view) {
  return std::accumulate(
      view.lines.cbegin(), view.lines.cend(), view.notes.size(),
      [](qsizetype sum, const SnapshotLine &line) {
        return sum + indentFor(line.depth).size() + line.text.size() + 1;
      });
}

QString buildSnapshotOutline(const SnapshotView &view) {
  const qsizetype total_chars = estimateSnapshotOutlineSize(view);
  QString outline;
  outline.reserve(total_chars);
  for (const SnapshotLine &line : view.lines) {
    outline.append(indentFor(line.depth));
    outline.append(line.text);
    outline.append(QLatin1Char('\n'));
  }
  outline.append(view.notes);
  return outline;
}

namespace {

// The origin of a page-supplied address, "" when it has none to speak of.
QString originOfUrl(const QString &raw) {
  const QUrl url(raw);
  if (!url.isValid() || url.host().isEmpty()) {
    return {};
  }
  const QString port =
      url.port() < 0 ? QString() : QStringLiteral(":%1").arg(url.port());
  return url.scheme() + QStringLiteral("://") + url.host() + port;
}

// How many inline frames one capture may bring: a bound on work a reply
// decides, well above the extension's own.
constexpr qsizetype kMaxInlineFrames = 64;

// Turns a capture's records into lines and refs: the page's own, and those of
// each inline frame under the <iframe> that holds it.
class CaptureReader {
public:
  CaptureReader(SnapshotView view, SnapshotRenderOptions options,
                qint64 first_new_ref)
      : view_(std::move(view)),
        max_nodes_(options.max_nodes > 0 ? options.max_nodes : kMaxNodes),
        options_(std::move(options)),
        next_ref_(std::max<qint64>(first_new_ref, 1) - 1) {}

  void read(const QJsonObject &capture,
            const QHash<qint64, QString> &carried_by_backend) {
    // The extension caps its own node walk and marks the capture truncated;
    // honor that marker so the model is told the outline is partial even
    // though our local emitted count never reaches the cap for an
    // already-capped capture. A page-derived bool consumed only to append a
    // fixed literal note -- no injection surface.
    truncated_ = capture.value(QStringLiteral("truncated")).toBool();
    reserve(carried_by_backend);
    for (const QHash<qint64, QString> &refs : options_.frame_refs) {
      reserve(refs);
    }
    const QJsonArray frames = capture.value(QStringLiteral("frames")).toArray();
    for (qsizetype i = 0; i < std::min(frames.size(), kMaxInlineFrames); ++i) {
      const QJsonObject frame = frames.at(i).toObject();
      Frame held;
      held.id = frameId(frame, QStringLiteral("frameId"));
      held.parent = frameId(frame, QStringLiteral("parentFrameId"));
      held.origin = originOfUrl(frame.value(QStringLiteral("url")).toString());
      held.nodes = frame.value(QStringLiteral("nodes")).toArray();
      if (held.id.isEmpty()) {
        continue;
      }
      truncated_ =
          truncated_ || frame.value(QStringLiteral("truncated")).toBool();
      (void)asBackendId(frame.value(QStringLiteral("ownerBackendNodeId")),
                        &held.owner);
      frames_.append(std::move(held));
    }
    const QJsonArray nodes = capture.value(QStringLiteral("nodes")).toArray();
    raw_.reserve(std::min<qsizetype>(nodes.size(), max_nodes_));
    view_.ref_entries.reserve(std::min<qsizetype>(nodes.size(), max_nodes_));
    open(nodes, view_.frame_id, carried_by_backend, -1);
    readOpen();
    // A frame whose <iframe> did not make the capture is still part of the
    // page: it follows what did.
    for (qsizetype i = 0; i < frames_.size(); ++i) {
      if (!frames_.at(i).placed) {
        place(i, -1);
        readOpen();
      }
    }
  }

  [[nodiscard]] bool truncated() const { return truncated_; }
  [[nodiscard]] const QVector<RawLine> &lines() const { return raw_; }
  [[nodiscard]] QJsonObject takeRefIndex() { return std::move(ref_index_); }
  /// The view handed in, with the refs found: ask for it last.
  [[nodiscard]] SnapshotView takeView() { return std::move(view_); }

private:
  struct Frame {
    QString id;
    QString parent;
    QString origin;
    QJsonArray nodes;
    qint64 owner{0};
    bool placed{false};
  };
  // Track the open ancestor stack over ORIGINAL capture depths BEFORE dropping
  // non-renderable nodes, so children of a dropped container attach to the
  // nearest kept ancestor rather than falsely nesting under an earlier
  // sibling.
  struct OpenAncestor {
    int orig_depth{0};
    qsizetype raw_idx{-1};
  };
  // One document part way through: the page, or a frame met inside it, whose
  // records all go in before the page's next one.
  struct Document {
    QJsonArray nodes;
    QString frame_id;
    QHash<qint64, QString> carried;
    qsizetype holder{-1};
    qsizetype next{0};
    QSet<qint64> seen_backend_ids;
    QVector<OpenAncestor> ancestors;
  };

  static QString frameId(const QJsonObject &frame, const QString &key) {
    return oneLine(frame.value(key).toString(), kMaxFrameIdChars);
  }

  // Reserved whether or not that node is still here: a fresh number that
  // collided with a carried ref appearing later in the document would hand two
  // nodes the same name.
  void reserve(const QHash<qint64, QString> &carried) {
    for (const QString &ref : carried) {
      taken_.insert(ref);
    }
  }

  void open(const QJsonArray &nodes, const QString &frame_id,
            const QHash<qint64, QString> &carried, qsizetype holder) {
    Document document;
    document.nodes = nodes;
    document.frame_id = frame_id;
    document.carried = carried;
    document.holder = holder;
    documents_.append(std::move(document));
  }

  void place(qsizetype at, qsizetype holder) {
    frames_[at].placed = true;
    const Frame frame = frames_.at(at);
    if (holder >= 0 && !frame.origin.isEmpty()) {
      raw_[holder].state_suffix +=
          QStringLiteral("(from %1)").arg(frame.origin);
    }
    open(frame.nodes, frame.id, options_.frame_refs.value(frame.id), holder);
  }

  // Place the frames held by the <iframe> just read, under it -- or, when that
  // element shows nothing of itself, where it stood.
  void placeHeldBy(const QString &frame_id, qint64 owner, qsizetype holder) {
    // Last first: the one opened last is the one read next.
    for (qsizetype i = frames_.size() - 1; i >= 0; --i) {
      const Frame &frame = frames_.at(i);
      if (!frame.placed && frame.owner == owner && frame.parent == frame_id) {
        place(i, holder);
      }
    }
  }

  // Read every open document to its end. A frame opened on the way is read
  // before the rest of the document it stands in, so its lines land there. The
  // documents wait in a list, not in calls within calls: how deep a page nests
  // its frames is the page's choice, and must not decide how much stack this
  // takes.
  void readOpen() {
    while (!documents_.isEmpty()) {
      if (documents_.last().next >= documents_.last().nodes.size()) {
        documents_.removeLast();
        continue;
      }
      if (scanned_ >= kMaxScanNodes || !readNextNode(documents_.last())) {
        // A capture padded past a bound: stop and tell the model the outline
        // is partial rather than iterate an attacker-chosen node count.
        truncated_ = true;
        documents_.clear();
      }
    }
  }

  // The document's next record; false when there is no room for it.
  // @p document may have moved once this returns.
  bool readNextNode(Document &document) {
    ++scanned_;
    const QJsonObject node = document.nodes.at(document.next++).toObject();
    const int orig_depth =
        std::max(0, node.value(QStringLiteral("depth")).toInt(0));
    QVector<OpenAncestor> &ancestors = document.ancestors;
    while (!ancestors.isEmpty() && ancestors.last().orig_depth >= orig_depth) {
      ancestors.removeLast();
    }
    const qsizetype kept_parent =
        ancestors.isEmpty() ? document.holder : ancestors.last().raw_idx;
    qint64 backend_id = 0;
    const bool has_backend =
        asBackendId(node.value(QStringLiteral("backendNodeId")), &backend_id);
    const bool interactable =
        node.value(QStringLiteral("interactable")).toBool();
    const QString name =
        escapeName(node.value(QStringLiteral("name")).toString());
    qsizetype shown_at = kept_parent;
    if (nodeIsRenderable(node, interactable, name)) {
      if (emitted_ >= max_nodes_) {
        return false;
      }
      const bool repeated = document.seen_backend_ids.contains(backend_id);
      shown_at = appendRecord(node, name, interactable, document.frame_id,
                              has_backend && !repeated ? backend_id : 0,
                              document.carried, kept_parent);
      if (has_backend && !raw_.at(shown_at).ref.isEmpty()) {
        document.seen_backend_ids.insert(backend_id);
      }
    }
    ancestors.append({orig_depth, shown_at});
    if (has_backend && !frames_.isEmpty()) {
      const QString frame_id = document.frame_id;
      placeHeldBy(frame_id, backend_id, shown_at);
    }
    return true;
  }

  // One record as a line, returning where it went. @p backend_id is 0 for a
  // node that cannot take a ref.
  qsizetype appendRecord(const QJsonObject &node, const QString &name,
                         bool interactable, const QString &frame_id,
                         qint64 backend_id, QHash<qint64, QString> &carried,
                         qsizetype kept_parent) {
    const QString role =
        sanitizeRole(node.value(QStringLiteral("role")).toString());
    // An interactable OR value-bearing node, or a container, with a valid
    // unique integer backendNodeId gets a ref; otherwise it is shown for
    // context but cannot be acted on.
    QString ref;
    if (backend_id != 0 && nodeIsRefWorthy(node, interactable)) {
      ref = carried.take(backend_id);
      if (ref.isEmpty()) {
        // Only a node never seen takes a new number, and it steps over every
        // name a carried ref has reserved. The carried name itself is already
        // in `taken_`, so this must not be a plain "while taken" over both --
        // that would throw away the very ref this is here to preserve.
        ref = QStringLiteral("e%1").arg(++next_ref_);
        while (taken_.contains(ref)) {
          ref = QStringLiteral("e%1").arg(++next_ref_);
        }
      }
      taken_.insert(ref);
      view_.highest_ref = std::max(view_.highest_ref, refNumber(ref));
      ++view_.element_count;
      view_.ref_entries.append({ref, RefEntry{.backend_node_id = backend_id,
                                              .role = role,
                                              .name = name,
                                              .tab_id = 0,
                                              .frame_id = frame_id,
                                              .frame_document = {},
                                              .has_tab_id = false,
                                              .tab_id_valid = true}});
      if (options_.build_json_ref_index) {
        QJsonObject entry_json{{QStringLiteral("backendNodeId"), backend_id},
                               {QStringLiteral("role"), role},
                               {QStringLiteral("name"), name}};
        if (!frame_id.isEmpty()) {
          entry_json.insert(QStringLiteral("frameId"), frame_id);
        }
        ref_index_.insert(ref, entry_json);
      }
    }
    const int kept_depth =
        kept_parent < 0 ? 0 : raw_.at(kept_parent).raw_depth + 1;
    const qsizetype at = raw_.size();
    raw_.append(
        {node, role, name, ref, stateSuffix(node), kept_depth, interactable});
    ++emitted_;
    return at;
  }

  SnapshotView view_;
  int max_nodes_;
  SnapshotRenderOptions options_;
  // The last number issued; the first new node takes the one after it. Never
  // below e1, and never below the caller's floor, so a name the session issued
  // earlier and has since dropped cannot come back on a different node.
  qint64 next_ref_;
  QSet<QString> taken_;
  QVector<Frame> frames_;
  QVector<Document> documents_;
  QVector<RawLine> raw_;
  QJsonObject ref_index_;
  int emitted_{0};
  int scanned_{0};
  bool truncated_{false};
};

} // namespace

SnapshotView renderSnapshot(const QJsonObject &capture) {
  return renderSnapshot(capture, QHash<qint64, QString>{}, 1,
                        SnapshotRenderOptions{});
}

SnapshotView renderSnapshot(const QJsonObject &capture,
                            const QJsonObject &carried_index) {
  return renderSnapshot(capture, carried_index, 1);
}

SnapshotView renderSnapshot(const QJsonObject &capture,
                            const QJsonObject &carried_index,
                            qint64 first_new_ref) {
  QHash<qint64, QString> carried;
  carried.reserve(carried_index.size());
  for (auto it = carried_index.constBegin(); it != carried_index.constEnd();
       ++it) {
    qint64 carried_id = 0;
    if (asBackendId(
            it.value().toObject().value(QStringLiteral("backendNodeId")),
            &carried_id)) {
      carried.insert(carried_id, it.key());
    }
  }
  return renderSnapshot(capture, carried, first_new_ref,
                        SnapshotRenderOptions{});
}

SnapshotView renderSnapshot(const QJsonObject &capture,
                            const QHash<qint64, QString> &carried_by_backend,
                            qint64 first_new_ref,
                            const SnapshotRenderOptions &options) {
  SnapshotView view;
  view.url =
      oneLine(capture.value(QStringLiteral("url")).toString(), kMaxUrlChars);
  view.title = oneLine(capture.value(QStringLiteral("title")).toString(),
                       kMaxTitleChars);
  view.frame_id = oneLine(capture.value(QStringLiteral("frameId")).toString(),
                          kMaxFrameIdChars);
  view.positions = capture.value(QStringLiteral("viewport")).isObject();
  view.partial = capture.value(QStringLiteral("partial")).toBool();
  for (const QJsonValue at : capture.value(QStringLiteral("exact")).toArray()) {
    view.exact.append(at.toInt(-1));
  }

  // A ref names a NODE, not a position. The outline is rebuilt on every
  // snapshot, and numbering purely by document order means an element that
  // gains a ref-worthy sibling above it answers to a different ref in the next
  // snapshot -- while every ref the model is still holding resolves silently,
  // to the wrong element. The previous snapshot's index is therefore carried in
  // by backendNodeId: a node seen before keeps the ref it was issued, and only
  // a genuinely new node takes a new number.
  CaptureReader reader(std::move(view), options, first_new_ref);
  reader.read(capture, carried_by_backend);
  view = reader.takeView();
  view.truncated = reader.truncated();
  QString notes;
  if (view.truncated) {
    notes += QStringLiteral(
        "  ... (more elements omitted; the page is very large: browser_find "
        "searches what was captured, browser_snapshot ref reads one part)\n");
  }
  // Frames the capture does not have are named, so the model can look into them
  // rather than treat the snapshot as the whole page.
  appendOmittedFramesNote(capture, notes);

  view.lines = slimLines(reader.lines());
  view.notes = std::move(notes);
  if (options.build_outline) {
    view.outline = buildSnapshotOutline(view);
  }
  if (options.build_json_ref_index) {
    view.ref_index = reader.takeRefIndex();
  }
  return view;
}

void markNewRefs(SnapshotView *view, const QSet<QString> &known) {
  for (SnapshotLine &line : view->lines) {
    if (line.ref.isEmpty() || known.contains(line.ref)) {
      continue;
    }
    // Compute the exact ref tag offset from nodeLineText's structure
    // ("- <role>" + optional " \"<name>\"" + " [ref=<ref>]") so a spoofed
    // "[ref=eN]" substring inside the element's name or value is never matched.
    const qsizetype expected_pos =
        2 + line.role.size() + (line.name.isEmpty() ? 0 : line.name.size() + 3);
    const QString tag = QStringLiteral(" [ref=") + line.ref + QLatin1Char(']');
    if (expected_pos >= 0 && expected_pos + tag.size() <= line.text.size() &&
        QStringView(line.text).sliced(expected_pos, tag.size()) == tag) {
      line.text.insert(expected_pos + 1, QLatin1Char('*'));
    }
  }
  const qsizetype total_chars = std::accumulate(
      view->lines.cbegin(), view->lines.cend(), view->notes.size(),
      [](qsizetype sum, const SnapshotLine &line) {
        return sum + indentFor(line.depth).size() + line.text.size() + 1;
      });
  QString outline;
  outline.reserve(total_chars);
  for (const SnapshotLine &line : view->lines) {
    outline.append(indentFor(line.depth));
    outline.append(line.text);
    outline.append(QLatin1Char('\n'));
  }
  outline.append(view->notes);
  view->outline = std::move(outline);
}

namespace {

// The most lines two captures may differ by, and the most text it may take to
// say so, before the outline is shown instead.
constexpr int kMaxDiffLines = 400;
constexpr qsizetype kMaxDiffChars = 6000;

// Which lines of two captures are the same line: the longest run of lines, in
// order, that both have (Myers' O(ND) comparison, after the matching ends are
// set aside). Not `matched` when they differ by more than kMaxDiffLines. A
// capture that was cut short is matched up to its cut: what the other one has
// past there is no difference.
class LineMatch {
public:
  LineMatch(const CapturedLines &before, const CapturedLines &after)
      : kept_before_(before.lines.size(), false),
        kept_after_(after.lines.size(), false), before_cut_(before.truncated),
        after_cut_(after.truncated) {
    const auto same = [&before, &after](qsizetype was, qsizetype is) {
      return before.lines.at(was).text == after.lines.at(is).text;
    };
    qsizetype start = 0;
    qsizetype end_before = before.lines.size();
    qsizetype end_after = after.lines.size();
    while (start < end_before && start < end_after && same(start, start)) {
      keep(start, start);
      ++start;
    }
    while (!before_cut_ && !after_cut_ && end_before > start &&
           end_after > start && same(end_before - 1, end_after - 1)) {
      keep(--end_before, --end_after);
    }
    matched_ = compare(before.lines.sliced(start, end_before - start),
                       after.lines.sliced(start, end_after - start), start);
  }

  // Which lines of each capture are in the other as well.
  const QVector<bool> &keptBefore() const { return kept_before_; }
  const QVector<bool> &keptAfter() const { return kept_after_; }
  // False when they differ in more lines than are worth comparing.
  bool matched() const { return matched_; }

private:
  QVector<bool> kept_before_;
  QVector<bool> kept_after_;
  bool matched_{false};
  bool before_cut_;
  bool after_cut_;

  void keep(qsizetype in_before, qsizetype in_after) {
    kept_before_[in_before] = true;
    kept_after_[in_after] = true;
  }

  // reached[k + kMaxDiffLines + 1] is how far into @p from the best path on
  // diagonal k gets; one such row is kept for every number of differing lines,
  // and the path is read back from them.
  bool compare(const QVector<SnapshotLine> &from,
               const QVector<SnapshotLine> &to, qsizetype start) {
    // Both are read to the end, or one is and the other was cut there.
    const auto finished = [this, &from, &to](qsizetype x, qsizetype y) {
      const bool all_before = x == from.size();
      const bool all_after = y == to.size();
      return x <= from.size() && y <= to.size() &&
             ((all_before && all_after) || (all_before && before_cut_) ||
              (all_after && after_cut_));
    };
    const auto slot = [](qsizetype diagonal) {
      return diagonal + kMaxDiffLines + 1;
    };
    QVector<qsizetype> reached(2 * kMaxDiffLines + 3, 0);
    QVector<QVector<qsizetype>> rows;
    for (qsizetype differing = 0; differing <= kMaxDiffLines; ++differing) {
      rows.append(reached);
      for (qsizetype k = -differing; k <= differing; k += 2) {
        const bool down = k == -differing ||
                          (k != differing &&
                           reached.at(slot(k - 1)) < reached.at(slot(k + 1)));
        qsizetype x =
            down ? reached.at(slot(k + 1)) : reached.at(slot(k - 1)) + 1;
        while (x < from.size() && x - k < to.size() &&
               from.at(x).text == to.at(x - k).text) {
          ++x;
        }
        reached[slot(k)] = x;
        if (finished(x, x - k)) {
          readBack(rows, x, x - k, start);
          return true;
        }
      }
    }
    return false;
  }

  void readBack(const QVector<QVector<qsizetype>> &rows, qsizetype x,
                qsizetype y, qsizetype start) {
    for (qsizetype differing = rows.size() - 1; differing >= 0; --differing) {
      const QVector<qsizetype> &reached = rows.at(differing);
      const auto at = [&reached](qsizetype diagonal) {
        return reached.at(diagonal + kMaxDiffLines + 1);
      };
      const qsizetype k = x - y;
      const bool down =
          k == -differing || (k != differing && at(k - 1) < at(k + 1));
      const qsizetype from_k = down ? k + 1 : k - 1;
      const qsizetype from_x = differing == 0 ? 0 : at(from_k);
      const qsizetype from_y = differing == 0 ? 0 : from_x - from_k;
      while (x > from_x && y > from_y) {
        --x;
        --y;
        keep(start + x, start + y);
      }
      x = from_x;
      y = from_y;
    }
  }
};

// Writes the differences between two captures, once their lines are matched.
class ChangeWriter {
public:
  ChangeWriter(CapturedLines before, CapturedLines after, LineMatch match)
      : before_(std::move(before)), after_(std::move(after)),
        match_(std::move(match)), end_before_(before_.lines.size()),
        end_after_(after_.lines.size()) {
    // Past the end of a capture that was cut short nothing is known.
    if (after_.truncated) {
      end_before_ = match_.keptBefore().lastIndexOf(true) + 1;
    }
    if (before_.truncated) {
      end_after_ = match_.keptAfter().lastIndexOf(true) + 1;
    }
    for (qsizetype i = 0; i < end_before_; ++i) {
      if (!match_.keptBefore().at(i) && !before_.lines.at(i).ref.isEmpty()) {
        gone_refs_.insert(before_.lines.at(i).ref);
      }
    }
    for (qsizetype i = 0; i < end_after_; ++i) {
      if (!match_.keptAfter().at(i) &&
          gone_refs_.contains(after_.lines.at(i).ref)) {
        changed_refs_.insert(after_.lines.at(i).ref);
      }
    }
  }

  QString write() {
    countInside();
    qsizetype was = 0;
    qsizetype is = 0;
    while (was < end_before_ || is < end_after_) {
      if (was < end_before_ && !match_.keptBefore().at(was)) {
        writeGone(was++);
      } else if (is < end_after_ && !match_.keptAfter().at(is)) {
        writeNew(is++);
      } else {
        ++was;
        ++is;
      }
    }
    const QString cut =
        before_.truncated || after_.truncated
            ? QStringLiteral("(the page is larger than one capture: changes "
                             "further down are not listed)\n")
            : QString();
    if (new_ + changed_ + gone_ == 0) {
      return QStringLiteral("nothing changed since the last look at it\n") +
             cut;
    }
    return QStringLiteral("changed since the last look at it: %1 new (+), %2 "
                          "changed (~), %3 gone (-)\n")
               .arg(new_)
               .arg(changed_)
               .arg(gone_) +
           text_ + cut;
  }

private:
  // What went with an element is counted beside it, not listed.
  void countInside() {
    root_of_.resize(end_before_);
    for (qsizetype i = 0; i < end_before_; ++i) {
      const qsizetype up = before_.lines.at(i).parent;
      const bool inside = isGone(i) && up >= 0 && isGone(up);
      root_of_[i] = inside ? root_of_.at(up) : i;
      if (inside) {
        ++inside_[root_of_.at(i)];
      }
    }
  }

  [[nodiscard]] bool isGone(qsizetype at) const {
    return at < end_before_ && !match_.keptBefore().at(at) &&
           !changed_refs_.contains(before_.lines.at(at).ref);
  }

  void writeGone(qsizetype at) {
    if (!isGone(at)) {
      return; // written where it is now
    }
    ++gone_;
    if (root_of_.at(at) != at) {
      return;
    }
    writePlace(before_.lines, match_.keptBefore(), at);
    text_ += before_.lines.at(at).text; // starts with "- " as it is
    const int inside = inside_.value(at);
    if (inside > 0) {
      text_ += QStringLiteral(" and %1 in it").arg(inside);
    }
    text_ += QLatin1Char('\n');
  }

  void writeNew(qsizetype at) {
    const SnapshotLine &line = after_.lines.at(at);
    const bool changed = changed_refs_.contains(line.ref);
    ++(changed ? changed_ : new_);
    const int depth = writePlace(after_.lines, match_.keptAfter(), at);
    text_ += QLatin1Char(changed ? '~' : '+');
    text_ += QString(qsizetype{2} * depth, QLatin1Char(' '));
    text_ += QStringView(line.text).sliced(1);
    text_ += QLatin1Char('\n');
  }

  // Name the element that stood still around this line, unless it is the one
  // named last. Returns how many levels below it the line is.
  int writePlace(const QVector<SnapshotLine> &lines, const QVector<bool> &kept,
                 qsizetype at) {
    qsizetype up = lines.at(at).parent;
    int between = 0;
    while (up >= 0 && !kept.at(up)) {
      up = lines.at(up).parent;
      ++between;
    }
    const QString place = up < 0 ? QStringLiteral("in the page:\n")
                                 : QStringLiteral("in ") +
                                       lines.at(up).text.sliced(2) +
                                       QStringLiteral(":\n");
    if (place != place_) {
      text_ += place;
      place_ = place;
    }
    return between;
  }

  CapturedLines before_;
  CapturedLines after_;
  LineMatch match_;
  qsizetype end_before_{0};
  qsizetype end_after_{0};
  QSet<QString> gone_refs_;
  QSet<QString> changed_refs_;
  QVector<qsizetype> root_of_;
  QHash<qsizetype, int> inside_;
  QString text_;
  QString place_;
  int new_{0};
  int changed_{0};
  int gone_{0};
};

} // namespace

std::optional<QString> outlineChanges(const CapturedLines &before,
                                      const CapturedLines &after) {
  LineMatch match(before, after);
  if (!match.matched()) {
    return std::nullopt;
  }
  QString text = ChangeWriter(before, after, std::move(match)).write();
  if (text.size() > kMaxDiffChars) {
    return std::nullopt;
  }
  return text;
}

QString outlineOptionsFrom(const QJsonObject &arguments, OutlineOptions *out) {
  OutlineOptions options;
  options.ref = arguments.value(QStringLiteral("ref")).toString();
  if (arguments.contains(QStringLiteral("depth"))) {
    const int depth = arguments.value(QStringLiteral("depth")).toInt(-1);
    if (depth < 0 || depth > kMaxOutlineDepth) {
      return QStringLiteral("depth must be between 0 and %1.")
          .arg(kMaxOutlineDepth);
    }
    options.depth = depth;
  }
  if (arguments.contains(QStringLiteral("filter"))) {
    const QString filter = arguments.value(QStringLiteral("filter")).toString();
    if (!isOutlineFilter(filter)) {
      return QStringLiteral("filter must be ") + kOutlineFilters +
             QLatin1Char('.');
    }
    options.changes = filter == QLatin1String("changes");
    if (options.changes && (!options.ref.isEmpty() || options.depth >= 0)) {
      return QStringLiteral("filter \"changes\" is about the whole page: give "
                            "no ref or depth with it.");
    }
    options.filter =
        options.changes || filter == QLatin1String("all") ? QString() : filter;
  }
  if (arguments.contains(QStringLiteral("max_chars"))) {
    const int max_chars = arguments.value(QStringLiteral("max_chars")).toInt(0);
    if (max_chars < kMinOutlineChars || max_chars > kMaxOutlineChars) {
      return QStringLiteral("max_chars must be between %1 and %2.")
          .arg(kMinOutlineChars)
          .arg(kMaxOutlineChars);
    }
    options.max_chars = max_chars;
  }
  *out = std::move(options);
  return {};
}

// Project a captured SnapshotView into a filtered, depth-bounded, and
// character-capped outline string (optionally scoped to a single ref subtree).
Outline renderOutline(const SnapshotView &view, const OutlineOptions &options) {
  Outline out;
  const qsizetype count = view.lines.size();
  out.total = static_cast<int>(count);
  QVector<bool> chosen(count, true);
  int base = 0;
  // When scoped to a container ref, restrict selection to that subtree and
  // report subtree totals rather than whole-page counts.
  if (!options.ref.isEmpty()) {
    const auto root = std::find_if(view.lines.cbegin(), view.lines.cend(),
                                   [&options](const SnapshotLine &line) {
                                     return line.ref == options.ref;
                                   });
    if (root == view.lines.cend()) {
      out.error = QStringLiteral("Element ref '") + options.ref +
                  QStringLiteral("' is not shown on the page any more; call "
                                 "browser_snapshot without ref, or "
                                 "browser_find.");
      return out;
    }
    const qsizetype at = root - view.lines.cbegin();
    base = root->depth;
    qsizetype end = at + 1;
    while (end < count && view.lines.at(end).depth > base) {
      ++end;
    }
    out.scoped_ref = true;
    out.total = static_cast<int>(end - at);
    for (qsizetype i = 0; i < count; ++i) {
      chosen.replace(i, i >= at && i < end);
    }
  }
  qsizetype off_screen = 0;
  if (options.filter == QLatin1String("viewport") && !view.positions) {
    out.error = QStringLiteral(
        "This Chrome extension is older than the server and does not say "
        "where elements are, so filter \"viewport\" cannot be applied. Reload "
        "Chrome Control MCP at chrome://extensions, or use filter "
        "\"interactive\".");
    return out;
  }
  // Apply depth and visibility/interactivity filters over the selected range.
  for (qsizetype i = 0; i < count; ++i) {
    const SnapshotLine &line = view.lines.at(i);
    if (!chosen.at(i)) {
      continue;
    }
    if (options.depth >= 0 && line.depth - base > options.depth) {
      chosen.replace(i, false);
    } else if (options.filter == QLatin1String("interactive")) {
      chosen.replace(i, !line.ref.isEmpty() || roleIsHeading(line.role));
    } else if (options.filter == QLatin1String("viewport") && line.offscreen) {
      chosen.replace(i, false);
      ++off_screen;
    }
  }
  // Re-attach each surviving line to its nearest kept ancestor so indentation
  // stays contiguous after pruned wrappers or filtered-out levels.
  QVector<OutlineEntry> entries;
  QVector<qsizetype> entry_of(count, -1);
  for (qsizetype i = 0; i < count; ++i) {
    if (!chosen.at(i)) {
      continue;
    }
    qsizetype up = view.lines.at(i).parent;
    while (up >= 0 && !chosen.at(up)) {
      up = view.lines.at(up).parent;
    }
    OutlineEntry entry;
    entry.line = i;
    entry.parent = up < 0 ? -1 : entry_of.at(up);
    entry.depth = up < 0 ? 0 : entries.at(entry_of.at(up)).depth + 1;
    const QStringView indent = indentFor(entry.depth);
    entry.rendered.reserve(indent.size() + view.lines.at(i).text.size() + 1);
    entry.rendered.append(indent);
    entry.rendered.append(view.lines.at(i).text);
    entry.rendered.append(QLatin1Char('\n'));
    entry_of.replace(i, entries.size());
    entries.append(std::move(entry));
  }
  out.shown = static_cast<int>(entries.size());
  out.elements = static_cast<int>(std::count_if(
      entries.cbegin(), entries.cend(), [&view](const OutlineEntry &e) {
        return !view.lines.at(e.line).ref.isEmpty();
      }));
  const qsizetype total_chars =
      std::accumulate(entries.cbegin(), entries.cend(), qsizetype{0},
                      [](qsizetype sum, const OutlineEntry &entry) {
                        return sum + entry.rendered.size();
                      });
  // Assemble final text, eliding regions by viewport priority when over budget,
  // and append off-screen and capture-level notes.
  QString text;
  text.reserve(total_chars);
  for (const OutlineEntry &entry : entries) {
    text.append(entry.rendered);
  }
  if (options.max_chars > 0 && text.size() > options.max_chars) {
    text = elideOutline(entries, view, options.max_chars);
  }
  if (off_screen > 0) {
    text += QStringLiteral("  ... (%1 lines off-screen: browser_snapshot "
                           "without filter, or browser_find)\n")
                .arg(off_screen);
  }
  out.text = text + view.notes;
  return out;
}

QString findQueryFrom(const QJsonObject &arguments, FindQuery *out) {
  FindQuery query;
  const QString text =
      arguments.value(QStringLiteral("text")).toString().trimmed();
  const QString phrase =
      arguments.value(QStringLiteral("query")).toString().trimmed();
  const QString pattern = arguments.value(QStringLiteral("regex")).toString();
  const bool has_queries = arguments.contains(QStringLiteral("queries"));
  const QString role =
      arguments.value(QStringLiteral("role")).toString().trimmed().toLower();
  const int given =
      static_cast<int>(!text.isEmpty()) + static_cast<int>(!phrase.isEmpty()) +
      static_cast<int>(!pattern.isEmpty()) + static_cast<int>(has_queries);
  if (given == 0 && role.isEmpty()) {
    return QStringLiteral(
        "browser_find needs one of text (the words to look for), query (the "
        "same as a phrase, where a role word such as \"button\" or \"link\" "
        "filters by role), queries (1-10 phrases in one capture), regex (a "
        "pattern), or role.");
  }
  if (given > 1) {
    return QStringLiteral(
        "Give browser_find one of text, query, queries or regex, not several.");
  }
  if (has_queries) {
    const QJsonValue qval = arguments.value(QStringLiteral("queries"));
    if (!qval.isArray()) {
      return QStringLiteral("queries must be an array of non-empty strings.");
    }
    const QJsonArray arr = qval.toArray();
    if (arr.isEmpty() || arr.size() > kMaxFindQueries) {
      return QStringLiteral("queries must hold 1 to %1 phrases.")
          .arg(kMaxFindQueries);
    }
    for (const QJsonValue entry : arr) {
      if (!entry.isString()) {
        return QStringLiteral("queries must be an array of non-empty strings.");
      }
      const QString item = entry.toString().trimmed();
      if (item.isEmpty()) {
        return QStringLiteral("queries must be an array of non-empty strings.");
      }
      if (item.size() > kMaxFindTextChars) {
        return QStringLiteral(
                   "browser_find takes at most %1 characters; look for a "
                   "shorter part of the name.")
            .arg(kMaxFindTextChars);
      }
      query.queries.append(item);
    }
  } else {
    query.text = text.isEmpty() ? phrase : text;
    query.natural = !phrase.isEmpty();
    query.regex = pattern;
    if (query.text.size() > kMaxFindTextChars ||
        query.regex.size() > kMaxFindTextChars) {
      return QStringLiteral(
                 "browser_find takes at most %1 characters; look for a shorter "
                 "part of the name.")
          .arg(kMaxFindTextChars);
    }
    if (!query.regex.isEmpty()) {
      QString regex_error;
      if (!compileFindRegex(query.regex, &regex_error).has_value()) {
        return regex_error;
      }
    }
  }
  query.role = role;
  if (query.role.size() > kMaxFindRoleChars) {
    return QStringLiteral("role takes at most %1 characters.")
        .arg(kMaxFindRoleChars);
  }
  if (arguments.contains(QStringLiteral("include"))) {
    const QJsonValue inc = arguments.value(QStringLiteral("include"));
    if (!inc.isArray()) {
      return QStringLiteral("include must be an array (e.g. [\"href\"]).");
    }
    const QJsonArray inc_arr = inc.toArray();
    for (const QJsonValue entry : inc_arr) {
      if (!entry.isString() || entry.toString() != QLatin1String("href")) {
        return QStringLiteral("include supports only \"href\".");
      }
      query.include_href = true;
    }
  }
  if (arguments.contains(QStringLiteral("max_results"))) {
    const int max_results =
        arguments.value(QStringLiteral("max_results")).toInt(0);
    if (max_results < 1 || max_results > kMaxFindResults) {
      return QStringLiteral("max_results must be between 1 and %1.")
          .arg(kMaxFindResults);
    }
    query.max_results = max_results;
  }
  *out = std::move(query);
  return {};
}

namespace {

// The nearest thing around a line, other than the containers findContext()
// names, that has a name.
QString holderHint(const SnapshotView &view, qsizetype at) {
  for (qsizetype up = view.lines.at(at).parent; up >= 0;
       up = view.lines.at(up).parent) {
    const SnapshotLine &anc = view.lines.at(up);
    if (!anc.name.isEmpty() && !roleIsContext(anc.role)) {
      return QStringLiteral("near: \"") + anc.name.left(60) + QLatin1Char('"');
    }
  }
  return {};
}

// Short nearby label (nearest named non-context ancestor or preceding heading/
// text) used to distinguish duplicate matches like two identical "Reply"
// buttons.
QString disambiguatingHint(const SnapshotView &view, qsizetype at) {
  QString holder = holderHint(view, at);
  if (!holder.isEmpty()) {
    return holder;
  }
  const qsizetype start = std::max<qsizetype>(0, at - 6);
  for (qsizetype i = at - 1; i >= start; --i) {
    const SnapshotLine &prev = view.lines.at(i);
    if ((roleIsHeading(prev.role) || prev.role == QLatin1String("statictext") ||
         prev.role == QLatin1String("link")) &&
        !prev.name.isEmpty() && prev.name != view.lines.at(at).name) {
      return QStringLiteral("near: \"") + prev.name.left(60) + QLatin1Char('"');
    }
  }
  return {};
}

// What a search found, best first, and `needle`, the text that was looked for
// without the words that named a role. `first_try` is whether the search as it
// was meant found it, and not only the whole phrase taken for a name.
struct Found {
  QVector<FindMatch> matches;
  QString needle;
  bool first_try{true};
};

// The words of a natural phrase that are not a role's, and those roles.
struct Phrase {
  QStringList words;
  QSet<QString> roles;
};

Phrase phraseFrom(const QString &needle, bool with_roles) {
  Phrase phrase;
  for (const QString &word :
       needle.split(QLatin1Char(' '), Qt::SkipEmptyParts)) {
    const QString key = roleWordKey(word);
    if (key.isEmpty()) {
      phrase.words.append(word);
    } else if (with_roles) {
      phrase.roles.unite(rolesFor(key));
    }
  }
  return phrase;
}

Found findMatches(const SnapshotView &view, const FindQuery &query) {
  Found found;
  QString &needle = found.needle;
  QSet<QString> roles =
      query.role.isEmpty() ? QSet<QString>{} : rolesFor(query.role);
  needle = normalized(query.text);
  if (query.natural) {
    if (const std::optional<QuotedName> quoted = quotedName(needle)) {
      QVector<FindMatch> matches =
          matchLines(view, quoted->name, false, nullptr,
                     query.role.isEmpty() && !quoted->role.isEmpty()
                         ? rolesFor(quoted->role)
                         : roles);
      if (!matches.isEmpty()) {
        needle = quoted->name;
        found.matches = std::move(matches);
        return found;
      }
    }
    // Only infer role filters from natural-language words when the caller did
    // not already pass an explicit role filter.
    Phrase phrase = phraseFrom(needle, query.role.isEmpty());
    QStringList &words = phrase.words;
    roles.unite(phrase.roles);
    // "the Save button": the article is the speaker's, unless a name has it.
    if (words.size() > 1 || !roles.isEmpty()) {
      const QString said = words.join(QLatin1Char(' '));
      if (!words.isEmpty() && words.first() == QLatin1String("the") &&
          std::none_of(view.lines.cbegin(), view.lines.cend(),
                       [&said](const SnapshotLine &line) {
                         return normalized(line.name).contains(said);
                       })) {
        words.removeFirst();
      }
    }
    needle = words.join(QLatin1Char(' '));
  }
  std::optional<QRegularExpression> pattern;
  if (!query.regex.isEmpty()) {
    pattern = compileFindRegex(query.regex, nullptr);
  }
  QVector<FindMatch> &matches = found.matches;
  matches = matchLines(view, needle, query.natural,
                       pattern.has_value() ? &*pattern : nullptr, roles);
  // A role word can be part of the name itself ("Image settings"): with
  // nothing found under the role it implied, look again by the whole phrase.
  if (matches.isEmpty() && query.natural && query.role.isEmpty() &&
      !roles.isEmpty()) {
    matches = matchLines(view, normalized(query.text), true, nullptr, {});
    found.first_try = false;
  }
  // When a natural-language query hits strong matches (substring or better),
  // drop weak partial-word overlaps so match counts are not inflated by noise.
  // Where a line is has no say in that: a weak match on screen is still weak.
  const auto weak = [](const FindMatch &m) { return m.words < kScoreHolds; };
  if (query.natural && !std::all_of(matches.cbegin(), matches.cend(), weak)) {
    matches.removeIf(weak);
  }
  return found;
}

// One of the searches of @p query, for @p phrase.
FindQuery oneOf(const FindQuery &query, const QString &phrase) {
  FindQuery one;
  one.text = phrase;
  one.natural = true;
  one.role = query.role;
  one.max_results = query.max_results;
  one.include_href = query.include_href;
  return one;
}

QString renderSingleFind(const SnapshotView &view, const FindQuery &query,
                         bool include_notes) {
  const Found found = findMatches(view, query);
  const QVector<FindMatch> &matches = found.matches;
  const QString what = describeFind(query);
  const QString tail = include_notes ? view.notes : QString();
  if (matches.isEmpty()) {
    const QString near_needle =
        found.needle.isEmpty() ? normalized(query.text) : found.needle;
    return QStringLiteral("No element matches ") + what + QStringLiteral(". ") +
           closestNames(view, near_needle) +
           QStringLiteral("Try fewer words, or browser_snapshot with filter "
                          "\"interactive\".\n") +
           tail;
  }
  const qsizetype shown =
      std::min<qsizetype>(matches.size(), query.max_results);
  QHash<QString, int> label_counts;
  for (qsizetype k = 0; k < shown; ++k) {
    const SnapshotLine &l = view.lines.at(matches.at(k).line);
    label_counts[l.role + QLatin1Char('\0') + l.name] += 1;
  }
  QString text = QStringLiteral("Found %1 %2 for ")
                     .arg(QString::number(matches.size()),
                          matches.size() == 1 ? QStringLiteral("match")
                                              : QStringLiteral("matches")) +
                 what +
                 (shown < matches.size()
                      ? QStringLiteral(" (showing the best %1):\n").arg(shown)
                      : QStringLiteral(":\n"));
  QString last_context;
  for (qsizetype k = 0; k < shown; ++k) {
    const qsizetype at = matches.at(k).line;
    const SnapshotLine &line = view.lines.at(at);
    text += line.text;
    if (query.include_href && !line.href.isEmpty()) {
      text += QStringLiteral(" href=\"") + line.href + QLatin1Char('"');
    }
    text += QLatin1Char('\n');
    QString context = findContext(view, at);
    const bool duplicate =
        label_counts.value(line.role + QLatin1Char('\0') + line.name) > 1;
    if (duplicate) {
      const QString hint = disambiguatingHint(view, at);
      if (!hint.isEmpty()) {
        context =
            context.isEmpty() ? hint : context + QStringLiteral("; ") + hint;
      }
    }
    if (!context.isEmpty() && (context != last_context || duplicate)) {
      text += QStringLiteral("    ") + context + QLatin1Char('\n');
    }
    last_context = context;
  }
  return text + tail;
}

} // namespace

QString resolveTarget(const SnapshotView &view, const QString &phrase,
                      QString *error) {
  FindQuery query;
  query.text = phrase.trimmed();
  query.natural = true;
  Found found = findMatches(view, query);
  QVector<FindMatch> &matches = found.matches;
  const QString &needle = found.needle;
  // Only what can be acted on, and only a name that holds the words asked for:
  // a phrase that shares some words with a name is a lead, not an answer. The
  // two boosts are taken off again, since being on screen says nothing about
  // which of two "Delete" buttons was meant.
  matches.removeIf([&view](const FindMatch &match) {
    return view.lines.at(match.line).ref.isEmpty();
  });
  for (FindMatch &match : matches) {
    match.score -= kBoostActionable;
    if (view.positions && !view.lines.at(match.line).offscreen) {
      match.score -= kBoostOnScreen;
    }
    // A name found in the placeholder or the visible text scores one or two
    // below the same match in the accessible name.
    match.score = match.score >= kScoreHolds
                      ? (match.score + 2) / kScoreStep * kScoreStep
                      : 0;
    if (needle.isEmpty()) {
      match.score = kScoreRoleOnly; // "the search box": the role was the name
    }
  }
  matches.removeIf([](const FindMatch &match) { return match.score == 0; });
  std::stable_sort(
      matches.begin(), matches.end(),
      [](const FindMatch &a, const FindMatch &b) { return a.score > b.score; });
  const QString quoted_phrase =
      QLatin1Char('"') + escapeName(phrase.trimmed()) + QLatin1Char('"');
  if (matches.isEmpty()) {
    if (error != nullptr) {
      *error = kNoTargetMatch + quoted_phrase + QStringLiteral(". ") +
               closestNames(view, needle.isEmpty() ? normalized(query.text)
                                                   : needle) +
               QStringLiteral("Nothing was done.");
    }
    return {};
  }
  const int best = matches.first().score;
  matches.removeIf([best](const FindMatch &m) { return m.score < best; });
  // One control can be several of these: the box around it that takes clicks
  // too, the group and the label that give it its name. The control is meant.
  const auto keepOnly = [&matches](const auto &meant) {
    if (std::any_of(matches.cbegin(), matches.cend(), meant)) {
      matches.removeIf([&meant](const FindMatch &m) { return !meant(m); });
    }
  };
  QSet<qsizetype> around;
  for (const FindMatch &match : matches) {
    for (qsizetype up = view.lines.at(match.line).parent; up >= 0;
         up = view.lines.at(up).parent) {
      around.insert(up);
    }
  }
  keepOnly([&around](const FindMatch &m) { return !around.contains(m.line); });
  keepOnly([&view](const FindMatch &m) {
    const SnapshotLine &line = view.lines.at(m.line);
    return line.interactable && line.role != QLatin1String("labeltext");
  });
  if (matches.size() == 1) {
    return view.lines.at(matches.first().line).ref;
  }
  if (error != nullptr) {
    const qsizetype shown = std::min<qsizetype>(matches.size(), kMaxCandidates);
    QString text = QStringLiteral("Target %1 matches %2 elements equally well. "
                                  "Nothing was done; repeat the call with the "
                                  "ref of the one you mean:\n")
                       .arg(quoted_phrase)
                       .arg(matches.size());
    for (qsizetype k = 0; k < shown; ++k) {
      const qsizetype at = matches.at(k).line;
      text += view.lines.at(at).text;
      text += QLatin1Char('\n');
      QStringList place{findContext(view, at), disambiguatingHint(view, at)};
      place.removeAll(QString());
      if (!place.isEmpty()) {
        text += QStringLiteral("    ") + place.join(QStringLiteral("; ")) +
                QLatin1Char('\n');
      }
    }
    if (shown < matches.size()) {
      text += QStringLiteral("... and %1 more\n").arg(matches.size() - shown);
    }
    *error = text;
  }
  return {};
}

namespace {

// The words that every line holding what @p query is after has; none when that
// cannot be said.
QStringList wordsSought(const FindQuery &query) {
  if (!query.regex.isEmpty()) {
    return {};
  }
  const QString needle = normalized(query.text);
  if (!query.natural) {
    return wordsOf(needle);
  }
  const std::optional<QuotedName> quoted = quotedName(needle);
  QStringList words =
      phraseFrom(quoted.has_value() ? quoted->name : needle, false).words;
  if (words.size() > 1 && words.first() == QLatin1String("the")) {
    words.removeFirst();
  }
  words = wordsOf(words.join(QLatin1Char(' ')));
  // A name may have all the words that count and not be what was typed.
  QStringList counting = words;
  counting.removeIf([](const QString &word) { return !countsAsWord(word); });
  return counting.isEmpty() ? words : counting;
}

} // namespace

QVector<QStringList> searchWords(const FindQuery &query) {
  QVector<QStringList> out;
  if (query.queries.isEmpty()) {
    out.append(wordsSought(query));
  }
  for (const QString &phrase : query.queries) {
    FindQuery sub;
    sub.text = phrase;
    sub.natural = true;
    out.append(wordsSought(sub));
  }
  if (std::any_of(out.cbegin(), out.cend(),
                  [](const QStringList &words) { return words.isEmpty(); })) {
    out.clear();
  }
  return out;
}

QVector<QStringList> targetWords(const QStringList &phrases) {
  FindQuery query;
  query.queries = phrases;
  return phrases.isEmpty() ? QVector<QStringList>{} : searchWords(query);
}

QVector<QStringList> targetNames(const QStringList &phrases) {
  // What findMatches() compares names with.
  const auto nameIn = [](const QString &phrase) -> QStringList {
    const QString needle = normalized(phrase);
    if (needle.size() >= kMaxNameChars) {
      return {}; // names are cut there
    }
    if (const std::optional<QuotedName> quoted = quotedName(needle)) {
      return {quoted->name};
    }
    QStringList words = phraseFrom(needle, false).words;
    const QString said = words.join(QLatin1Char(' '));
    if (words.isEmpty() || words.first() != QLatin1String("the")) {
      return said.isEmpty() ? QStringList{} : QStringList{said};
    }
    words.removeFirst();
    return words.isEmpty() ? QStringList{}
                           : QStringList{words.join(QLatin1Char(' ')), said};
  };
  QVector<QStringList> names;
  names.reserve(phrases.size());
  std::transform(phrases.cbegin(), phrases.cend(), std::back_inserter(names),
                 nameIn);
  return names;
}

namespace {

bool settlesOne(const SnapshotView &view, const FindQuery &query) {
  const Found found = findMatches(view, query);
  const QVector<FindMatch> &matches = found.matches;
  if (matches.isEmpty() || found.needle.isEmpty() || !found.first_try) {
    return false;
  }
  // A phrase that these lines only come near to may come nearer to others.
  if (query.natural && matches.first().words < kScoreHolds) {
    return false;
  }
  // Two of the same name are told apart by what comes before them, which is not
  // here, unless something around them has a name.
  const qsizetype shown =
      std::min<qsizetype>(matches.size(), query.max_results);
  QHash<QPair<QString, QString>, qsizetype> seen;
  for (qsizetype k = 0; k < shown; ++k) {
    const SnapshotLine &line = view.lines.at(matches.at(k).line);
    const QPair<QString, QString> label{line.role, line.name};
    const auto twin = seen.constFind(label);
    if (twin == seen.cend()) {
      seen.insert(label, matches.at(k).line);
    } else if (holderHint(view, matches.at(k).line).isEmpty() ||
               holderHint(view, *twin).isEmpty()) {
      return false;
    }
  }
  return true;
}

} // namespace

bool settles(const SnapshotView &view, const FindQuery &query) {
  if (query.queries.isEmpty()) {
    return settlesOne(view, query);
  }
  return std::all_of(query.queries.cbegin(), query.queries.cend(),
                     [&view, &query](const QString &phrase) {
                       return settlesOne(view, oneOf(query, phrase));
                     });
}

TargetAnswer targetAnswer(const SnapshotView &view, const QString &phrase,
                          bool exact) {
  FindQuery query;
  query.text = phrase.trimmed();
  query.natural = true;
  const Found found = findMatches(view, query);
  if (found.needle.isEmpty() || !found.first_try) {
    return TargetAnswer::kUnsure;
  }
  // An element called just what was asked for is meant before any other, so the
  // others need not be here.
  const int least = exact ? kScoreExact - 2 : kScoreHolds;
  if (std::none_of(found.matches.cbegin(), found.matches.cend(),
                   [&view, least](const FindMatch &match) {
                     return match.words >= least &&
                            !view.lines.at(match.line).ref.isEmpty();
                   })) {
    return exact ? TargetAnswer::kUnsure : TargetAnswer::kNone;
  }
  return resolveTarget(view, phrase, nullptr).isEmpty() ? TargetAnswer::kUnsure
                                                        : TargetAnswer::kFound;
}

TargetPhrases targetPhrases(const QString &tool, const QJsonObject &arguments) {
  TargetPhrases out;
  const auto take = [&out](const QJsonObject &from, const QString &target,
                           const QString &ref, const QString &where) {
    if (!out.error.isEmpty() || !from.contains(target)) {
      return;
    }
    const QString name = where + target;
    const QJsonValue value = from.value(target);
    const QString phrase = value.toString().trimmed();
    if (phrase.isEmpty()) {
      out.error = name + QStringLiteral(" must be the element in words");
    } else if (phrase.size() > kMaxFindTextChars) {
      out.error = QStringLiteral("%1 takes at most %2 characters")
                      .arg(name)
                      .arg(kMaxFindTextChars);
    } else if (from.contains(ref)) {
      out.error =
          QStringLiteral("give %1 or %2, not both").arg(where + ref, name);
    } else {
      out.phrases.append(phrase);
    }
  };
  const QString target = QStringLiteral("target");
  const QString ref = QStringLiteral("ref");
  if (takesTarget(tool)) {
    take(arguments, target, ref, {});
    if (tool == QLatin1String("browser_drag")) {
      take(arguments, QStringLiteral("to_target"), QStringLiteral("to_ref"),
           {});
    }
  } else if (tool == QLatin1String("browser_fill_form")) {
    const QJsonArray fields =
        arguments.value(QStringLiteral("fields")).toArray();
    if (fields.size() <= kMaxFormFields) {
      for (qsizetype i = 0; i < fields.size(); ++i) {
        take(fields.at(i).toObject(), target, ref,
             QStringLiteral("fields[%1].").arg(i));
      }
    }
    take(arguments, QStringLiteral("submit_target"),
         QStringLiteral("submit_ref"), {});
  }
  if (!out.error.isEmpty()) {
    out.phrases.clear();
  }
  return out;
}

QJsonObject withTargetRefs(const QJsonObject &arguments,
                           const QStringList &refs) {
  QJsonObject out = arguments;
  qsizetype next = 0;
  const auto give = [&refs, &next](QJsonObject &object, const QString &target,
                                   const QString &ref) {
    if (object.contains(target) && next < refs.size()) {
      object.remove(target);
      object.insert(ref, refs.at(next));
      ++next;
    }
  };
  // The order targetPhrases() lists them in.
  give(out, QStringLiteral("target"), QStringLiteral("ref"));
  give(out, QStringLiteral("to_target"), QStringLiteral("to_ref"));
  if (out.contains(QStringLiteral("fields"))) {
    QJsonArray fields;
    for (const QJsonValue value :
         arguments.value(QStringLiteral("fields")).toArray()) {
      if (!value.isObject()) {
        fields.append(value);
        continue;
      }
      QJsonObject field = value.toObject();
      give(field, QStringLiteral("target"), QStringLiteral("ref"));
      fields.append(field);
    }
    out.insert(QStringLiteral("fields"), fields);
  }
  give(out, QStringLiteral("submit_target"), QStringLiteral("submit_ref"));
  return out;
}

QString renderFind(const SnapshotView &view, const FindQuery &query) {
  if (!query.queries.isEmpty()) {
    QStringList sections;
    sections.reserve(query.queries.size());
    for (const QString &phrase : query.queries) {
      sections.append(renderSingleFind(view, oneOf(query, phrase),
                                       /*include_notes=*/false));
    }
    return sections.join(QLatin1Char('\n')) + view.notes;
  }
  return renderSingleFind(view, query, /*include_notes=*/true);
}

QString readRequestFrom(const QJsonObject &arguments, ReadRequest *out) {
  ReadRequest request;
  if (arguments.contains(QStringLiteral("offset"))) {
    const qint64 offset =
        arguments.value(QStringLiteral("offset")).toInteger(-1);
    if (offset < 0) {
      return QStringLiteral("offset must be 0 or more.");
    }
    request.offset = offset;
  }
  if (arguments.contains(QStringLiteral("max_chars"))) {
    const qint64 max_chars =
        arguments.value(QStringLiteral("max_chars")).toInteger(0);
    if (max_chars < 1 || max_chars > kMaxReadChars) {
      return QStringLiteral("max_chars must be between 1 and %1.")
          .arg(kMaxReadChars);
    }
    request.max_chars = max_chars;
  }
  const bool by_ref = arguments.contains(QStringLiteral("ref"));
  const bool by_selector = arguments.contains(QStringLiteral("selector"));
  const bool by_mode = arguments.contains(QStringLiteral("mode"));
  if (static_cast<int>(by_ref) + static_cast<int>(by_selector) +
          static_cast<int>(by_mode) >
      1) {
    return QStringLiteral(
        "browser_read reads one of ref, selector or mode at a time.");
  }
  if (by_selector) {
    const QString selector =
        arguments.value(QStringLiteral("selector")).toString();
    if (selector.trimmed().isEmpty() || selector.size() > kMaxSelectorChars) {
      return QStringLiteral(
                 "selector must be a CSS selector of at most %1 characters.")
          .arg(kMaxSelectorChars);
    }
  }
  if (arguments.value(QStringLiteral("all")).toBool() && !by_selector) {
    return QStringLiteral("all is only valid with selector.");
  }
  if (by_mode && arguments.value(QStringLiteral("mode")).toString() !=
                     QLatin1String("main")) {
    return QStringLiteral("mode must be \"main\": the page's main content.");
  }
  request.scoped = by_ref || by_selector || by_mode;
  *out = request;
  return {};
}

QString pageRead(QJsonObject &payload, const ReadRequest &request) {
  if (request.scoped && !payload.contains(QStringLiteral("scope"))) {
    return QStringLiteral(
        "This Chrome extension is older than the server and reads only the "
        "whole page, so it cannot read one element or the main content. "
        "Reload Chrome Control MCP at chrome://extensions, then read again.");
  }
  QString content = payload.value(QStringLiteral("content")).toString();
  const auto pastEnd = [](qint64 offset, qint64 total) {
    return QStringLiteral("offset %1 is past the end of the text, which is %2 "
                          "characters long.")
        .arg(QString::number(offset), QString::number(total));
  };
  qint64 total = 0;
  const qint64 offset = std::max<qint64>(0, request.offset);
  const qint64 max_chars =
      std::clamp<qint64>(request.max_chars, 1, kMaxReadChars);
  if (payload.contains(QStringLiteral("total"))) {
    // A current extension paged the text itself: hold it to what was asked.
    total = payload.value(QStringLiteral("total")).toInteger(-1);
    if (total < 0 ||
        payload.value(QStringLiteral("offset")).toInteger(-1) != offset) {
      return QStringLiteral("The browser extension returned a different part "
                            "of the page than asked; read again.");
    }
    if (offset > 0 && offset >= total) {
      return pastEnd(offset, total);
    }
    content = content.left(
        static_cast<qsizetype>(std::min<qint64>(max_chars, total - offset)));
  } else {
    // An extension older than 1.12.0 returned the text from its start, up to
    // its own cap: page it here.
    total = content.size();
    if (offset > 0 && offset >= total) {
      return pastEnd(offset, total);
    }
    content = content.mid(static_cast<qsizetype>(offset),
                          static_cast<qsizetype>(max_chars));
  }
  const qint64 end = offset + content.size();
  payload.insert(QStringLiteral("content"), content);
  payload.insert(QStringLiteral("offset"), offset);
  payload.insert(QStringLiteral("total"), total);
  payload.insert(QStringLiteral("truncated"),
                 end < total ||
                     payload.value(QStringLiteral("truncated")).toBool());
  if (end < total) {
    payload.insert(QStringLiteral("next_offset"), end);
  } else {
    payload.remove(QStringLiteral("next_offset"));
  }
  return {};
}

QJsonArray browserToolCatalog() {
  static const QJsonArray kCatalog = [] {
    QJsonArray tools;
    appendNavTools(tools);
    appendActionTools(tools);
    appendPointerTools(tools);
    appendFormControlTools(tools);
    appendTabTools(tools);
    appendWaitForTool(tools);
    appendInspectionTools(tools);
    appendWindowTools(tools);
    appendInfraTools(tools);
    appendPrintTool(tools);
    appendPerformanceTool(tools);
    appendAuditTool(tools);
    appendPermissionTool(tools);
    appendStorageTool(tools);
    appendCookiesTool(tools);
    appendDownloadTool(tools);
    appendRecordTools(tools);
    appendHttpAuthTool(tools);
    appendRouteTool(tools);
    appendAdvancedInputTools(tools);
    return withFrameIdArguments(
        withTabIdArguments(withActionSnapshotArguments(
                               withTargetArguments(tools), commandSpecs()),
                           commandSpecs()),
        commandSpecs());
  }();
  return kCatalog;
}

ExtensionCommand buildExtensionCommand(const QString &tool,
                                       const QJsonObject &arguments,
                                       const QJsonObject &ref_index) {
  return buildExtensionCommandWithRefs(tool, arguments,
                                       refIndexMapFromJson(ref_index));
}

ExtensionCommand buildExtensionCommandWithRefs(const QString &tool,
                                               const QJsonObject &arguments,
                                               const RefIndexMap &ref_index) {
  const auto &specs = commandSpecs();
  const auto it = specs.constFind(tool);
  if (it == specs.constEnd()) {
    return fail(QStringLiteral("Unknown browser tool: %1").arg(tool));
  }
  const CmdSpec &spec = it.value();
  const QString unknown = rejectUnknownArgs(tool, arguments);
  if (!unknown.isEmpty()) {
    return fail(unknown);
  }
  QJsonObject command{{QStringLiteral("cmd"), spec.m_cmd}};
  // tab_id first: a ref resolved below checks its own tab binding against the
  // tab the caller named, so the caller's choice has to be in the frame by
  // then.
  if (acceptsTabId(spec.m_cmd)) {
    const QString error = copyArg(arguments, tabIdArgSpec(), command);
    if (!error.isEmpty()) {
      return fail(error);
    }
  }
  if (acceptsFrameId(spec.m_cmd)) {
    const QString error = copyArg(arguments, frameIdArgSpec(), command);
    if (!error.isEmpty()) {
      return fail(error);
    }
  }
  if (spec.m_ref_mode != QLatin1String("none")) {
    const QString error =
        resolveRef(arguments, ref_index,
                   spec.m_ref_mode == QLatin1String("required"), command);
    if (!error.isEmpty()) {
      return fail(error);
    }
  }
  for (const ArgSpec &arg : spec.m_args) {
    const QString error = copyArg(arguments, arg, command);
    if (!error.isEmpty()) {
      return fail(error);
    }
  }
  if (takesActionSnapshot(spec.m_cmd)) {
    const QString error = copyArg(arguments, actionSnapshotArgSpec(), command);
    if (!error.isEmpty()) {
      return fail(error);
    }
    const QString filter_error =
        copyArg(arguments, actionSnapshotFilterArgSpec(), command);
    if (!filter_error.isEmpty()) {
      return fail(filter_error);
    }
    // snapshot_filter is interpreted by the bridge on reply, not sent to the
    // extension, so older extensions ignore nothing unexpected.
    command.remove(actionSnapshotFilterArgSpec().m_key);
  }
  // Tool-specific extras (drag's second ref endpoint, array-valued
  // upload/select args).
  const QString extra = applyToolExtras(tool, arguments, ref_index, command);
  if (!extra.isEmpty()) {
    return fail(extra);
  }
  return {command, true, QString()};
}

} // namespace chrome_control_mcp::browser
