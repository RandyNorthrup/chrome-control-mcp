// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

#include "chrome_control_mcp/native_messaging.h"

#include <QJsonDocument>
#include <QtEndian>

namespace chrome_control_mcp {

namespace {
// Every native-messaging frame is prefixed with a little-endian uint32 length
// header; this is that header's width in bytes.
constexpr int kLengthPrefixBytes = 4;
} // namespace

QByteArray encodeFrame(const QJsonObject &message) {
  const QByteArray body = QJsonDocument(message).toJson(QJsonDocument::Compact);
  if (body.isEmpty() || body.size() > kMaxNativeMessageBytes) {
    return {};
  }
  QByteArray frame;
  frame.reserve(kLengthPrefixBytes + body.size());
  const quint32 length =
      qToLittleEndian<quint32>(static_cast<quint32>(body.size()));
  frame.append(reinterpret_cast<const char *>(&length), kLengthPrefixBytes);
  frame.append(body);
  return frame;
}

bool parseFrameBody(const QByteArray &body, QJsonObject *out, QString *error) {
  if (body.isEmpty()) {
    if (error != nullptr) {
      *error = QStringLiteral("Native message length is zero");
    }
    return false;
  }
  if (body.size() > kMaxNativeMessageBytes) {
    if (error != nullptr) {
      *error =
          QStringLiteral("Native message length %1 exceeds the %2-byte cap")
              .arg(body.size())
              .arg(kMaxNativeMessageBytes);
    }
    return false;
  }
  QJsonParseError parse_error;
  const QJsonDocument doc = QJsonDocument::fromJson(body, &parse_error);
  if (parse_error.error != QJsonParseError::NoError || !doc.isObject()) {
    if (error != nullptr) {
      *error = QStringLiteral("Native message is not a JSON object: %1")
                   .arg(parse_error.errorString());
    }
    return false;
  }
  if (out != nullptr) {
    *out = doc.object();
  }
  return true;
}

NativeFrame parseFrame(const QByteArray &buffer) {
  NativeFrame frame;
  if (buffer.size() < kLengthPrefixBytes) {
    frame.status = NativeFrame::Status::NeedMore;
    return frame;
  }
  const quint32 length = qFromLittleEndian<quint32>(
      reinterpret_cast<const uchar *>(buffer.constData()));
  if (length == 0) {
    frame.status = NativeFrame::Status::Error;
    frame.error = QStringLiteral("Native message length is zero");
    return frame;
  }
  if (length > static_cast<quint32>(kMaxNativeMessageBytes)) {
    frame.status = NativeFrame::Status::Error;
    frame.error =
        QStringLiteral("Native message length %1 exceeds the %2-byte cap")
            .arg(length)
            .arg(kMaxNativeMessageBytes);
    return frame;
  }
  const int total = kLengthPrefixBytes + static_cast<int>(length);
  if (buffer.size() < total) {
    frame.status = NativeFrame::Status::NeedMore;
    return frame;
  }
  const QByteArray bodyView = QByteArray::fromRawData(
      buffer.constData() + kLengthPrefixBytes, static_cast<qsizetype>(length));
  if (!parseFrameBody(bodyView, &frame.message, &frame.error)) {
    frame.status = NativeFrame::Status::Error;
    return frame;
  }
  frame.status = NativeFrame::Status::Ok;
  frame.consumed = total;
  return frame;
}

} // namespace chrome_control_mcp
