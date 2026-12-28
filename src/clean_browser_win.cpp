// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Starting and ending a separate browser on Windows. The debugging pipe is a
// pair of anonymous pipes whose handles the browser inherits and is told the
// numbers of. Two things end the browser when this process is killed: the
// pipes closing, and the job object it runs in.

#include "chrome_control_mcp/clean_browser.h"

#include "chrome_control_mcp/error_out.h"

#include <QDir>
#include <QStringList>

#include <algorithm>
#include <array>
#include <cstddef>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

namespace chrome_control_mcp {
namespace {

constexpr DWORD kReadBytes = 65'536;
// Anonymous pipes cannot be waited on; how often one is looked at instead.
constexpr std::chrono::milliseconds kReadPoll{5};
constexpr DWORD kEndedExitCode = 1;
constexpr DWORD kEndWaitMs = 5'000;

QString lastError(const QString &call) {
  return QStringLiteral("%1 failed (GetLastError=%2)")
      .arg(call)
      .arg(GetLastError());
}

void closeHandle(void *&handle) {
  if (handle != nullptr && handle != INVALID_HANDLE_VALUE) {
    CloseHandle(handle);
  }
  handle = nullptr;
}

// Closes on destruction unless taken.
class Handle {
public:
  Handle() = default;
  ~Handle() { closeHandle(value_); }
  Handle(const Handle &) = delete;
  Handle &operator=(const Handle &) = delete;
  Handle(Handle &&) = delete;
  Handle &operator=(Handle &&) = delete;

  [[nodiscard]] HANDLE get() const { return value_; }
  [[nodiscard]] HANDLE take() { return std::exchange(value_, nullptr); }
  void put(HANDLE value) {
    closeHandle(value_);
    value_ = value == INVALID_HANDLE_VALUE ? nullptr : value;
  }

private:
  void *value_{nullptr};
};

// An anonymous pipe of which the browser inherits one end and only that one.
bool makePipe(Handle &reads, Handle &writes, bool browser_reads) {
  SECURITY_ATTRIBUTES inheritable{};
  inheritable.nLength = sizeof(inheritable);
  inheritable.bInheritHandle = TRUE;
  HANDLE read_end = nullptr;
  HANDLE write_end = nullptr;
  if (CreatePipe(&read_end, &write_end, &inheritable, 0) == FALSE) {
    return false;
  }
  reads.put(read_end);
  writes.put(write_end);
  return SetHandleInformation(browser_reads ? write_end : read_end,
                              HANDLE_FLAG_INHERIT, 0) != FALSE;
}

HANDLE openForBrowser(const QString &path, DWORD access, DWORD creation) {
  SECURITY_ATTRIBUTES inheritable{};
  inheritable.nLength = sizeof(inheritable);
  inheritable.bInheritHandle = TRUE;
  return CreateFileW(QDir::toNativeSeparators(path).toStdWString().c_str(),
                     access, FILE_SHARE_READ | FILE_SHARE_WRITE, &inheritable,
                     creation, FILE_ATTRIBUTE_NORMAL, nullptr);
}

// @p argument as a program reads it back from its command line: quotes and the
// backslashes before them escaped (CommandLineToArgvW's rules).
QString quoted(const QString &argument) {
  if (!argument.isEmpty() && !argument.contains(QLatin1Char(' ')) &&
      !argument.contains(QLatin1Char('\t')) &&
      !argument.contains(QLatin1Char('"'))) {
    return argument;
  }
  QString out(QLatin1Char('"'));
  qsizetype backslashes = 0;
  for (const QChar each : argument) {
    if (each == QLatin1Char('\\')) {
      ++backslashes;
      continue;
    }
    if (each == QLatin1Char('"')) {
      out += QString(backslashes * 2 + 1, QLatin1Char('\\'));
    } else {
      out += QString(backslashes, QLatin1Char('\\'));
    }
    backslashes = 0;
    out += each;
  }
  out += QString(backslashes * 2, QLatin1Char('\\'));
  return out + QLatin1Char('"');
}

// The environment as CreateProcess takes it: the variables in order, each
// ended by a zero, and one more at the end.
std::vector<wchar_t> environmentBlock(QStringList variables) {
  variables.sort(Qt::CaseInsensitive);
  std::vector<wchar_t> block;
  for (const QString &variable : std::as_const(variables)) {
    const std::wstring wide = variable.toStdWString();
    block.insert(block.end(), wide.cbegin(), wide.cend());
    block.push_back(L'\0');
  }
  block.push_back(L'\0');
  return block;
}

// The list that says which handles the browser inherits: without it, every
// inheritable handle of this process would go along.
class InheritedHandles {
public:
  explicit InheritedHandles(const std::array<HANDLE, 4> &handles)
      : handles_(handles) {
    SIZE_T size = 0;
    (void)InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    buffer_.resize(size);
    auto *list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(buffer_.data());
    if (size == 0 ||
        InitializeProcThreadAttributeList(list, 1, 0, &size) == FALSE) {
      return;
    }
    list_ = list;
    ok_ = UpdateProcThreadAttribute(
              list_, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles_.data(),
              handles_.size() * sizeof(HANDLE), nullptr, nullptr) != FALSE;
  }
  ~InheritedHandles() {
    if (list_ != nullptr) {
      DeleteProcThreadAttributeList(list_);
    }
  }
  InheritedHandles(const InheritedHandles &) = delete;
  InheritedHandles &operator=(const InheritedHandles &) = delete;
  InheritedHandles(InheritedHandles &&) = delete;
  InheritedHandles &operator=(InheritedHandles &&) = delete;

