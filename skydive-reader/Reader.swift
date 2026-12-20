import AppKit
import SwiftUI

@main
enum Reader {
  @MainActor static func main() {
    signal(SIGPIPE, SIG_IGN)
    let args = Array(CommandLine.arguments.dropFirst())
    switch args {
    case []:
      NSWindow.allowsAutomaticWindowTabbing = false
      ReaderApp.main()
    case ["--stdin"], ["--check"]:
      do {
        let backend = try Backend.process(arguments: args == ["--check"] ? args : [])
        try backend.run()
        backend.waitUntilExit()
        exit(backend.terminationStatus)
      } catch {
        FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
        exit(1)
      }
    default:
      print("usage: skydive-reader [--stdin | --check]")
      exit(args == ["--help"] ? 0 : 2)
    }
  }
}

@MainActor
struct ReaderApp: App {
  private let store = Store()

  var body: some Scene {
    Window("共读", id: "reader") {
      Panel(store: store)
    }.windowResizability(.contentSize)
  }
}

struct Panel: View {
  @ObservedObject var store: Store
  private var reading: Reading { store.reading }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Label("共读", systemImage: "waveform").font(.title3.weight(.semibold))
        Spacer()
        status.font(.callout)
      }
      if case .failed(let message) = reading.phase {
        Text(message).foregroundStyle(.red).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      }
      if let first = reading.queue.first {
        Text(first.text).lineLimit(2).foregroundStyle(.secondary).textSelection(.enabled)
      }
      HStack {
        TextField("输入共读文字", text: $store.draft)
          .accessibilityLabel("共读文字").onSubmit(store.submit)
          .textFieldStyle(.roundedBorder).controlSize(.large)
        Button("朗读", action: store.submit).buttonStyle(.borderedProminent)
          .disabled(!reading.accepting || store.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        Button("停止", systemImage: "stop.fill", action: store.stop)
          .disabled(!reading.canStop).keyboardShortcut(.cancelAction).help("停止当前朗读并清空队列")
      }
      Text(reading.timing.isEmpty ? "本地语音 · ganyu_01" : reading.timing)
        .font(.caption.monospacedDigit()).foregroundStyle(.secondary).textSelection(.enabled)
      if let latest = reading.history.first {
        DisclosureGroup("已读 \(reading.history.count) 段", isExpanded: $store.expanded) {
          ScrollView {
            LazyVStack(spacing: 8) {
              ForEach(reading.history) { item in
                VStack(alignment: .leading, spacing: 6) {
                  Text(item.text).fixedSize(horizontal: false, vertical: true)
                  Text(item.timing).font(.caption).foregroundStyle(.secondary)
                }.textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                  .padding(12).background(.background, in: .rect(cornerRadius: 10))
              }
            }
          }.frame(height: 215)
        }
        if !store.expanded {
          Button {
            store.expanded = true
          } label: {
            ZStack {
              ForEach(Array(reading.history.prefix(3).indices.reversed()), id: \.self) { i in
                RoundedRectangle(cornerRadius: 10).fill(.background)
                  .overlay(RoundedRectangle(cornerRadius: 10).stroke(.quaternary))
                  .padding(.horizontal, CGFloat(i * 7)).offset(y: CGFloat(i * 5))
              }
              Text(latest.text).lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading).padding(12)
            }.padding(.bottom, 10)
          }.buttonStyle(.plain).accessibilityLabel("展开已读卡片").accessibilityValue(latest.text)
        }
      }
    }.task(id: store.session) { await store.connect() }.padding(18).frame(minWidth: 480, idealWidth: 510, maxWidth: 740)
      .fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private var status: some View {
    switch reading.phase {
    case .loading: ProgressView("加载模型与预热…").controlSize(.small).progressViewStyle(.circular)
    case .failed: Button("重新连接", action: store.retry)
    case .stopping: Text("正在停止…")
    case .ready, .playing:
      if reading.queue.isEmpty {
        Label("就绪", systemImage: "checkmark.circle").foregroundStyle(.secondary)
      } else {
        Text(reading.phase == .playing ? "正在朗读" : "正在合成")
        if reading.queue.count > 1 { Text("另有 \(reading.queue.count - 1) 段等待").foregroundStyle(.secondary) }
      }
    }
  }
}
