// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/windows_process_identity.h"

#include <QFileInfo>

#include <vector>

#include <windows.h>

namespace chrome_control_mcp {
namespace {

// Initial wide-char buffer for QueryFullProcessImageNameW, grown up to the
// Win32 extended-length path ceiling if a path exceeds it.
constexpr DWORD kInitialImagePathBufferChars = MAX_PATH * 2;
constexpr DWORD kMaxImagePathBufferChars = 32768;

// One implementation for both questions. GetCurrentProcess() answers about us
// and a real handle answers about a peer, through the SAME call -- which is the
// whole point: two different calls gave two different names for one file.
QString imageOfProcess(HANDLE process) {
  DWORD capacity = kInitialImagePathBufferChars;
  std::vector<wchar_t> buffer(capacity);
  while (true) {
    DWORD size = capacity;
    if (QueryFullProcessImageNameW(process, 0, buffer.data(), &size) != FALSE) {
      // QueryFullProcessImageNameW already answers with the path the filesystem
      // resolved, past the junction a managed install is launched through (Qt's
      // canonicalFilePath() does not follow junctions). canonicalFilePath()
      // then evens out spelling, and returns empty for a path that no longer
      // names a file -- which callers already treat as "could not identify",
      // the safe answer.
      return QFileInfo(
                 QString::fromWCharArray(buffer.data(), static_cast<int>(size)))
          .canonicalFilePath();
    }
    if (GetLastError() != ERROR_INSUFFICIENT_BUFFER ||
        capacity >= kMaxImagePathBufferChars) {
      return {};
    }
    capacity = capacity > kMaxImagePathBufferChars / 2
                   ? kMaxImagePathBufferChars
                   : capacity * 2;
    buffer.resize(capacity);
  }
}

} // namespace

QString processImage(quint32 pid) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE,
                               static_cast<DWORD>(pid));
  if (process == nullptr) {
    return {};
  }
  const QString image = imageOfProcess(process);
  CloseHandle(process);
  return image;
}

QString ownProcessImage() {
  // A pseudo-handle: it is not a resource and must not be closed.
  return imageOfProcess(GetCurrentProcess());
}

bool isOwnExecutable(quint32 pid) {
  const QString peer = processImage(pid);
  const QString own = ownProcessImage();
  // Windows paths are case-insensitive, and the two sides can be spelled with
  // different case even after canonicalization.
  return !peer.isEmpty() && !own.isEmpty() &&
         peer.compare(own, Qt::CaseInsensitive) == 0;
}

} // namespace chrome_control_mcp