  [[nodiscard]] bool ok() const { return ok_; }
  [[nodiscard]] LPPROC_THREAD_ATTRIBUTE_LIST list() const { return list_; }

private:
  std::array<HANDLE, 4> handles_;
  std::vector<std::byte> buffer_;
  LPPROC_THREAD_ATTRIBUTE_LIST list_{nullptr};
  bool ok_{false};
};

// A job whose processes end when its last handle closes, as this process's
// does however this process ends.
HANDLE makeJob() {
  HANDLE job = CreateJobObjectW(nullptr, nullptr);
  if (job == nullptr) {
    return nullptr;
  }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits,
                              sizeof(limits)) == FALSE) {
    CloseHandle(job);
    return nullptr;
  }
  return job;
}

} // namespace

std::unique_ptr<BrowserProcess> BrowserProcess::start(const Start &start,
                                                      QString *error) {
  Handle browser_reads;
  Handle to_browser;
  Handle from_browser;
  Handle browser_writes;
  if (!makePipe(browser_reads, to_browser, true) ||
      !makePipe(from_browser, browser_writes, false)) {
    setError(error, lastError(QStringLiteral("Making the browser's debugging "
                                             "pipe")));
    return nullptr;
  }
  Handle log;
  log.put(openForBrowser(start.log_path, GENERIC_WRITE, CREATE_NEW));
  Handle nothing;
  nothing.put(openForBrowser(QStringLiteral("NUL"),
                             GENERIC_READ | GENERIC_WRITE, OPEN_EXISTING));
  if (log.get() == nullptr || nothing.get() == nullptr) {
    setError(error, lastError(QStringLiteral("Opening the browser's log")));
    return nullptr;
  }
  const InheritedHandles inherited(
      {browser_reads.get(), browser_writes.get(), log.get(), nothing.get()});
  if (!inherited.ok()) {
    setError(error, lastError(QStringLiteral("Preparing the browser's "
                                             "process")));
    return nullptr;
  }

  const auto number = [](HANDLE handle) {
    return static_cast<quint32>(reinterpret_cast<quintptr>(handle));
  };
  QStringList words{quoted(QDir::toNativeSeparators(start.program)),
                    QStringLiteral("--remote-debugging-io-pipes=%1,%2")
                        .arg(number(browser_reads.get()))
                        .arg(number(browser_writes.get()))};
  for (const QString &argument : start.arguments) {
    words.append(quoted(argument));
  }
  std::wstring command_line = words.join(QLatin1Char(' ')).toStdWString();
  std::vector<wchar_t> environment = environmentBlock(start.environment);

  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = nothing.get();
  startup.StartupInfo.hStdOutput = nothing.get();
  startup.StartupInfo.hStdError = log.get();
  startup.lpAttributeList = inherited.list();
  PROCESS_INFORMATION started{};
  // Suspended until it is in its job, so nothing it starts is outside it.
  if (CreateProcessW(
          QDir::toNativeSeparators(start.program).toStdWString().c_str(),
          command_line.data(), nullptr, nullptr, TRUE,
          CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
              EXTENDED_STARTUPINFO_PRESENT,
          environment.data(), nullptr, &startup.StartupInfo,
          &started) == FALSE) {
    setError(error,
             lastError(QStringLiteral("Starting %1").arg(start.program)));
    return nullptr;
  }
  std::unique_ptr<BrowserProcess> process(new BrowserProcess);
  process->pid_ = started.dwProcessId;
  process->process_ = started.hProcess;
  process->to_browser_ = to_browser.take();
  process->from_browser_ = from_browser.take();
  // Without a job the closing pipes still end the browser.
  Handle job;
  job.put(makeJob());
  if (job.get() != nullptr &&
      AssignProcessToJobObject(job.get(), started.hProcess) != FALSE) {
    process->job_ = job.take();
  }
  const bool resumed = ResumeThread(started.hThread) != static_cast<DWORD>(-1);
  if (!resumed) {
    setError(error,
             lastError(QStringLiteral("Starting %1").arg(start.program)));
  }
  CloseHandle(started.hThread);
  return resumed ? std::move(process) : nullptr;
}

