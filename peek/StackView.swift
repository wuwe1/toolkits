// The stack in SwiftUI: piled up in a ZStack, spread out in a VStack. AnyLayout switches between
// the two with the same views, so the live pictures are not torn down, and SwiftUI animates it
// inside a panel that keeps its size.
import AppKit
import SwiftUI

// The cards' frame in the panel. .null, not .zero, is nothing: a union with .zero reaches out to
// the origin.
struct Region: PreferenceKey {
  static let defaultValue = CGRect.null
  static func reduce(value: inout CGRect, nextValue: () -> CGRect) { value = value.union(nextValue()) }
}

struct StackView: View {
  let stack: Stack

  var body: some View {
    let layout =
      stack.fanned
      ? AnyLayout(VStackLayout(alignment: stack.right ? .trailing : .leading, spacing: 10))
      : AnyLayout(ZStackLayout(alignment: stack.bottom ? .bottom : .top))
    // the front card nearest the edge the stack sits at
    let shown = stack.bottom ? Array(stack.cards.reversed()) : stack.cards
    let corner: Alignment =
      stack.bottom ? (stack.right ? .bottomTrailing : .bottomLeading) : (stack.right ? .topTrailing : .topLeading)
    layout {
      ForEach(shown) { card in
        CardView(card: card, stack: stack, index: stack.cards.firstIndex { $0 === card } ?? 0)
      }
    }
    // room for the edges of the cards behind
    .padding(stack.bottom ? .top : .bottom, stack.fanned ? 0 : strips(stack.cards.count))
    .background { GeometryReader { Color.clear.preference(key: Region.self, value: $0.frame(in: .global)) } }
    .padding(pad)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: corner)
    .onPreferenceChange(Region.self) { region in MainActor.assumeIsolated { stack.region = region } }
  }
}

struct CardView: View {
  let card: Card
  let stack: Stack
  let index: Int

  var body: some View {
    let behind = CGFloat(min(index, 3))
    // piled up, every card takes the front card's size, so one tall card behind cannot stretch the pile
    // a card just closed is drawn once more, with a place the stack no longer has
    let spread = stack.fanned ? stack.spreadSizes : []
    let size =
      spread.indices.contains(index)
      ? spread[index] : fitted(stack.cards.first?.aspect ?? card.aspect, in: stack.width)
    Live(picture: card.picture)
      .frame(width: size.width, height: size.height)
      // the shadow comes from a still shape, not from the moving picture above it
      .background(
        RoundedRectangle(cornerRadius: 10, style: .continuous).fill(.black).shadow(
          color: .black.opacity(0.3), radius: 6, y: 2)
      )
      .overlay {
        // piled up, the front card carries the whole stack
        if !stack.fanned && index == 0 { Handle(stack: stack, card: card) }
      }
      // × at the top corner on the screen edge's side, the grip at the corner facing into the screen
      .overlay(alignment: stack.right ? .topTrailing : .topLeading) {
        if card.hovering && (stack.fanned || index == 0) {
          Button {
            stack.close(card)
          } label: {
            Image(systemName: "xmark")
              .font(.system(size: 10, weight: .bold))
              .foregroundStyle(.white)
              .frame(width: 22, height: 22)
              .background(.black.opacity(0.6), in: Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Close card")
          .help("Close card")
          .padding(8)
        }
      }
      // two terminals look alike: which machine this one is, away from the grip and the ×
      .overlay(alignment: stack.right ? .bottomTrailing : .bottomLeading) {
        if let machine = card.info.machine {
          Text(machine)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 8)
            .frame(height: 22)
            .background(.black.opacity(0.6), in: Capsule())
            .padding(8)
            .allowsHitTesting(false)
        }
      }
      .overlay(
        alignment: Alignment(horizontal: stack.right ? .leading : .trailing, vertical: stack.bottom ? .top : .bottom)
      ) {
        if card.hovering && index == 0 { Grip(stack: stack) }
      }
      .scaleEffect(stack.fanned ? 1 : 1 - shrink * behind, anchor: stack.bottom ? .top : .bottom)
      .offset(y: stack.fanned ? 0 : (stack.bottom ? -8 : 8) * behind)
      .opacity(stack.fanned || index <= 3 ? 1 : 0)
      .zIndex(Double(-index))
      .onHover { card.hovering = $0 }
      .accessibilityElement(children: .contain)
      .accessibilityLabel(
        [card.info.title ?? card.info.kind.rawValue, card.info.machine].compactMap(\.self).joined(separator: ", ")
      )
      .accessibilityAction { stack.order([card]) }
      .accessibilityAction(named: "Bring forward") { stack.bringForward(card) }
      .accessibilityAction(named: "Close") { stack.close(card) }
      .onTapGesture(count: 2) { stack.bringForward(card) }
      .onTapGesture { stack.order([card]) }
  }
}

// A layer fed elsewhere (ScreenCaptureKit, AVPlayer), clipped to the card's corners by Core
// Animation itself
struct Live: NSViewRepresentable {
  let picture: CALayer

