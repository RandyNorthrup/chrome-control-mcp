// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#pragma once

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QPair>
#include <QString>
#include <QStringList>
#include <QVector>
#include <cstdint>

/// @file browser_contract.h
/// @brief Pure, OS-agnostic contract for the assistant's browser-control
/// surface.
///
/// This is the design core of Chrome Control MCP's browser control, modeled on
/// how OpenAI Codex drives Chrome: the model works off a filtered DOM (a tree
/// of interactable elements with stable ids) and acts on elements by id, not
/// screen pixels. A Chrome MV3 extension attaches the DevTools Protocol to the
/// user's active tab, walks the live DOM, and streams a normalized node list
/// here; this module turns that into the compact outline the model reads and
/// translates the model's tool calls into commands the extension executes over
/// CDP.
///
/// Everything here is deliberately transport-free and free of any Windows / CDP
/// / Chrome dependency so the contract can be locked and unit-tested with JSON
/// fixtures before the extension and native-messaging bridge exist. The
/// extension side and the live MCP wiring build against this contract.
namespace chrome_control_mcp::browser {

/// One shown line of a rendered snapshot, kept beside the outline so a find
/// and the snapshot's options choose lines without parsing text back. `text`
/// is the line as the outline prints it, without indentation or newline;
/// `parent` is the index of the nearest shown ancestor, -1 at the top, and
/// `depth` how many shown ancestors it has. `offscreen` is the capture's own
/// mark, true only for a main-document element wholly outside the viewport.
struct SnapshotLine {
  QString text;
  QString role;
  QString name;
  QString placeholder;
  QString value;
  QString href;
  QString visible_text;
  QString ref;
  qsizetype parent{-1};
  int depth{0};
  bool interactable{false};
  bool editable{false};
  bool offscreen{false};
  bool invisible{false};
  // It takes up so much of the window that what it shows is the page, not what
  // it is called.
  bool ground{false};
};

/// One live element ref in the session's O(1) index, replacing repeated
/// QJsonObject sorted-array insertions and lookups across snapshots and tools.
struct RefEntry {
  qint64 backend_node_id{0};
  QString role;
  QString name;
  qint64 tab_id{0};
  QString frame_id;
  // Which document of that frame it is in, for a frame of another site: such a
  // frame keeps its id when it navigates, and its new page can use the same
  // node ids again. Empty when the extension did not say.
  QString frame_document;
  bool has_tab_id{false};
  bool tab_id_valid{true};
};

using RefIndexMap = QHash<QString, RefEntry>;

/// Controls optional outputs of renderSnapshot() so callers like browser_find
/// or BrowserBridgeSession can skip building unused outline strings or
/// QJsonObject ref_index maps on the hot path.
///
/// `max_nodes` is how many records may become lines (0 for the snapshot's own
/// cap): a search looks through more of a page than a snapshot shows.
/// `frame_refs` carries the refs already issued to the nodes of each inline
/// frame, by frame id, as `carried_by_backend` does for the capture itself.
struct SnapshotRenderOptions {
  bool build_outline{true};
  bool build_json_ref_index{true};
  int max_nodes{0};
  QHash<QString, QHash<qint64, QString>> frame_refs{};
};

/// How many records of a page a search looks through; the extension is asked
/// for as many.
inline constexpr int kMaxSearchNodes = 50'000;

/// The rendered view of one DOM capture, ready for the model.
///
/// `outline` is the human/model-facing text (a Playwright-aria-style indented
/// tree). `ref_index` maps each assigned element ref (e.g. "e5") to a small
/// object carrying the CDP `backendNodeId` plus role/name, so a later
/// click/type by ref resolves back to the exact node. `ref_entries` holds the
/// same assignments in emission order without QJsonObject sorting overhead.
/// `element_count` is how many interactable refs were assigned. `highest_ref`
/// is the largest ref number in `ref_index` (carried or new), 0 when it is
/// empty: a caller that must never hand out the same name twice keeps the
/// maximum of it across snapshots and passes one more as the next snapshot's
/// first_new_ref. `lines` are the outline's lines as data, `notes` the
/// truncation and omitted-frame lines that close it, and `positions` whether
/// the capture said where the viewport is (an extension older than 1.12.0 does
/// not). `truncated` is whether part of the page was left out for its size.
/// `partial` is whether the capture holds only the elements whose names can
/// have the words of searchWords(), with what is around them: enough for that
/// search when settles() or targetAnswer() says so, and for nothing else.
/// `exact` lists the searches, by their place in the call, for which it holds
/// only the elements called what targetNames() says and no more.
struct SnapshotView {
  QString url;
  QString title;
  QString frame_id;
  QString outline;
  QJsonObject ref_index;
  QVector<QPair<QString, RefEntry>> ref_entries;
  int element_count{0};
  qint64 highest_ref{0};
  QVector<SnapshotLine> lines;
  QString notes;
  bool positions{false};
  bool truncated{false};
  bool partial{false};
  QVector<qsizetype> exact;
};

/// What part of a snapshot to show: the subtree under `ref`, `depth` levels
/// below its root (-1 for all), a `filter` ("" for all, "interactive", or
/// "viewport"), and at most `max_chars` characters (0 for no cap).
struct OutlineOptions {
  QString ref;
  int depth{-1};
  QString filter;
  int max_chars{0};
  /// Only what differs from the last capture of the tab (outlineChanges); the
  /// other options are for when there is none, or too much does.
  bool changes{false};
  [[nodiscard]] bool any() const {
    return !ref.isEmpty() || depth >= 0 || !filter.isEmpty() || max_chars > 0;
  }
};

/// A snapshot shown under options: the outline text, how many of the view's
/// lines it shows, and an error the model can act on when an option cannot be
/// honoured for this capture (a ref no longer shown, positions not reported).
struct Outline {
  QString text;
  int shown{0};
  int total{0};
  int elements{0};
  bool scoped_ref{false};
  QString error;
};

/// A capture's lines, kept to say later what has changed since: `truncated`
/// when the page went on past them.
struct CapturedLines {
  QVector<SnapshotLine> lines;
  QString frame_id;
  bool truncated{false};
};

/// What @p after shows that @p before did not, and what it no longer shows: a
/// count, then the lines, each run under the element that holds it. A new line
/// is marked +, one that says something else about the same element ~, and one
/// that is gone -, with how many went inside it. Nothing when so much differs
/// that the outline itself says it better.
[[nodiscard]] std::optional<QString> outlineChanges(const CapturedLines &before,
                                                    const CapturedLines &after);

/// What browser_find looks for: `text` (literal words; with `natural`, a
/// phrase whose role words become a role filter), `queries` (1-10 natural
/// phrases searched against one capture), or a `regex`, optionally within one
/// `role`, returning at most `max_results` lines per query.
struct FindQuery {
  QString text;
  bool natural{false};
  QStringList queries;
  QString regex;
  QString role;
  int max_results{10};
  bool include_href{false};
};

/// Whether @p tool works on one tab, and so takes a tab_id.
[[nodiscard]] bool toolTakesTab(const QString &tool);

/// How the error of resolveTarget() starts when nothing on the page matches,
/// as opposed to too much: the page may still be drawing it.
inline constexpr QLatin1StringView kNoTargetMatch{"No element matches target "};

/// The elements a call names by description rather than by ref: `target` on
/// the tools that act on or inspect one element, `to_target` on browser_drag,
/// and `target` / `submit_target` in browser_fill_form. `phrases` are what to
/// look for, in the order withTargetRefs() expects the refs back; `error` says
/// what is wrong when both a ref and a target are given, or one is no string.
struct TargetPhrases {
  QStringList phrases;
  QString error;
};
[[nodiscard]] TargetPhrases targetPhrases(const QString &tool,
                                          const QJsonObject &arguments);

/// @p arguments with each target replaced by the ref found for it.
[[nodiscard]] QJsonObject withTargetRefs(const QJsonObject &arguments,
                                         const QStringList &refs);

/// The words each search of @p query is after: every element that matches it
/// well has all of them in its name, placeholder, text or value. So the
/// extension may look for the elements that can have them instead of reading a
/// large page whole. Empty when that cannot be said of every search: a regex, a
/// role alone, or nothing but punctuation.
[[nodiscard]] QVector<QStringList> searchWords(const FindQuery &query);

/// The same for the elements @p phrases name (resolveTarget).
[[nodiscard]] QVector<QStringList> targetWords(const QStringList &phrases);

/// The names that would each settle, whatever else has some of the words, which
/// element the phrase at the same place in @p phrases means. Each is a list:
/// the name, and after it what no name on the page may have in it for that to
/// hold; or nothing, for a phrase that gives no name.
[[nodiscard]] QVector<QStringList> targetNames(const QStringList &phrases);

/// Whether a `partial` @p view answers @p query as the whole page would.
[[nodiscard]] bool settles(const SnapshotView &view, const FindQuery &query);

/// What a `partial` view says of the element a phrase names: which one it is,
/// that the page has none, or not enough to tell. @p exact is whether the view
/// has only the elements called what targetNames() says.
enum class TargetAnswer : std::uint8_t { kFound, kNone, kUnsure };
[[nodiscard]] TargetAnswer targetAnswer(const SnapshotView &view,
                                        const QString &phrase, bool exact);

/// The one element @p phrase names in @p view, matched as browser_find's
/// `query` matches. Empty with @p error set when nothing matches well enough,
/// or when several do equally: acting on a guess is worse than asking, so the
/// error lists the candidates with their refs.
[[nodiscard]] QString resolveTarget(const SnapshotView &view,
                                    const QString &phrase, QString *error);

/// Which part of a page browser_read returns: `max_chars` characters from
/// `offset`, and whether it asked for one element or the main content
/// (`scoped`), which only an extension 1.12.0 or later can honour.
struct ReadRequest {
  qint64 offset{0};
  qint64 max_chars{30'000};
  bool scoped{false};
};

/// One translated extension command. `ok` is false with a human-readable
/// `error` when the tool call cannot be honored (unknown tool, missing required
/// argument, or a `ref` that is not in the current snapshot's index). `command`
/// is the JSON envelope the extension consumes over the native-messaging
/// bridge.
struct ExtensionCommand {
  QJsonObject command;
  bool ok{false};
  QString error;
};

/// Filter + render a raw DOM capture from the extension into the model-facing
/// SnapshotView. The capture shape is the contract this function defines:
///
/// ```json
/// { "url": "...", "title": "...", "nodes": [
///     { "backendNodeId": 42, "role": "button", "name": "Sign in",
///       "tag": "button", "value": "", "depth": 2, "interactable": true,
///       "visible": true, "disabled": false, "editable": false,
///       "bounds": { "x": 10, "y": 20, "width": 80, "height": 30 } }, ... ] }
/// ```
///
/// Invisible and zero-area nodes are dropped; interactable nodes get an `eN`
/// ref. Rendering is total: a missing or malformed capture yields an empty
/// outline with element_count 0 rather than throwing.
[[nodiscard]] SnapshotView renderSnapshot(const QJsonObject &capture);

/// The same, carrying `carried_index` -- the previous snapshot's ref_index for
/// this same document -- so a node keeps the ref it was already issued.
///
/// A ref names a node, not a position. Numbering purely by document order means
/// an element that gains a ref-worthy sibling above it answers to a different
/// ref in the next snapshot, so a ref the model is still holding resolves
/// silently, to the wrong element. Carrying by backendNodeId keeps `e29`
/// meaning the node it meant, and issues new numbers only for nodes never seen.
/// Pass an empty object whenever the document may have changed underneath that
/// index (a navigation), where a backendNodeId no longer names the same node.
[[nodiscard]] SnapshotView renderSnapshot(const QJsonObject &capture,
                                          const QJsonObject &carried_index);

/// The same, with a floor under every NEW ref number: a node never seen before
/// is named e<first_new_ref> or above, never below.
///
/// Carrying by backendNodeId stops a ref moving to the node next door within
/// one document. It does nothing about a ref that has LEFT the index -- its
/// node went away, the page navigated, the snapshot came from another tab --
/// and is then issued again for whatever happens to be numbered there next. A
/// model still holding the old one gets a silent wrong target instead of
/// "Unknown element ref". The session keeps a high-water mark of every ref it
/// has issued and passes one more, so no name is ever reused for the life of
/// the server. Values below 1 are treated as 1.
[[nodiscard]] SnapshotView renderSnapshot(const QJsonObject &capture,
                                          const QJsonObject &carried_index,
                                          qint64 first_new_ref);

/// High-throughput overload accepting an already-indexed backendNodeId->ref map
/// and selective outline/JSON ref_index materialization.
[[nodiscard]] SnapshotView
renderSnapshot(const QJsonObject &capture,
               const QHash<qint64, QString> &carried_by_backend,
               qint64 first_new_ref, const SnapshotRenderOptions &options);

/// Estimate the character length of @p view's full outline without allocating.
[[nodiscard]] qsizetype estimateSnapshotOutlineSize(const SnapshotView &view);

/// Materialize @p view's full indented outline string on demand.
[[nodiscard]] QString buildSnapshotOutline(const SnapshotView &view);

/// True iff the extension command @p cmd acts on one tab, and so takes the
/// optional `tab_id` argument that names it. Exposed so the session can tell a
/// tab-scoped reply that failed to say which tab it touched (fail closed) from
/// a command that never touched one (nothing to reconcile).
[[nodiscard]] bool commandIsTabScoped(const QString &cmd);

/// True iff the browser tool @p tool accepts a `profile` argument for
/// multi-profile routing. Single source of truth shared between the contract
/// and BrowserControl.
[[nodiscard]] bool toolTakesProfile(const QString &tool);

/// Read a Chrome tab id: a positive JSON integer no larger than a 32-bit int,
/// which is what chrome.tabs hands out. Anything else -- a string, a fraction,
/// zero, a negative, a magnitude past int32 -- is refused rather than coerced,
/// so a malformed id can never be mistaken for a real tab. One definition for
/// the ref bindings here and the reply frames the session reads, so a tab id
/// either side stores is always one the model could pass back as `tab_id`.
[[nodiscard]] bool tabIdFromJson(const QJsonValue &value, qint64 *out);

/// The browser tool catalog advertised to the model: one entry per tool with a
/// strict JSON-Schema `inputSchema` (`additionalProperties:false`). DOM-first,
/// so the primary act-on-element tools take a `ref` from the latest snapshot.
/// Every tab-scoped tool also takes an optional `tab_id`.
[[nodiscard]] QJsonArray browserToolCatalog();

/// Translate a model tool call into the extension command envelope. `ref_index`
/// maps each live ref to `{backendNodeId, role, name, tabId}`, used to resolve
/// any `ref`/`to_ref` argument to a `backendNodeId` AND to the tab its snapshot
/// came from: the command is sent with that `tab_id`, and a call whose own
/// `tab_id` names a different tab is refused rather than letting either one
/// win. An entry without `tabId` is unbound and adds no `tab_id`. Never throws:
/// bad input comes back as `ok == false` with a reason the model can read and
/// recover from.
[[nodiscard]] ExtensionCommand
buildExtensionCommand(const QString &tool, const QJsonObject &arguments,
                      const QJsonObject &ref_index);

/// O(1) RefIndexMap overload used by BrowserBridgeSession on the hot path.
[[nodiscard]] ExtensionCommand
buildExtensionCommandWithRefs(const QString &tool, const QJsonObject &arguments,
                              const RefIndexMap &ref_index);

/// Read browser_snapshot's options out of a tool call's arguments into @p out.
/// Empty on success, else why they cannot be honoured.
[[nodiscard]] QString outlineOptionsFrom(const QJsonObject &arguments,
                                         OutlineOptions *out);

/// Show @p view under @p options. Applied in one order: the subtree under the
/// ref, the depth below its root, the filter, and last the character cap,
/// which collapses the largest regions holding nothing on screen (or, with no
/// positions, nothing near the top), no landmark and no heading, to one line
/// each, rather than cutting the outline at its tail.
[[nodiscard]] Outline renderOutline(const SnapshotView &view,
                                    const OutlineOptions &options);

/// Mark with a leading `*` every ref in @p view that is not in @p known -- the
/// refs this snapshot is the first to show -- in its lines and its outline.
void markNewRefs(SnapshotView *view, const QSet<QString> &known);

/// Read browser_find's arguments into @p out. Empty on success, else why the
/// call cannot be honoured: none or several of text, query and regex; a value
/// too long; a pattern that does not compile; max_results out of range.
[[nodiscard]] QString findQueryFrom(const QJsonObject &arguments,
                                    FindQuery *out);

/// The lines of @p view that match @p query, best first, each in the
/// snapshot's exact line format with its ref and followed by the containers
/// it sits in; or, with no match, the closest names on the page. Code, not a
/// model: the same query on the same capture always gives the same answer.
/// With a `partial` view the answer is the whole page's only when settles()
/// says so.
[[nodiscard]] QString renderFind(const SnapshotView &view,
                                 const FindQuery &query);

/// Read browser_read's paging and scoping arguments into @p out. Empty on
/// success, else why they cannot be honoured.
[[nodiscard]] QString readRequestFrom(const QJsonObject &arguments,
                                      ReadRequest *out);

/// Fit the extension's read payload to @p request, in place: page a reply an
/// older extension returned whole, add `offset`, `total` and `next_offset`,
/// and refuse a scoped read an older extension answered with the whole page.
/// Empty on success, else the error to return.
[[nodiscard]] QString pageRead(QJsonObject &payload,
                               const ReadRequest &request);

} // namespace chrome_control_mcp::browser
