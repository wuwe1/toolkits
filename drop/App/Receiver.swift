import Foundation

enum DeliveryError: LocalizedError {
  case noReceipt
  case unauthorized
  case tooLarge
  case invalidAudio

  var errorDescription: String? {
    switch self {
    case .noReceipt: "Mac 未确认收到，请检查地址和连接后重试。"
    case .unauthorized: "这台设备没有访问权限。请检查 Tailscale 账号或 Mac 上的手机配对设置。"
    case .tooLarge: "录音超过 256 MB，请分段发送。"
    case .invalidAudio: "Mac 无法识别这段录音，请先在手机上试听。"
    }
  }
}

struct Receiver: Sendable {
  let base: URL

  init?(_ address: String) {
    let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let url = URL(string: text, encodingInvalidCharacters: false),
      url.scheme == "https", let host = url.host(), host.hasSuffix(".ts.net"), host.split(separator: ".").count == 4,
      url.user == nil, url.password == nil, url.port == nil,
      url.path.isEmpty || url.path == "/", url.query == nil, url.fragment == nil
    else { return nil }
    base = url
  }

  private struct Receipt: Decodable {
    let id: UUID
  }

  static func receipt(_ data: Data, status: Int) throws -> UUID {
    switch status {
    case 200, 201:
      guard let receipt = try? JSONDecoder().decode(Receipt.self, from: data) else { throw DeliveryError.noReceipt }
      return receipt.id
    case 403: throw DeliveryError.unauthorized
    case 413: throw DeliveryError.tooLarge
    case 415: throw DeliveryError.invalidAudio
    default: throw DeliveryError.noReceipt
    }
  }

  func upload(_ draft: Recording) async throws -> UUID {
    var request = URLRequest(url: base.appending(path: "recordings").appending(path: draft.id.uuidString))
    request.httpMethod = "PUT"
    request.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
    let (data, response) = try await URLSession.shared.upload(
      for: request, fromFile: draft.file, delegate: NoRedirect())
    guard let http = response as? HTTPURLResponse else { throw DeliveryError.noReceipt }
    return try Self.receipt(data, status: http.statusCode)
  }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}
