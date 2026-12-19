import Foundation

// The canvas IR (canvas/ir.ts), version 1. Only what this adapter writes.

struct Output: Encodable {
    let ir = 1
    let fragments: [Fragment]
}

struct Fragment: Encodable {
    let id: String
    let title: String
    let source: Source?
    let block: Block
}

struct Source: Encodable, Equatable {
    let file: String
    let line: Int?
}

enum Block: Encodable {
    case declaration(Declaration)
    case list([[Inline]])
    case diagram(Diagram)

    func encode(to encoder: any Encoder) throws {
        switch self {
        case .declaration(let declaration): try declaration.encode(to: encoder)
        case .diagram(let diagram): try diagram.encode(to: encoder)
        case .list(let items):
            var container = encoder.container(keyedBy: ListKeys.self)
            try container.encode("list", forKey: .kind)
            try container.encode(items, forKey: .items)
        }
    }

    private enum ListKeys: CodingKey { case kind, items }
}

struct Declaration: Encodable {
    let kind = "declaration"
    let id: String?
    let signature: [Inline]
    let doc: String?
    let members: [Member]
    let nested: [Declaration]
}

struct Member: Encodable {
    let signature: [Inline]
    let doc: String?
    let source: Source?
}

struct Diagram: Encodable {
    struct Node: Encodable {
        let id: String
        let title: String
        let kind: String?
        let summary: String?
        let ref: String?
    }
    struct Edge: Encodable {
        let from: String
        let to: String
        let label: String?
        let multiplicity: String?
        let style: String
    }
    let kind = "diagram"
    let nodes: [Node]
    let edges: [Edge]
}

struct Inline: Encodable {
    let text: String
    var ref: String?
    var style: String?
}

// Swift's symbol graph, as `swift package dump-symbol-graph` writes it. Only what is read here.

struct SymbolGraph: Decodable {
    let symbols: [Symbol]
}

struct Symbol: Decodable {
    struct Kind: Decodable { let identifier: String }
    struct Identifier: Decodable { let precise: String }
    struct Fragment: Decodable {
        let kind: String
        let spelling: String
        let preciseIdentifier: String?
    }
    struct DocComment: Decodable {
        struct Line: Decodable { let text: String }
        let lines: [Line]
    }
    struct Location: Decodable {
        struct Position: Decodable { let line: Int }
        let uri: String
        let position: Position
    }

    let kind: Kind
    let identifier: Identifier
    let pathComponents: [String]
    let accessLevel: String
    let declarationFragments: [Fragment]?
    let docComment: DocComment?
    let location: Location?

    var path: String { pathComponents.joined(separator: ".") }
    var parent: String { pathComponents.dropLast().joined(separator: ".") }
}

enum Access: String, CaseIterable {
    case `private`, `fileprivate`, `internal`, `package`, `public`, `open`

    var rank: Int { Self.allCases.firstIndex(of: self)! }
}

struct Failure: Error, CustomStringConvertible {
    let description: String
}

let typeKinds: Set = ["swift.struct", "swift.enum", "swift.class", "swift.protocol", "swift.actor"]
/// Initializers are left out: they repeat the stored properties and crowd every board.
let memberKinds: Set = ["swift.enum.case", "swift.property", "swift.method", "swift.type.property", "swift.type.method", "swift.associatedtype", "swift.typealias"]

struct Symbols {
    let byPath: [String: Symbol]
    let pathByPrecise: [String: String]
    let children: [String: [Symbol]]
    let root: URL
    let access: Access