BrowserProcess::~BrowserProcess() {
  end();
  closeHandle(to_browser_);
  closeHandle(from_browser_);
  closeHandle(job_);
  closeHandle(process_);
}

bool BrowserProcess::running() {
  return process_ != nullptr &&
         WaitForSingleObject(process_, 0) == WAIT_TIMEOUT;
}

bool BrowserProcess::waitForExit(std::chrono::milliseconds timeout) {
  return process_ == nullptr ||
         WaitForSingleObject(process_, static_cast<DWORD>(timeout.count())) ==
             WAIT_OBJECT_0;
}

void BrowserProcess::end() {
  if (!running()) {
    return;
  }
  if (job_ == nullptr || TerminateJobObject(job_, kEndedExitCode) == FALSE) {
    (void)TerminateProcess(process_, kEndedExitCode);
  }
  (void)WaitForSingleObject(process_, kEndWaitMs);
}

bool BrowserProcess::write(const QByteArray &bytes) {
  qsizetype sent = 0;
  while (sent < bytes.size()) {
    DWORD wrote = 0;
    if (WriteFile(to_browser_, bytes.constData() + sent,
                  static_cast<DWORD>(bytes.size() - sent), &wrote,
                  nullptr) == FALSE ||
        wrote == 0) {
      return false;
    }
    sent += static_cast<qsizetype>(wrote);
  }
  return true;
}

bool BrowserProcess::read(QByteArray *into, std::chrono::milliseconds timeout) {
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  for (;;) {
    DWORD available = 0;
    if (PeekNamedPipe(from_browser_, nullptr, 0, nullptr, &available,
                      nullptr) == FALSE) {
      return false;
    }
    if (available > 0) {
      QByteArray piece(static_cast<qsizetype>(std::min(available, kReadBytes)),
                       Qt::Uninitialized);
      DWORD got = 0;
      if (ReadFile(from_browser_, piece.data(),
                   static_cast<DWORD>(piece.size()), &got, nullptr) == FALSE ||
          got == 0) {
        return false;
      }
      into->append(piece.constData(), static_cast<qsizetype>(got));
      return true;
    }
    if (std::chrono::steady_clock::now() >= deadline) {
      return true; // nothing yet
    }
    std::this_thread::sleep_for(kReadPoll);
  }
}

} // namespace chrome_control_mcp