  final class Holder: NSView {
    let root = CALayer()

    override init(frame: NSRect) {
      super.init(frame: frame)
      root.backgroundColor = NSColor.black.cgColor
      root.cornerRadius = 10
      root.cornerCurve = .continuous
      root.masksToBounds = true
      layer = root  // layer-hosting: the view draws nothing of its own
      wantsLayer = true
      // AppKit sets masksToBounds from this (false by default since macOS 14), over the layer's own
      clipsToBounds = true
    }

    required init?(coder: NSCoder) { nil }

    override func layout() {
      super.layout()
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      root.sublayers?.forEach { $0.frame = root.bounds }
      CATransaction.commit()
    }
  }

  func makeNSView(context: Context) -> Holder { Holder() }

  func updateNSView(_ view: Holder, context: Context) {
    // a layer has one parent: taken from wherever it showed before
    guard picture.superlayer !== view.root else { return }
    picture.frame = view.root.bounds
    view.root.addSublayer(picture)
  }
}

// Drag to resize the stack, its front card's shape kept and its outer corner in place
struct Grip: View {
  let stack: Stack

  var body: some View {
    // the inner corner is top-left or bottom-right: one diagonal; otherwise the other
    let diagonal = stack.right == stack.bottom
    Image(systemName: diagonal ? "arrow.up.left.and.arrow.down.right" : "arrow.up.right.and.arrow.down.left")
      .font(.system(size: 10, weight: .bold))
      .foregroundStyle(.white)
      .frame(width: 22, height: 22)
      .background(.black.opacity(0.6), in: Circle())
      .padding(8)
      .contentShape(Rectangle())
      .modifier(ResizeCursor(top: stack.bottom, leading: stack.right))
      .gesture(
        DragGesture(minimumDistance: 1)
          .onChanged { _ in stack.resize() }
          .onEnded { _ in stack.endResize() })
  }
}

// The system's resize cursor; macOS 14 has no public one for a corner
struct ResizeCursor: ViewModifier {
  let top: Bool, leading: Bool

  func body(content: Content) -> some View {
    if #available(macOS 15, *) {
      let position: FrameResizePosition =
        top ? (leading ? .topLeading : .topTrailing) : (leading ? .bottomLeading : .bottomTrailing)
      content.pointerStyle(.frameResize(position: position))
    } else {
      content
    }
  }
}

// On the piled-up stack: a drag moves the panel, as a title bar would; a double-click acts on the
// front card; scrolling or pinching resizes the stack
struct Handle: NSViewRepresentable {
  let stack: Stack
  let card: Card

  final class View: NSView {
    weak var stack: Stack?
    weak var card: Card?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
      if event.clickCount == 2, let card { stack?.bringForward(card) } else { window?.performDrag(with: event) }
    }
    override func scrollWheel(with event: NSEvent) { stack?.grow(event.scrollingDeltaY) }
    override func magnify(with event: NSEvent) { stack?.grow(event.magnification * 200) }
    override func menu(for event: NSEvent) -> NSMenu? {
      let menu = NSMenu()
      menu.addItem(withTitle: "Close All", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
      return menu
    }
  }

  func makeNSView(context: Context) -> View { View() }

  func updateNSView(_ view: View, context: Context) {
    view.stack = stack
    view.card = card
  }
}
