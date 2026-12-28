// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Starting and ending a separate browser on Linux and macOS. The debugging
// pipe is a pair of pipes the browser finds at descriptors 3 and 4, and it
// quits when they close, which is what ends it when this process is killed.

#include "chrome_control_mcp/clean_browser.h"

#include "chrome_control_mcp/error_out.h"
#include "chrome_control_mcp/posix_poll.h"

#include <QFile>

#include <algorithm>
#include <array>
#include <cerrno>
#include <csignal>
#include <iterator>
#include <limits>
#include <system_error>
#include <thread>
#include <vector>

#include <fcntl.h>
#include <poll.h>
#include <spawn.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

namespace chrome_control_mcp {
namespace {

// Where the browser reads what it is told, and writes what it answers.
constexpr int kBrowserReads = 3;
constexpr int kBrowserWrites = 4;
// This process's own ends stay clear of those two, so that putting the
// browser's ends there in the new process cannot land on one of them.
constexpr int kFirstOwnDescriptor = 10;
constexpr qsizetype kReadBytes = 65'536;
constexpr std::chrono::milliseconds kExitPoll{10};

QString reason(int code) {
  return QString::fromStdString(
      std::error_code(code, std::generic_category()).message());
}

void closeDescriptor(int &descriptor) {
  if (descriptor >= 0) {
    (void)::close(descriptor);
    descriptor = -1;
  }
}

// Closes on destruction unless taken.
class Descriptor {
public:
  Descriptor() = default;
  explicit Descriptor(int value) : value_(value) {}
  ~Descriptor() { closeDescriptor(value_); }
  Descriptor(const Descriptor &) = delete;
  Descriptor &operator=(const Descriptor &) = delete;
  Descriptor(Descriptor &&) = delete;
  Descriptor &operator=(Descriptor &&) = delete;

  [[nodiscard]] int get() const { return value_; }
  [[nodiscard]] int take() { return std::exchange(value_, -1); }
  void put(int value) {
    closeDescriptor(value_);
    value_ = value;
  }

private:
  int value_{-1};
};

// A pipe whose ends no program started later inherits.
bool makePipe(Descriptor &reads, Descriptor &writes) {
  std::array<int, 2> ends{-1, -1};
  if (::pipe(ends.data()) != 0) {
    return false;
  }
  const Descriptor low_read(ends.at(0));
  const Descriptor low_write(ends.at(1));
  // NOLINTBEGIN(cppcoreguidelines-pro-type-vararg) -- POSIX fcntl is variadic.
  reads.put(::fcntl(low_read.get(), F_DUPFD_CLOEXEC, kFirstOwnDescriptor));
  writes.put(::fcntl(low_write.get(), F_DUPFD_CLOEXEC, kFirstOwnDescriptor));
  // NOLINTEND(cppcoreguidelines-pro-type-vararg)
  return reads.get() >= 0 && writes.get() >= 0;
}

// Strings as the array of pointers exec takes them in.
class CStrings {
public:
  explicit CStrings(const QList<QByteArray> &strings) : strings_(strings) {
    pointers_.reserve(static_cast<std::size_t>(strings_.size()) + 1);
    std::transform(strings_.begin(), strings_.end(),
                   std::back_inserter(pointers_),
                   [](QByteArray &each) { return each.data(); });
    pointers_.push_back(nullptr);
  }
  [[nodiscard]] char *const *data() const { return pointers_.data(); }

private:
  QList<QByteArray> strings_;
  std::vector<char *> pointers_;
};

// waitpid, asked again when a signal interrupted it.
pid_t waitForProcess(pid_t pid, int options) {
  pid_t seen = ::waitpid(pid, nullptr, options);
  while (seen < 0 && errno == EINTR) {
    seen = ::waitpid(pid, nullptr, options);
  }
  return seen;
}

unsigned int spawnFlags() {
  const unsigned int flags = static_cast<unsigned int>(POSIX_SPAWN_SETPGROUP) |
                             static_cast<unsigned int>(POSIX_SPAWN_SETSIGMASK) |
                             static_cast<unsigned int>(POSIX_SPAWN_SETSIGDEF);
#ifdef Q_OS_MACOS
  return flags | static_cast<unsigned int>(POSIX_SPAWN_CLOEXEC_DEFAULT);
#else
  return flags;
#endif
}

// How the new process differs from this one.
class SpawnSetup {
public:
  SpawnSetup() : ok_(posix_spawn_file_actions_init(&actions_) == 0) {
    if (ok_ && posix_spawnattr_init(&attributes_) != 0) {
      (void)posix_spawn_file_actions_destroy(&actions_);
      ok_ = false;
    }
  }
  ~SpawnSetup() {
    if (ok_) {
      (void)posix_spawnattr_destroy(&attributes_);
      (void)posix_spawn_file_actions_destroy(&actions_);
    }
  }
  SpawnSetup(const SpawnSetup &) = delete;
  SpawnSetup &operator=(const SpawnSetup &) = delete;
  SpawnSetup(SpawnSetup &&) = delete;
  SpawnSetup &operator=(SpawnSetup &&) = delete;

