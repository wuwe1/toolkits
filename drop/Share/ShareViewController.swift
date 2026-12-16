import SwiftUI
import UIKit

@MainActor
final class ShareViewController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    guard let context = extensionContext else { return }
    let items = context.inputItems.compactMap { $0 as? NSExtensionItem }
      .flatMap { $0.attachments ?? [] }.compactMap(AudioImport.init)
    let host = UIHostingController(rootView: ShareView(transfer: Transfer(items: items), context: context))
    addChild(host)
    view.addSubview(host.view)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    host.didMove(toParent: self)
  }
}

private struct ShareView: View {
  let transfer: Transfer
  let context: NSExtensionContext
  @State private var destination = Destination()
  @State private var editing = false
  @State private var attempt = 0
  @State private var closing = false

  var body: some View {
    Group {
      if editing || destination.receiver == nil {
        Connection(
          destination: destination, confirmLabel: "保存并发送",
          onSave: {
            editing = false
            attempt += 1
          }, onCancel: cancel)
      } else {
        NavigationStack {
          content
            .navigationTitle("Drop")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) { Button("取消", action: cancel) }
            }
        }
      }
    }
    .task(id: attempt) {
      guard let receiver = destination.receiver, !editing, !closing else { return }
      await transfer.send(upload: receiver.upload)
      if !Task.isCancelled, !closing, transfer.phase == .complete {
        context.completeRequest(returningItems: nil)
      }
    }
    .onDisappear { transfer.discardCopy() }
  }

  @ViewBuilder private var content: some View {
    switch transfer.phase {
    case .failed(let message):
      ContentUnavailableView {
        Label("未能全部发送", systemImage: "exclamationmark.triangle")
      } description: {
        Text(message)
        Text("已发送 \(transfer.sent) / \(transfer.count) 条。原录音保留在来源 App 里。")
      } actions: {
        if transfer.count > 0 {
          Button("重试") { attempt += 1 }.buttonStyle(.borderedProminent)
          Button("更改 Mac 地址") { editing = true }
        }
      }
    case .complete: Label("Mac 已收到", systemImage: "checkmark.circle")
    case .idle, .preparing, .sending:
      VStack(spacing: 16) {
        ProgressView(transfer.phase == .sending ? "正在发送" : "正在准备录音")
        if transfer.count > 1 { Text("第 \(transfer.sent + 1) 条，共 \(transfer.count) 条") }
        Text(destination.receiver?.base.host() ?? "").foregroundStyle(.secondary)
      }.padding()
    }
  }

  private func cancel() {
    closing = true
    attempt += 1
    transfer.discardCopy()
    context.cancelRequest(withError: CocoaError(.userCancelled))
  }
}
