// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/mcp_entry.h"

#include <QCoreApplication>
#include <QtEnvironmentVariables>

#include <iostream>

int main(int argc, char **argv) {
  // An agent supplies regular expressions (browser_find, browser_wait_for), and
  // page text can shape what it asks for. PCRE2's JIT compiler has had a stack
  // overflow reachable from the pattern alone (GHSA-46fg-xrp3-pq67, fixed in
  // PCRE2 10.50); its interpreter did not. Qt reads this once, at the first
  // match, so it is set before anything can run one. The patterns here are
  // short and their input bounded, so the interpreter costs nothing noticeable.
  if (!qputenv("QT_ENABLE_REGEXP_JIT", "0")) {
    std::cerr << "chrome-control-mcp: could not turn off the regex JIT\n";
  }

  // QCoreApplication provides a reliable absolute executable path on every
  // platform. The installer and peer-identity checks depend on it; no event
  // loop is started.
  const QCoreApplication application(argc, argv);

  // Same executable serves both roles. Chrome supplies its pinned extension
  // origin when launching native-host mode; every other invocation serves MCP
  // over stdio.
  return chrome_control_mcp::runMcpProcess(argc, argv);
}
