import Security
import SwiftUI

@MainActor @Observable
final class Destination {
  private(set) var receiver: Receiver?
  private let key: [String: Any]

  init(service: String = "Drop.destination") {
    key = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: "address",
    ]
    reload()
  }

  var suggestion: String {
    if let receiver { return receiver.base.absoluteString }
    guard let host = Bundle.main.object(forInfoDictionaryKey: "DropHost") as? String,
      let proposed = Receiver("https://\(host)")
    else { return "" }
    return proposed.base.absoluteString
  }

  func reload() {
    var query = key
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    receiver = nil
    if status == errSecSuccess, let data = result as? Data {
      receiver = Receiver(String(decoding: data, as: UTF8.self))
    } else if status == errSecItemNotFound, let previous = UserDefaults.standard.string(forKey: "address"),
      let migrated = Receiver(previous), save(migrated)
    {
      UserDefaults.standard.removeObject(forKey: "address")
    }
  }

  func save(_ new: Receiver) -> Bool {
    let fields: [String: Any] = [
      kSecValueData as String: Data(new.base.absoluteString.utf8),
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    var status = SecItemUpdate(key as CFDictionary, fields as CFDictionary)
    if status == errSecItemNotFound {
      let item = key.merging(fields) { _, value in value }
      status = SecItemAdd(item as CFDictionary, nil)
    }
    guard status == errSecSuccess else { return false }
    receiver = new
    return true
  }
}

struct Connection: View {
  let destination: Destination
  var confirmLabel = "保存"
  var onSave: (() -> Void)?
  var onCancel: (() -> Void)?
  @State private var input = ""
  @State private var failed = false
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("https://mac.example.ts.net", text: $input)
            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        } header: {
          Text("Tailscale 地址")
        } footer: {
          Text("在 Mac 上运行 drop serve 查看地址。下次共享给 Drop 时，录音会直接发到这台 Mac。")
        }
      }
      .navigationTitle("连接 Mac")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("取消") {
            if let onCancel { onCancel() } else { dismiss() }
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(confirmLabel) {
            guard let receiver = Receiver(input) else { return }
            guard destination.save(receiver) else { failed = true; return }
            if let onSave { onSave() } else { dismiss() }
          }.disabled(Receiver(input) == nil)
        }
      }
      .alert("无法保存地址，请解锁手机后重试。", isPresented: $failed) { Button("好") {} }
    }.onAppear { input = destination.suggestion }
  }
}