  // The browser's descriptors: nothing of this server's MCP stream, its error
  // output to @p log, and the pipes. A process group of its own, so the whole
  // of it can be ended and a Ctrl-C meant for the server is not also its. The
  // signals this server ignores or blocks are as any program expects them.
  [[nodiscard]] bool fill(const QByteArray &log, int browser_reads,
                          int browser_writes) {
    sigset_t none;
    sigset_t defaults;
    (void)sigemptyset(&none);
    (void)sigemptyset(&defaults);
    (void)sigaddset(&defaults, SIGPIPE);
    return ok_ &&
           posix_spawn_file_actions_addopen(&actions_, STDIN_FILENO,
                                            "/dev/null", O_RDONLY, 0) == 0 &&
           posix_spawn_file_actions_addopen(&actions_, STDOUT_FILENO,
                                            "/dev/null", O_WRONLY, 0) == 0 &&
           posix_spawn_file_actions_addopen(
               &actions_, STDERR_FILENO, log.constData(),
               O_WRONLY | O_CREAT | O_EXCL, 0600) == 0 &&
           posix_spawn_file_actions_adddup2(&actions_, browser_reads,
                                            kBrowserReads) == 0 &&
           posix_spawn_file_actions_adddup2(&actions_, browser_writes,
                                            kBrowserWrites) == 0 &&
           posix_spawnattr_setpgroup(&attributes_, 0) == 0 &&
           posix_spawnattr_setsigmask(&attributes_, &none) == 0 &&
           posix_spawnattr_setsigdefault(&attributes_, &defaults) == 0 &&
           posix_spawnattr_setflags(&attributes_,
                                    static_cast<short>(spawnFlags())) == 0;
  }

  [[nodiscard]] const posix_spawn_file_actions_t *actions() const {
    return &actions_;
  }
  [[nodiscard]] const posix_spawnattr_t *attributes() const {
    return &attributes_;
  }

private:
  posix_spawn_file_actions_t actions_{};
  posix_spawnattr_t attributes_{};
  bool ok_;
};

} // namespace

std::unique_ptr<BrowserProcess> BrowserProcess::start(const Start &what,
                                                      QString *error) {
  Descriptor browser_reads;
  Descriptor to_browser;
  Descriptor from_browser;
  Descriptor browser_writes;
  if (!makePipe(browser_reads, to_browser) ||
      !makePipe(from_browser, browser_writes)) {
    setError(error, QStringLiteral("Cannot make the browser's debugging "
                                   "pipe: %1")
                        .arg(reason(errno)));
    return nullptr;
  }
  SpawnSetup setup;
  if (!setup.fill(QFile::encodeName(what.log_path), browser_reads.get(),
                  browser_writes.get())) {
    setError(error, QStringLiteral("Cannot prepare the browser's process."));
    return nullptr;
  }
  const QByteArray program = QFile::encodeName(what.program);
  QList<QByteArray> arguments{program};
  for (const QString &argument : what.arguments) {
    arguments.append(QFile::encodeName(argument));
  }
  QList<QByteArray> environment;
  for (const QString &variable : what.environment) {
    environment.append(variable.toLocal8Bit());
  }
  pid_t started = -1;
  const int failed = posix_spawn(&started, program.constData(), setup.actions(),
                                 setup.attributes(), CStrings(arguments).data(),
                                 CStrings(environment).data());
  if (failed != 0 || started <= 0) {
    setError(error, QStringLiteral("Cannot start %1: %2")
                        .arg(what.program, reason(failed)));
    return nullptr;
  }
  std::unique_ptr<BrowserProcess> process(new BrowserProcess);
  process->pid_ = static_cast<quint64>(started);
  process->to_browser_ = to_browser.take();
  process->from_browser_ = from_browser.take();
  return process;
}

BrowserProcess::~BrowserProcess() {
  end();
  closeDescriptor(to_browser_);
  closeDescriptor(from_browser_);
}

bool BrowserProcess::running() {
  if (pid_ == 0 || ended_) {
    return false;
  }
  // Zero is a process that has not ended. An error is one that is not this
  // process's to wait for any more, which is as gone as one that ended.
  ended_ = waitForProcess(static_cast<pid_t>(pid_), WNOHANG) != 0;
  return !ended_;
}

bool BrowserProcess::waitForExit(std::chrono::milliseconds timeout) {
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  while (running()) {
    if (std::chrono::steady_clock::now() >= deadline) {
      return false;
    }
    std::this_thread::sleep_for(kExitPoll);
  }
  return true;
}

void BrowserProcess::end() {
  if (!running()) {
    return;
  }
  const auto browser = static_cast<pid_t>(pid_);
  // The group, which the browser leads, and the browser itself should the
  // group not exist yet.
  (void)::kill(-browser, SIGKILL);
  (void)::kill(browser, SIGKILL);
  (void)waitForProcess(browser, 0);
  ended_ = true;
}

bool BrowserProcess::write(const QByteArray &bytes) {
  qsizetype sent = 0;
  while (sent < bytes.size()) {
    const ssize_t wrote =
        ::write(to_browser_, bytes.constData() + sent,
                static_cast<std::size_t>(bytes.size() - sent));
    if (wrote < 0 && errno == EINTR) {
      continue;
    }
    if (wrote <= 0) {
      return false;
    }
    sent += wrote;
  }
  return true;
}

bool BrowserProcess::read(QByteArray *into, std::chrono::milliseconds timeout) {
  pollfd waiting{};
  waiting.fd = from_browser_;
  waiting.events = POLLIN;
  const int ready = ::poll(&waiting, 1, static_cast<int>(timeout.count()));
  if (ready == 0 || (ready < 0 && errno == EINTR)) {
    return true; // nothing yet
  }
  if (ready < 0 || pollReported(waiting.revents, POLLNVAL)) {
    return false;
  }
  std::array<char, kReadBytes> buffer{};
  const ssize_t got = ::read(from_browser_, buffer.data(), buffer.size());
  if (got < 0) {
    return errno == EINTR || errno == EAGAIN;
  }
  if (got == 0) {
    return false;
  }
  into->append(buffer.data(), static_cast<qsizetype>(got));
  return true;
}

} // namespace chrome_control_mcp
