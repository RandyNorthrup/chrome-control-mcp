// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// MCP JSON-RPC 2.0 server over stdio. Runs synchronously with no Qt event loop:
// read a line, route it, write the reply. The same executable also serves as
// Chrome's native-messaging relay.

#include "chrome_control_mcp/mcp_entry.h"

#include "chrome_control_mcp/mcp_jsonrpc.h"
#include "chrome_control_mcp/install_layout.h"
#include "chrome_control_mcp/updater.h"
#include "chrome_control_mcp/browser_bridge_relay.h"
#include "chrome_control_mcp/browser_extension_installer.h"
#include "chrome_control_mcp/browser_control.h"
#include "chrome_control_mcp/mcp_dispatch.h"
#include "chrome_control_mcp/mcp_tools.h"

#include <QByteArray>
#include <QCoreApplication>
#include <QDir>
#include <QJsonDocument>
#include <QJsonObject>

#include <algorithm>
#include <array>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <deque>
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

#ifdef Q_OS_WIN
#include <fcntl.h>
#include <io.h>
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <csignal>
#include <unistd.h>
#endif

namespace chrome_control_mcp {
namespace {

// A single MCP request is one compact JSON object on its own line; a legitimate
// one is small. Cap the read so a peer that never sends a newline cannot force
// unbounded memory growth on this process. 4 MiB comfortably clears any real
// tool call while bounding a hostile/runaway stream.
constexpr std::size_t kMaxRequestLineBytes = std::size_t{4} * 1024U * 1024U;
constexpr int kJsonRpcParseError = -32'700;

enum class LineRead : std::uint8_t { Ok, Eof, TooLong };

// Buffered line reader over stdio using unbuffered OS read()/_read() into a
// 64 KiB buffer with memchr() scans. Unlike std::fread() -- which blocks until
// all 64 KiB arrive or EOF, deadlocking interactive MCP clients that keep stdin
// open -- OS read() returns immediately with whatever bytes are available on
// the pipe while still avoiding byte-at-a-time syscalls.
class BufferedLineReader {
public:
  explicit BufferedLineReader(FILE *stream) : fd_(filenoOf(stream)) {}

  LineRead readLine(std::string &line) {
    line.clear();
    while (true) {
      if (pos_ < len_) {
        const char *start = buffer_.data() + pos_;
        const std::size_t avail = len_ - pos_;
        const auto *nl =
            static_cast<const char *>(std::memchr(start, '\n', avail));
        const std::size_t chunk =
            nl != nullptr ? static_cast<std::size_t>(nl - start) : avail;
        if (line.size() + chunk > kMaxRequestLineBytes) {
          pos_ = len_;
          return LineRead::TooLong;
        }
        line.append(start, chunk);
        if (nl != nullptr) {
          pos_ += chunk + 1U;
          return LineRead::Ok;
        }
        pos_ = len_;
      }
      len_ = readChunk();
      pos_ = 0;
      if (len_ == 0) {
        return line.empty() ? LineRead::Eof : LineRead::Ok;
      }
    }
  }

private:
  static int filenoOf(FILE *stream) {
#ifdef Q_OS_WIN
    return _fileno(stream);
#else
    return ::fileno(stream);
#endif
  }

  std::size_t readChunk() {
    if (fd_ < 0) {
      return 0;
    }
#ifdef Q_OS_WIN
    const int n =
        _read(fd_, buffer_.data(), static_cast<unsigned int>(buffer_.size()));
    return n > 0 ? static_cast<std::size_t>(n) : 0U;
#else
    while (true) {
      const ssize_t n = ::read(fd_, buffer_.data(), buffer_.size());
      if (n < 0 && errno == EINTR) {
        continue;
      }
      return n > 0 ? static_cast<std::size_t>(n) : 0U;
    }
#endif
  }