    init(_ graphs: [SymbolGraph], root: URL, access: Access) {
        let visible = graphs.flatMap(\.symbols).filter { (Access(rawValue: $0.accessLevel)?.rank ?? 0) >= access.rank }
        byPath = Dictionary(visible.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
        pathByPrecise = Dictionary(visible.map { ($0.identifier.precise, $0.path) }, uniquingKeysWith: { first, _ in first })
        children = Dictionary(grouping: visible, by: \.parent)
        self.root = root
        self.access = access
    }

    var types: [Symbol] {
        byPath.values.filter { typeKinds.contains($0.kind.identifier) }.sorted { $0.path < $1.path }
    }

    func fragment(_ type: Symbol) -> Fragment {
        Fragment(id: type.path, title: type.path, source: source(type), block: .declaration(declaration(type, nestedID: nil)))
    }

    private func declaration(_ type: Symbol, nestedID: String?) -> Declaration {
        let file = type.location?.uri
        let kids = children[type.path, default: []].sorted { order($0, file) < order($1, file) }
        return Declaration(
            id: nestedID, signature: inlines(type.declarationFragments ?? []), doc: doc(type),
            members: kids.filter { memberKinds.contains($0.kind.identifier) }.map {
                Member(signature: inlines($0.declarationFragments ?? []), doc: doc($0), source: source($0))
            },
            nested: kids.filter { typeKinds.contains($0.kind.identifier) }.map { declaration($0, nestedID: $0.path) })
    }

    /// The type's own file first, then members added by extensions elsewhere, each in source order.
    private func order(_ symbol: Symbol, _ file: String?) -> (Int, String, Int) {
        (symbol.location?.uri == file ? 0 : 1, symbol.location?.uri ?? "", symbol.location?.position.line ?? 0)
    }

    private func inlines(_ fragments: [Symbol.Fragment]) -> [Inline] {
        fragments.map { fragment in
            var inline = Inline(text: fragment.spelling)
            if fragment.kind == "keyword" { inline.style = "keyword" }
            if let precise = fragment.preciseIdentifier, let path = pathByPrecise[precise],
                typeKinds.contains(byPath[path]?.kind.identifier ?? "")
            {
                inline.ref = path
            }
            return inline
        }
    }

    /// The doc comment as written: DocC Markdown, its first paragraph the summary.
    func doc(_ symbol: Symbol) -> String? {
        let text = (symbol.docComment?.lines ?? []).map(\.text).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    func summary(_ symbol: Symbol) -> String? {
        doc(symbol)?.components(separatedBy: "\n\n").first?.replacingOccurrences(of: "\n", with: " ")
    }

    /// A class diagram from `root`: each type its stored properties and enum case payloads hold
    /// (composition), and each type they only point at through its `ID` (association). Types in
    /// `leaves` are drawn but not followed.
    func diagram(from root: String, leaves: Set<String>) throws -> Fragment {
        guard let start = byPath[root], typeKinds.contains(start.kind.identifier) else {
            throw Failure(description: "--diagram \(root): no type by that name in the symbol graph")
        }
        var visited = [root]
        var edges: [Diagram.Edge] = []
        var index = 0
        while index < visited.count {
            let path = visited[index]
            index += 1
            if leaves.contains(path) { continue }
            for member in children[path, default: []].sorted(by: { order($0, nil) < order($1, nil) }) {
                let kind = member.kind.identifier
                let fragments = member.declarationFragments ?? []
                let stored = kind == "swift.property" && !fragments.contains { $0.spelling.contains("{") }
                guard stored || kind == "swift.enum.case" else { continue }
                let name = member.pathComponents.last ?? ""
                let (key, targets) = references(in: fragments, after: name)
                // A dictionary is a UML qualified association: the key names which one.
                let label = String(name.prefix { $0 != "(" }) + (key.map { "[\($0)]" } ?? "")
                for (target, association, multiplicity) in targets where target != path {
                    edges.append(.init(from: path, to: target, label: label, multiplicity: kind == "swift.enum.case" ? nil : multiplicity,
                                       style: association ? "association" : "composition"))
                    if !visited.contains(target) { visited.append(target) }
                }
            }
        }
        let nodes = visited.map { path in
            let symbol = byPath[path]!
            return Diagram.Node(id: path, title: path, kind: symbol.kind.identifier.replacingOccurrences(of: "swift.", with: ""),
                                summary: summary(symbol), ref: path)
        }
        return Fragment(id: "model/\(root)", title: root, source: source(start), block: .diagram(Diagram(nodes: nodes, edges: edges)))
    }

    /// The module's types a declaration's type expression names, read from its fragments after
    /// the member's name. `Route.Tab` is one name, the last part the type it means; `Host.ID`
    /// points at `Host`; a dictionary's key is skipped.
    private func references(in fragments: [Symbol.Fragment], after name: String) -> (key: String?, [(String, Bool, String)]) {
        let start = fragments.firstIndex { $0.kind == "identifier" } ?? 0
        let tail = Array(fragments[(start + 1)...])
        let text = tail.map(\.spelling).joined()
        let multiplicity = text.contains("[") ? "*" : text.trimmingCharacters(in: .whitespaces).hasSuffix("?") ? "0..1" : "1"
        var names: [String] = []
        var key: String?
        var pastKey = !text.contains(" : ")
        var previous: Symbol.Fragment?
        for fragment in tail {
            defer { previous = fragment }
            if fragment.spelling.contains(" : ") { pastKey = true }
            guard fragment.kind == "typeIdentifier", let precise = fragment.preciseIdentifier, let path = pathByPrecise[precise] else { continue }
            guard pastKey else {
                key = path
                continue
            }
            if previous?.spelling == ".", !names.isEmpty { names.removeLast() }
            names.append(path)
        }
        return (key.map { $0.split(separator: ".").suffix(2).joined(separator: ".") }, names.compactMap { path in
            guard let symbol = byPath[path] else { return nil }
            if typeKinds.contains(symbol.kind.identifier) { return (path, false, multiplicity) }
            if symbol.kind.identifier == "swift.typealias", symbol.pathComponents.last == "ID",
                byPath[symbol.parent].map({ typeKinds.contains($0.kind.identifier) }) == true
            {
                return (symbol.parent, true, multiplicity)
            }
            return nil
        })
    }

    func source(_ symbol: Symbol) -> Source? {
        guard let location = symbol.location, let url = URL(string: location.uri) else { return nil }
        let path = url.standardizedFileURL.path
        let base = root.standardizedFileURL.path + "/"
        return Source(file: path.hasPrefix(base) ? String(path.dropFirst(base.count)) : path, line: location.position.line + 1)
    }
}

/// `shellsEndWithTheConnection()` reads as "shells end with the connection".
func sentence(_ name: String) -> String {
    var words = name.prefix { $0 != "(" }
        .replacing(/([a-z0-9])([A-Z])/) { "\($0.output.1) \($0.output.2)" }
    words = words.replacing(/([A-Z]+)([A-Z][a-z])/) { "\($0.output.1) \($0.output.2)" }
    return words.lowercased()
}

/// `swift test list` prints `Module.Suite/test()` per line; each suite becomes one list of sentences.
func tests(_ listing: String) -> [Fragment] {
    var suites: [(String, [String])] = []
    for line in listing.split(separator: "\n") {
        let parts = line.split(separator: "/", maxSplits: 1)
        guard parts.count == 2 else { continue }
        let suite = String(parts[0].split(separator: ".").last ?? parts[0])
        if suites.last?.0 == suite { suites[suites.count - 1].1.append(sentence(String(parts[1]))) } else { suites.append((suite, [sentence(String(parts[1]))])) }
    }
    return suites.map { suite, names in
        Fragment(id: "tests/\(suite)", title: suite, source: nil, block: .list(names.map { [Inline(text: $0)] }))
    }
}

let usage = """
    swift-adapter symbols [--access public|internal] [--diagram <Type> [--leaf <Type>]...]... <name.symbols.json>...
                                     one fragment per type; each --diagram adds a class diagram, model/<Type>
    swift-adapter tests < `swift test list`                                    one list per test suite

    Prints the canvas IR on stdout. Paths in it are relative to the current directory.
    """

do {
    var arguments = Array(CommandLine.arguments.dropFirst())
    let fragments: [Fragment]
    switch arguments.first {
    case "symbols":
        arguments.removeFirst()
        var access = Access.public
        if let flag = arguments.firstIndex(of: "--access") {
            guard flag + 1 < arguments.count, let level = Access(rawValue: arguments[flag + 1]) else {
                throw Failure(description: "--access takes one of \(Access.allCases.map(\.rawValue).joined(separator: ", "))")
            }
            access = level
            arguments.removeSubrange(flag...flag + 1)
        }
        var diagrams: [String] = []
        var leaves: Set<String> = []
        for flag in ["--diagram", "--leaf"] {
            while let at = arguments.firstIndex(of: flag) {
                guard at + 1 < arguments.count else { throw Failure(description: "\(flag) takes a type name") }
                if flag == "--diagram" { diagrams.append(arguments[at + 1]) } else { leaves.insert(arguments[at + 1]) }
                arguments.removeSubrange(at...at + 1)
            }
        }
        guard !arguments.isEmpty else { throw Failure(description: "name at least one symbol graph; `swift package dump-symbol-graph` writes them") }
        let graphs = try arguments.map { path in
            do { return try JSONDecoder().decode(SymbolGraph.self, from: Data(contentsOf: URL(fileURLWithPath: path))) } catch {
                throw Failure(description: "cannot read \(path) as a symbol graph: \(error)")
            }
        }
        let symbols = Symbols(graphs, root: URL(fileURLWithPath: FileManager.default.currentDirectoryPath), access: access)
        fragments = try symbols.types.map(symbols.fragment) + diagrams.map { try symbols.diagram(from: $0, leaves: leaves) }
    case "tests":
        fragments = tests(String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self))
    default:
        print(usage)
        exit(0)
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
    FileHandle.standardOutput.write(try encoder.encode(Output(fragments: fragments)))
} catch {
    FileHandle.standardError.write(Data("{\"error\": \(String(reflecting: "\(error)"))}\n".utf8))
    exit(1)
}
