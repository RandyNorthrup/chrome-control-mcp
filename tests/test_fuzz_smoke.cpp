// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Deterministic + PRNG smoke driver for the libFuzzer entry point so the C++
// fuzz target compiles and runs under CTest (including ASan/UBSan and TSan) on
// every push without requiring libFuzzer runtime support on every compiler.

#include <QtTest/QtTest>

#include <cstddef>
#include <cstdint>
#include <random>
#include <string>
#include <vector>

extern "C" int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size);

class FuzzSmokeTests : public QObject {
  Q_OBJECT

private slots:
  void runsSeedAndMutatedInputsWithoutCrashing() {
    const std::vector<std::string> seeds = {
        "",
        "{}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/list\"}",
        std::string("\x02\x00\x00\x00{}", 6),
        "\xff\xff\xff\xff{\"a\":1}",
        "javascript:alert(1)",
        "https://example.com/path?x=1",
        "../escape\\CON.txt",
        "(*LIMIT_MATCH=999999)(a+)+$",
        "(?R)(?1)\\1\\g<1>",
    };
    for (const std::string &seed : seeds) {
      const int rc = LLVMFuzzerTestOneInput(
          reinterpret_cast<const uint8_t *>(seed.data()), seed.size());
      QCOMPARE(rc, 0);
    }

    std::mt19937_64 rng(0xC0DEFACE12345678ULL);
    std::vector<uint8_t> buf;
    for (int iter = 0; iter < 500; ++iter) {
      const size_t len = static_cast<size_t>(rng() % 256U);
      buf.resize(len);
      for (uint8_t &byte : buf) {
        byte = static_cast<uint8_t>(rng() & 0xFFU);
      }
      const int rc = LLVMFuzzerTestOneInput(buf.data(), buf.size());
      QCOMPARE(rc, 0);
    }
  }
};

QTEST_APPLESS_MAIN(FuzzSmokeTests)
#include "test_fuzz_smoke.moc"
