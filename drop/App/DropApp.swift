import AVFoundation
import QuickLook
import SwiftUI

@main
struct DropApp: App {
  var body: some Scene {
    WindowGroup { Inbox() }
  }
}

struct Inbox: View {
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var recorder = Recorder(library: Library(root: .applicationSupportDirectory))
  @AppStorage("address") private var address = ""
  @State private var editing = false
  @State private var preview: URL?
  @State private var removing: Recording?

  var body: some View {
    NavigationStack {
      List {
        Section {
          Button {
            editing = true
          } label: {
            Label(Receiver(address)?.base.host() ?? "连接 Mac", systemImage: "desktopcomputer")
          }
          .disabled(recorder.busy)
        } footer: {
          Text("录音先存到本机。发送后，Mac 会保存原音并在本机转写。")
        }
        if recorder.recordings.isEmpty {
          ContentUnavailableView("还没有录音", systemImage: "waveform", description: Text("轻点下方按钮开始录音。"))
            .listRowBackground(Color.clear)
        }
        recordings(in: .draft, title: "草稿")
        recordings(in: .sent, title: "已发送")
      }
      .navigationTitle("Drop")
      .safeAreaInset(edge: .bottom) {
        controls.buttonStyle(.borderedProminent).controlSize(.large).padding()
      }
      .sheet(isPresented: $editing) { Connection(address: $address) }
      .quickLookPreview($preview)
      .confirmationDialog(
        "从本机删除录音？",
        isPresented: Binding(
          get: { removing != nil }, set: { if !$0 { removing = nil } }
        ), titleVisibility: .visible, presenting: removing
      ) { item in
        Button("删除", role: .destructive) { recorder.remove(item) }
      } message: { item in
        Text(item.location == .draft ? "这条草稿还没有发送，删除后无法恢复。" : "Mac 上的副本会保留。")
      }
      .alert(
        "Drop",
        isPresented: Binding(
          get: { recorder.problem != nil }, set: { if !$0 { recorder.problem = nil } }
        )
      ) {
        Button("好") {}
      } message: {
        Text(recorder.problem ?? "")
      }
      .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { event in
        if event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue
        {
          recorder.stop()
        }
      }
    }
  }

  @ViewBuilder private var controls: some View {
    switch recorder.activity {
    case .recording(_, let start):
      VStack {
        Text(start, style: .timer).font(.title.monospacedDigit())
        Button("停止并保存", systemImage: "stop.fill") { recorder.stop() }.tint(.red)
      }.frame(maxWidth: .infinity).padding().background(.regularMaterial, in: .rect(cornerRadius: 20))
    case .requestingAccess: ProgressView("正在请求麦克风权限")
    case .idle, .sending:
      Button("开始录音", systemImage: "mic.fill") { Task { await recorder.start() } }.disabled(recorder.busy)
    }
  }

  @ViewBuilder private func recordings(in location: Recording.Location, title: String) -> some View {
    let items = recorder.recordings.filter { $0.location == location }
    if !items.isEmpty {
      Section(title) {
        ForEach(items) { item in
          let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading))
            : AnyLayout(HStackLayout())
          layout { actions(for: item) }
            .buttonStyle(.borderless)
            .swipeActions {
              Button("删除", systemImage: "trash", role: .destructive) { removing = item }
            }
        }
      }.disabled(recorder.busy)
    }
  }

  @ViewBuilder private func actions(for item: Recording) -> some View {
    let date = item.created.formatted(date: .abbreviated, time: .standard)
    Button {
      preview = item.file
    } label: {
      Label(date, systemImage: "play.circle").multilineTextAlignment(.leading).fixedSize(
        horizontal: false, vertical: true
      ).frame(minHeight: 44)
    }.accessibilityLabel("试听，\(date)")
    if !typeSize.isAccessibilitySize { Spacer() }
    if case .sending(item.id) = recorder.activity {
      ProgressView("发送中")
    } else if item.location == .draft {
      Button("发送", systemImage: "paperplane") {
        guard let receiver = Receiver(address) else { editing = true; return }
        Task { await recorder.send(item, to: receiver) }
      }.frame(minHeight: 44)
    }
  }
}

private struct Connection: View {
  @Binding var address: String
  @State private var input = ""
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
          Text("在 Mac 上运行 drop serve，将显示的 HTTPS 地址粘贴到这里。")
        }
      }
      .navigationTitle("连接 Mac")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("保存") {
            if let receiver = Receiver(input) { address = receiver.base.absoluteString; dismiss() }
          }.disabled(Receiver(input) == nil)
        }
      }
    }.onAppear { input = address }
  }
}