  int fd_{-1};
  std::array<char, 65'536> buffer_{};
  std::size_t pos_{0};
  std::size_t len_{0};
};

// Write one line of plain output, checked. The same rule as writeResponse:
// a caller that never received the path this prints cannot act on it, so a
// failed write is reported rather than assumed away.
bool writeLine(const QByteArray &line) {
  const size_t want = static_cast<size_t>(line.size());
  return std::fwrite(line.constData(), 1, want, stdout) == want &&
         std::fputc('\n', stdout) != EOF && std::fflush(stdout) == 0;
}

// Write one response line, returning false if the write or flush failed -- a
// lost response means the client can no longer be trusted to have received a
// mutating command's result, so the caller stops serving rather than silently
// continuing (and eventually exiting 0) with a dropped ack.
bool writeResponse(const QJsonObject &response) {
  const QByteArray out = chrome_control_mcp::mcp::jsonLine(response);
  const size_t want = static_cast<size_t>(out.size());
  return std::fwrite(out.constData(), 1, want, stdout) == want &&
         std::fflush(stdout) == 0;
}

// Bounded queue depth between the stdin reader thread and the FIFO request
// worker so a misbehaving peer cannot grow memory unboundedly.
constexpr std::size_t kMaxPendingMcpRequests = 256;

struct ServeState {
  std::mutex mutex;
  std::condition_variable cv;
  std::deque<QJsonObject> pending;
  QJsonValue active_id;
  std::shared_ptr<std::atomic<bool>> active_cancel;
  std::weak_ptr<BrowserControl> browser;
  bool eof{false};
  bool abnormal_read{false};
  bool stop_requested{false};
  std::mutex stdout_mutex;
  std::atomic<bool> write_failed{false};
};

bool writeResponseLocked(ServeState &state, const QJsonObject &response) {
  const std::lock_guard<std::mutex> lock(state.stdout_mutex);
  if (state.write_failed.load(std::memory_order_acquire)) {
    return false;
  }
  if (!writeResponse(response)) {
    state.write_failed.store(true, std::memory_order_release);
    return false;
  }
  return true;
}

bool isCancelNotification(const QJsonObject &msg, QJsonValue *target_id) {
  if (msg.value(QStringLiteral("jsonrpc")).toString() != QLatin1String("2.0")) {
    return false;
  }
  const bool has_id = msg.contains(QStringLiteral("id")) &&
                      !msg.value(QStringLiteral("id")).isNull();
  if (has_id || msg.value(QStringLiteral("method")).toString() !=
                    QLatin1String("notifications/cancelled")) {
    return false;
  }
  const QJsonValue req_id = msg.value(QStringLiteral("params"))
                                .toObject()
                                .value(QStringLiteral("requestId"));
  if (req_id.isUndefined() || req_id.isNull()) {
    return true;
  }
  if (target_id != nullptr) {
    *target_id = req_id;
  }
  return true;
}

// Dedicated stdin reader loop: pumps newline-delimited JSON-RPC messages into
// `state->pending` and handles MCP `notifications/cancelled` immediately so a
// blocked tool call can be aborted without waiting for its timeout.
void runStdinReaderLoop(const std::shared_ptr<ServeState> &state) {
  BufferedLineReader reader(stdin);
  std::string line;
  while (true) {
    const LineRead status = reader.readLine(line);
    if (status == LineRead::Eof) {
      const std::lock_guard<std::mutex> lock(state->mutex);
      state->eof = true;
      state->cv.notify_all();
      return;
    }
    if (status == LineRead::TooLong) {
      std::cerr << "chrome-control-mcp: request line exceeded "
                << kMaxRequestLineBytes << " bytes; closing stream\n";
      const std::lock_guard<std::mutex> lock(state->mutex);
      state->abnormal_read = true;
      state->cv.notify_all();
      return;
    }
    const QByteArray raw = QByteArray::fromRawData(
        line.data(), static_cast<qsizetype>(line.size()));
    if (raw.trimmed().isEmpty()) {
      continue;
    }
    QJsonParseError parse_error;
    const QJsonDocument doc = QJsonDocument::fromJson(raw, &parse_error);
    if (parse_error.error != QJsonParseError::NoError || !doc.isObject()) {
      const QJsonObject parse_err_response{
          {QStringLiteral("jsonrpc"), QStringLiteral("2.0")},
          {QStringLiteral("id"), QJsonValue::Null},
          {QStringLiteral("error"),
           QJsonObject{
               {QStringLiteral("code"), kJsonRpcParseError},
               {QStringLiteral("message"),
                QStringLiteral("Parse error: %1")
                    .arg(parse_error.error != QJsonParseError::NoError
                             ? parse_error.errorString()
                             : QStringLiteral(
                                   "request must be a JSON object"))}}}};
      if (!writeResponseLocked(*state, parse_err_response)) {
        std::cerr
            << "chrome-control-mcp: response write failed; closing stream\n";
        const std::lock_guard<std::mutex> lock(state->mutex);
        state->stop_requested = true;
        state->cv.notify_all();
        return;
      }
      continue;
    }
    const QJsonObject msg = doc.object();
    QJsonValue cancel_target;
    if (isCancelNotification(msg, &cancel_target)) {
      if (!cancel_target.isUndefined() && !cancel_target.isNull()) {
        const std::lock_guard<std::mutex> lock(state->mutex);
        if (state->active_cancel && state->active_id == cancel_target) {
          // Cancel the actively executing tool call and wake any blocked
          // bridge pipe read immediately.
          state->active_cancel->store(true, std::memory_order_release);
          if (const auto live_browser = state->browser.lock()) {
            live_browser->cancelActiveCommand();
          }
        } else {
          // Drop any matching request still waiting in the FIFO queue so it
          // never starts.
          state->pending.erase(
              std::remove_if(state->pending.begin(), state->pending.end(),
                             [&cancel_target](const QJsonObject &queued) {
                               return queued.contains(QStringLiteral("id")) &&
                                      queued.value(QStringLiteral("id")) ==
                                          cancel_target;
                             }),
              state->pending.end());
        }
      }
      continue;
    }
    const std::lock_guard<std::mutex> lock(state->mutex);
    if (state->stop_requested ||
        state->write_failed.load(std::memory_order_acquire)) {
      return;
    }
    if (state->pending.size() >= kMaxPendingMcpRequests) {
      std::cerr << "chrome-control-mcp: pending request queue exceeded "
                << kMaxPendingMcpRequests << "; closing stream\n";
      state->abnormal_read = true;
      state->cv.notify_all();
      return;
    }
    state->pending.push_back(msg);
    state->cv.notify_one();
  }
}

// Serve newline-delimited JSON-RPC until EOF, or until a line exceeds the size
// ceiling -- at which point we stop serving (the stream is desynchronized and
// cannot be trusted to re-frame). A dedicated stdin reader thread intercepts
// `notifications/cancelled` even while a long-running browser tool is blocked
// on the pipe, while requests themselves execute strictly FIFO on this thread.
// Returns true on clean EOF and false on abnormal teardown.
bool serveRequests(const std::shared_ptr<BrowserControl> &browser,
                   const McpServerPolicy &policy) {
  const auto state = std::make_shared<ServeState>();
  state->browser = browser;

  std::thread reader_thread([state] { runStdinReaderLoop(state); });

  bool clean = true;
  while (true) {
    QJsonObject msg;
    std::shared_ptr<std::atomic<bool>> cancel_flag;
    {
      std::unique_lock<std::mutex> lock(state->mutex);
      state->cv.wait(lock, [&state] {
        return !state->pending.empty() || state->eof || state->abnormal_read ||
               state->stop_requested ||
               state->write_failed.load(std::memory_order_acquire);
      });
      if (state->abnormal_read || state->stop_requested ||
          state->write_failed.load(std::memory_order_acquire)) {
        clean = false;
        break;
      }
      if (state->pending.empty() && state->eof) {
        clean = true;
        break;
      }
      msg = std::move(state->pending.front());
      state->pending.pop_front();
      cancel_flag = std::make_shared<std::atomic<bool>>(false);
      state->active_id = msg.value(QStringLiteral("id"));
      state->active_cancel = cancel_flag;
    }

    // Progress notifications write safely through stdout_mutex while the
    // request runs on this thread.
    McpCallContext call_ctx;
    call_ctx.cancelled = cancel_flag;
    call_ctx.send_notification =
        [state, cancel_flag](const QJsonObject &notification) {
          // A canceled request is not heard of again (MCP cancellation, stdio).
          if (cancel_flag->load(std::memory_order_acquire)) {
            return;
          }
          if (!writeResponseLocked(*state, notification)) {
            const std::lock_guard<std::mutex> lock(state->mutex);
            state->stop_requested = true;
            state->cv.notify_all();
          }
        };

    const std::optional<QJsonObject> response =
        handleRequest(msg, browser.get(), policy, call_ctx);

    {
      const std::lock_guard<std::mutex> lock(state->mutex);
      state->active_id = QJsonValue();
      state->active_cancel.reset();
    }

    if (response.has_value() && !cancel_flag->load(std::memory_order_acquire)) {
      if (!writeResponseLocked(*state, response.value())) {
        std::cerr
            << "chrome-control-mcp: response write failed; closing stream\n";
        const std::lock_guard<std::mutex> lock(state->mutex);
        state->stop_requested = true;
        clean = false;
        break;
      }
    }
  }

  bool reader_finished = false;
  {
    // Clear browser weak_ptr before returning so a detached reader on a broken
    // stdout pipe cannot signal cancellation during teardown.
    const std::lock_guard<std::mutex> lock(state->mutex);
    state->browser.reset();
    state->stop_requested = true;
    reader_finished = state->eof || state->abnormal_read;
  }
  if (reader_finished) {
    reader_thread.join();
  } else {
    reader_thread.detach();
  }
  return clean;
}

// Chrome launches a native messaging host with the calling extension's origin
// (chrome-extension://<id>/) as an argument -- we never get to add our own flag
// to the manifest's `path`, so OUR extension's origin is the signal to run as
// the browser-control relay. The explicit --browser-relay flag is accepted too,
// for local testing.
bool wantsRelayMode(int argc, char *const *argv) {
  if (argv == nullptr) {
    return false;
  }
  for (int i = 1; i < argc; ++i) {
    if (argv[i] != nullptr && (std::strcmp(argv[i], "--browser-relay") == 0 ||
                               isOurExtensionOrigin(argv[i]))) {
      return true;
    }
  }
  return false;
}

bool wantsFlag(int argc, char *const *argv, const char *flag) {
  if (argv == nullptr || flag == nullptr) {
    return false;
  }
  for (int i = 1; i < argc; ++i) {
    if (argv[i] != nullptr && std::strcmp(argv[i], flag) == 0) {
      return true;
    }
  }
  return false;
}

QString flagValue(int argc, char *const *argv, const char *prefix) {
  if (argv == nullptr || prefix == nullptr) {
    return {};
  }
  const QString prefix_str = QString::fromUtf8(prefix);
  for (int i = 1; i < argc; ++i) {
    if (argv[i] == nullptr) {
      continue;
    }
    const QString arg = QString::fromUtf8(argv[i]);
    if (arg.startsWith(prefix_str)) {
      return arg.mid(prefix_str.size());
    }
  }
  return {};
}

int runHelp() {
  const QByteArray text =
      "chrome-control-mcp " + serverVersion().toUtf8() +
      "\n"
      "Local Model Context Protocol (MCP) server driving real Chromium "
      "browsers.\n"
      "\n"
      "Usage:\n"
      "  chrome_control_mcp                          Serve MCP JSON-RPC over "
      "stdio\n"
      "  chrome_control_mcp --install [options]      Install into managed "
      "layout & register native host\n"
      "  chrome_control_mcp --uninstall [options]    Unregister native "
      "messaging host(s)\n"
      "  chrome_control_mcp --doctor                 Print JSON diagnostics of "
      "install, hosts, and policy\n"
      "  chrome_control_mcp --version | -v           Print version and exit\n"
      "  chrome_control_mcp --help | -h              Show this help text\n"
      "\n"
      "Options for --install / --uninstall:\n"
      "  --system                                    Register machine-wide "
      "(HKLM / /etc / /Library)\n"
      "  --browser=chrome|edge|brave|chromium|all    Target browser(s) "
      "(default: chrome)\n"
      "\n"
      "Environment Variables:\n"
      "  CHROME_CONTROL_MCP_SECURITY_PROFILE=read_only\n"
      "  CHROME_CONTROL_MCP_TOOLSET=core|full\n"
      "  CHROME_CONTROL_MCP_REDACT_SENSITIVE_OUTPUT=true|false\n"
      "  CHROME_CONTROL_MCP_DISABLE_UPDATES=true|false\n"
      "  CHROME_CONTROL_MCP_ALLOWED_ORIGINS=<comma-separated origin rules>\n"
      "  CHROME_CONTROL_MCP_BLOCKED_ORIGINS=<comma-separated origin rules>\n"
      "  CHROME_CONTROL_MCP_ALLOW_TOOLS=<comma-separated tool globs>\n"
      "  CHROME_CONTROL_MCP_DENY_TOOLS=<comma-separated tool globs>\n"
      "  CHROME_CONTROL_MCP_AUDIT_LOG=<path to JSONL audit log>\n"
      "  CHROME_CONTROL_MCP_UPLOAD_ROOTS=<allowed upload directories>\n"
      "  CHROME_CONTROL_MCP_OUTPUT_DIR=<directory for PDFs / presentation "
      "PNGs>\n"
      "  CHROME_CONTROL_MCP_CLEAN_BROWSER=visible|headless|off\n"
      "  CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH=<browser to start for profile "
      "\"clean\">\n"
      "  CHROME_CONTROL_MCP_CLEAN_BROWSER_ARGS=<more of its command line>";
  return writeLine(text) ? 0 : 1;
}

int runUninstall(bool system_wide, const QString &browser_spec) {
  bool ok = false;
  const QVector<BrowserChannel> channels =
      parseBrowserChannels(browser_spec, &ok);
  QJsonObject payload;
  if (!ok || channels.isEmpty()) {
    payload.insert(QStringLiteral("ok"), false);
    payload.insert(
        QStringLiteral("error"),
        QStringLiteral("Invalid --browser value '%1'; use chrome, edge, brave, "
                       "chromium, or all.")
            .arg(browser_spec));
  } else {
    bool all_ok = true;
    QJsonArray results;
    for (const BrowserChannel ch : channels) {
      const BrowserExtensionInstaller installer(
          configForBrowserChannel(ch, system_wide));
      const ExtensionInstallResult res = installer.uninstall();
      all_ok = all_ok && res.ok;
      results.append(QJsonObject{
          {QStringLiteral("browser"), browserChannelName(ch)},
          {QStringLiteral("system"), system_wide},
          {QStringLiteral("ok"), res.ok},
          {QStringLiteral("summary"), res.summary},
          {QStringLiteral("detail"), res.detail},
      });
    }
    payload.insert(QStringLiteral("ok"), all_ok);
    payload.insert(QStringLiteral("browsers"), results);
  }
  if (!writeLine(QJsonDocument(payload).toJson(QJsonDocument::Compact))) {
    std::cerr << "chrome-control-mcp: could not report uninstall result\n";
    return 1;
  }
  return payload.value(QStringLiteral("ok")).toBool() ? 0 : 1;
}

int runDoctor() {
  const QString executable =
      QDir::cleanPath(QCoreApplication::applicationFilePath());
  const InstallLayout layout = InstallLayout::resolved(executable);
  const McpServerPolicy policy = McpServerPolicy::fromEnvironment();
  QJsonArray browsers;
  bool any_prepared = false;
  for (const BrowserChannel ch :
       {BrowserChannel::Chrome, BrowserChannel::Edge, BrowserChannel::Brave,
        BrowserChannel::Chromium}) {
    const BrowserExtensionInstaller user_inst(
        configForBrowserChannel(ch, false, executable));
    const BrowserExtensionInstaller sys_inst(
        configForBrowserChannel(ch, true, executable));
    const QString user_state = user_inst.stateString();
    const QString sys_state = sys_inst.stateString();
    if (user_state == QLatin1String("prepared") ||
        sys_state == QLatin1String("prepared")) {
      any_prepared = true;
    }
    browsers.append(QJsonObject{
        {QStringLiteral("browser"), browserChannelName(ch)},
        {QStringLiteral("user_state"), user_state},
        {QStringLiteral("user_registered_exe"),
         user_inst.registeredHostExecutable()},
        {QStringLiteral("system_state"), sys_state},
        {QStringLiteral("system_registered_exe"),
         sys_inst.registeredHostExecutable()},
    });
  }
  const BrowserExtensionInstaller default_installer;
  const QJsonObject payload{
      {QStringLiteral("ok"), default_installer.extensionPresent() &&
                                 !policy.origin_policy.fail_closed &&
                                 !policy.tool_filter.fail_closed},
      {QStringLiteral("version"), serverVersion()},
      {QStringLiteral("executable"), QDir::toNativeSeparators(executable)},
      {QStringLiteral("install_root"), QDir::toNativeSeparators(layout.root)},
      {QStringLiteral("extension_path"),
       QDir::toNativeSeparators(default_installer.config().extension_path)},
      {QStringLiteral("extension_present"),
       default_installer.extensionPresent()},
      {QStringLiteral("any_browser_prepared"), any_prepared},
      {QStringLiteral("browsers"), browsers},
      {QStringLiteral("policies"),
       QJsonObject{
           {QStringLiteral("read_only"), policy.read_only_profile},
           {QStringLiteral("core_toolset"), policy.core_toolset},
           {QStringLiteral("redact_sensitive_output"),
            policy.redact_sensitive_output},
           {QStringLiteral("disable_updates"), policy.disable_updates},
           {QStringLiteral("origin_policy_active"),
            policy.origin_policy.active()},
           {QStringLiteral("origin_policy_fail_closed"),
            policy.origin_policy.fail_closed},
           {QStringLiteral("allowed_origins_count"),
            static_cast<int>(policy.origin_policy.allowed.size())},
           {QStringLiteral("blocked_origins_count"),
            static_cast<int>(policy.origin_policy.blocked.size())},
           {QStringLiteral("allow_tools_count"),
            static_cast<int>(policy.tool_filter.allow_patterns.size())},
           {QStringLiteral("deny_tools_count"),
            static_cast<int>(policy.tool_filter.deny_patterns.size())},
           {QStringLiteral("tool_filter_fail_closed"),
            policy.tool_filter.fail_closed},
           {QStringLiteral("audit_log_configured"),
            !policy.audit_log_path.isEmpty()},
       }},
  };
  if (!writeLine(QJsonDocument(payload).toJson(QJsonDocument::Compact))) {
    std::cerr << "chrome-control-mcp: could not write doctor output\n";
    return 1;
  }
  return payload.value(QStringLiteral("ok")).toBool() ? 0 : 1;
}

// `--install`: put this copy into the managed layout and register the native
// host, then print the two paths that everything else has to name. It exists
// because the first install is the one step an MCP client cannot drive -- the
// client has to be told a command path before it can call a tool -- and because
// a person who downloaded an archive should not have to start a JSON-RPC
// session to install it.
int runInstall(bool system_wide, const QString &browser_spec) {
  bool browser_ok = false;
  const QVector<BrowserChannel> channels =
      parseBrowserChannels(browser_spec, &browser_ok);
  if (!browser_ok || channels.isEmpty()) {
    const QJsonObject bad{
        {QStringLiteral("ok"), false},
        {QStringLiteral("error"),
         QStringLiteral("Invalid --browser value '%1'; use chrome, edge, "
                        "brave, chromium, or all.")
             .arg(browser_spec)}};
    (void)writeLine(QJsonDocument(bad).toJson(QJsonDocument::Compact));
    return 1;
  }
  const QString executable =
      QDir::cleanPath(QCoreApplication::applicationFilePath());
  // A copy already inside the managed layout has nothing to move, but asking it
  // to install is still a reasonable thing to do: it is how a registration that
  // was overwritten by another copy of this program gets repaired. Treat it as
  // "make the registrations name me", not as an error.
  UpdateApplyResult result;
  if (installRootForExecutable(executable).isEmpty()) {
    result = adoptRunningInstall({});
  } else {
    const InstallLayout layout = InstallLayout::resolved(executable);
    result.ok = true;
    // Nothing is copied on this path either: it repairs the registration so
    // it names this copy, which is what a person asking an already-installed
    // build to install itself wants.
    result.unchanged = true;
    result.installed_version = serverVersion();
    result.executable_path = stableExecutablePath(executable);
    result.extension_path = currentExtensionDirectory(layout);
  }
  QJsonObject payload;
  if (!result.ok) {
    payload.insert(QStringLiteral("ok"), false);
    payload.insert(QStringLiteral("error"), result.error);
  } else {
    bool all_ok = true;
    QString first_summary;
    QString first_error;
    QJsonArray browser_results;
    for (const BrowserChannel ch : channels) {
      ExtensionInstallConfig cfg =
          configForBrowserChannel(ch, system_wide, result.executable_path);
      if (ch == BrowserChannel::Chrome && !system_wide &&
          channels.size() == 1) {
        // Preserve default test env overrides
        // (CHROME_CONTROL_MCP_NATIVE_HOST_KEY/DIR) when running the standard
        // single-browser user install.
        cfg = ExtensionInstallConfig{.extension_path = {},
                                     .data_dir = {},
                                     .host_exe_path = result.executable_path,
                                     .native_host_key_path = {},
                                     .native_host_manifest_dir = {},
                                     .system_wide = false};
      }
      BrowserExtensionInstaller installer(std::move(cfg));
      const ExtensionInstallResult registered = installer.install();
      if (first_summary.isEmpty()) {
        first_summary = registered.summary;
      }
      if (!registered.ok && first_error.isEmpty()) {
        first_error = registered.detail;
      }
      all_ok = all_ok && registered.ok;
      browser_results.append(QJsonObject{
          {QStringLiteral("browser"), browserChannelName(ch)},
          {QStringLiteral("system"), system_wide},
          {QStringLiteral("ok"), registered.ok},
          {QStringLiteral("summary"), registered.summary},
      });
    }
    payload.insert(QStringLiteral("ok"), all_ok);
    payload.insert(QStringLiteral("version"), result.installed_version);
    payload.insert(QStringLiteral("command"),
                   QDir::toNativeSeparators(result.executable_path));
    payload.insert(QStringLiteral("extension_path"),
                   QDir::toNativeSeparators(result.extension_path));
    payload.insert(QStringLiteral("native_host"), first_summary);
    payload.insert(QStringLiteral("system"), system_wide);
    payload.insert(QStringLiteral("browsers"), browser_results);
    payload.insert(QStringLiteral("installed"), !result.unchanged);
    if (result.newer_installed) {
      payload.insert(
          QStringLiteral("note"),
          QStringLiteral("Version %1 is installed and current, which is newer "
                         "than this copy (%2), so it was left in place.")
              .arg(result.installed_version, serverVersion()));
    } else if (result.unchanged) {
      payload.insert(
          QStringLiteral("note"),
          QStringLiteral("Version %1 was already installed and already "
                         "current, so nothing was copied. A rebuilt tree of "
                         "the same version needs a new version number; the "
                         "running executable cannot be replaced in place.")
              .arg(result.installed_version));
    }
    if (!all_ok) {
      payload.insert(QStringLiteral("error"), first_error);
    }
  }
  if (!writeLine(QJsonDocument(payload).toJson(QJsonDocument::Compact))) {
    std::cerr << "chrome-control-mcp: could not report the install result\n";
    return 1;
  }
  return payload.value(QStringLiteral("ok")).toBool() ? 0 : 1;
}

} // namespace

int runMcpProcess(int argc, char *const *argv) {
  // Per-monitor-v2 DPI awareness BEFORE any window/monitor query or input
  // injection: without it the OS virtualizes coordinates on
  // scaled/multi-monitor hosts, so GetWindowRect bounds are wrong and any
  // future click/drag would land in the wrong place. Best-effort (older OSes
  // lack the API); the manifest is not used since this is a console child
  // process.
#if defined(Q_OS_WIN) && defined(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
  if (SetProcessDpiAwarenessContext(
          DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) == FALSE) {
    // Best-effort: on a modern OS this succeeds; surface a failure so a
    // virtualized-coordinate session is diagnosable rather than silently wrong.
    // (Older OSes lack the API entirely and compile this branch out.)
    std::cerr
        << "chrome-control-mcp: could not set per-monitor DPI awareness\n";
  }
#endif

  // Binary stdio so message framing is byte-exact in both directions (newline
  // for MCP JSON-RPC, length-prefixed for native messaging). A failure here
  // would corrupt every frame, so fail closed rather than serve on a
  // text-translated stream.
#ifdef Q_OS_WIN
  if (_setmode(_fileno(stdin), _O_BINARY) == -1 ||
      _setmode(_fileno(stdout), _O_BINARY) == -1) {
    std::cerr
        << "chrome-control-mcp: could not set binary stdio mode; aborting\n";
    return 1;
  }
#else
  {
    struct sigaction sa{};
    sa.sa_handler = SIG_IGN;
    sigemptyset(&sa.sa_mask);
    (void)sigaction(SIGPIPE, &sa, nullptr);
  }
#endif

  // Relay mode (launched by Chrome for the browser-control extension): pump
  // length-prefixed native-messaging frames between Chrome and the bridge pipe
  // of the long-lived MCP process, instead of serving newline-delimited
  // JSON-RPC.
  if (wantsRelayMode(argc, argv)) {
    return chrome_control_mcp::runBrowserRelay();
  }

  // CLI modes: no stdio protocol, print output, then exit.
  if (wantsFlag(argc, argv, "--help") || wantsFlag(argc, argv, "-h")) {
    return runHelp();
  }
  if (wantsFlag(argc, argv, "--version") || wantsFlag(argc, argv, "-v")) {
    const QString identity = chrome_control_mcp::serverName() +
                             QStringLiteral(" ") +
                             chrome_control_mcp::serverVersion();
    return writeLine(identity.toUtf8()) ? 0 : 1;
  }
  if (wantsFlag(argc, argv, "--doctor")) {
    return runDoctor();
  }
  if (wantsFlag(argc, argv, "--install")) {
    return runInstall(wantsFlag(argc, argv, "--system"),
                      flagValue(argc, argv, "--browser="));
  }
  if (wantsFlag(argc, argv, "--uninstall")) {
    return runUninstall(wantsFlag(argc, argv, "--system"),
                        flagValue(argc, argv, "--browser="));
  }

  // Enforce the security profile / output redaction the provider gateway set in
  // this process's environment BEFORE touching disk or registry: under the
  // read-only profile, startup must not rewrite native-host registrations.
  const chrome_control_mcp::McpServerPolicy policy =
      chrome_control_mcp::McpServerPolicy::fromEnvironment();

  // MCP server mode: own the browser authority (pipe server + session) so a
  // browser_* tool call drives the live extension through the relay. If the
  // bridge fails to start here (squatted, or another instance owned it at this
  // instant), the browser tools stay listed and each call tries the start
  // again -- the owner may have been a short-lived listing that has since
  // exited -- so a session never has to be restarted to get its browser back.
  // A registration that names this executable but was written by an older
  // release is brought up to date before Chrome next reads it. An update
  // applied by a 1.12 server ran 1.12's code, which lists only the unpacked
  // extension's origin, and Chrome would refuse the Chrome Web Store build
  // until something rewrote it. One file read when it is current; a
  // registration naming another copy is left alone.
  if (!policy.read_only_profile) {
    chrome_control_mcp::BrowserExtensionInstaller installer;
    if (installer.refreshOwnRegistration()) {
      std::cerr << "chrome-control-mcp: brought this server's native-host "
                   "registration up to date\n";
    }
  }

  const auto browser = std::make_shared<chrome_control_mcp::BrowserControl>();
  if (policy.origin_policy.active()) {
    browser->setOriginPolicy(policy.origin_policy.toWireJson());
  }
  // A read-only server starts nothing.
  if (!policy.read_only_profile) {
    browser->setCleanBrowserSettings(
        chrome_control_mcp::CleanBrowserSettings::fromEnvironment());
  }
  QString browser_error;
  if (!browser->start(&browser_error)) {
    std::cerr << "browser control unavailable for now: "
              << browser_error.toStdString()
              << " (retried on the next browser tool call)\n";
  }

  const bool clean_exit = serveRequests(browser, policy);
  browser->stop();
  // A clean EOF (the gateway closed our stdin) exits 0; an abnormal teardown --
  // an oversized line that desynchronized the stream, or a failed response
  // write -- exits non-zero so the parent gateway can distinguish a normal
  // shutdown from a protocol desync rather than reading success.
  return clean_exit ? 0 : 1;
}

} // namespace chrome_control_mcp
