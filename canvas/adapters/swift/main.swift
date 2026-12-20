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
    struct Cluster: Encodable {
        let id: String
        let label: String
        let members: [String]
    }
    let kind = "diagram"
    let nodes: [Node]
    let edges: [Edge]
    var clusters: [Cluster]? = nil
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
    /// A function's parameters (each its own `name: Type` fragments) and what it returns.
    struct FunctionSignature: Decodable {
        struct Parameter: Decodable { let declarationFragments: [Fragment] }
        let parameters: [Parameter]?
        let returns: [Fragment]?
    }

    let kind: Kind
    let identifier: Identifier
    let pathComponents: [String]
    let accessLevel: String
    let declarationFragments: [Fragment]?
    let docComment: DocComment?
    let location: Location?
    let functionSignature: FunctionSignature?

    var path: String { pathComponents.joined(separator: ".") }
    var parent: String { pathComponents.dropLast().joined(separator: ".") }
    /// `person(_:_:)` is `person`: overloads share it.
    var baseName: String { String((pathComponents.last ?? "").prefix { $0 != "(" }) }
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

/// Initializers are left out here too: `init(from: Decoder)` and memberwise ones would tie every
/// type to its fields' types.
let functionKinds: Set = ["swift.func", "swift.method", "swift.type.method"]

struct Symbols {
    let byPath: [String: Symbol]
    let pathByPrecise: [String: String]
    let children: [String: [Symbol]]
    /// Every function, overloads included (`byPath` keeps one per path).
    let functions: [Symbol]
    let root: URL
    let access: Access
    /// The symbols of the graphs the canvas documents. The rest, `context`, only feed diagrams:
    /// their types get no fragment and nothing links to them, and their extensions add no members
    /// to these types (the Scenarios module's `Effect.actor(in:)` stays off MochiCore's `Effect`).
    let documented: Set<String>

    init(_ graphs: [SymbolGraph], context: [SymbolGraph] = [], root: URL, access: Access) {
        // Documented first, so a path in both is theirs.
        let visible = (graphs + context).flatMap(\.symbols).filter { (Access(rawValue: $0.accessLevel)?.rank ?? 0) >= access.rank }
        documented = Set(graphs.flatMap(\.symbols).map(\.identifier.precise))
        byPath = Dictionary(visible.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
        pathByPrecise = Dictionary(visible.map { ($0.identifier.precise, $0.path) }, uniquingKeysWith: { first, _ in first })
        children = Dictionary(grouping: visible, by: \.parent)
        functions = visible.filter { functionKinds.contains($0.kind.identifier) && $0.functionSignature != nil }
            .sorted { ($0.location?.uri ?? "", $0.location?.position.line ?? 0) < ($1.location?.uri ?? "", $1.location?.position.line ?? 0) }
        self.root = root
        self.access = access
    }

    var types: [Symbol] {
        byPath.values.filter { typeKinds.contains($0.kind.identifier) && isDocumented($0) }.sorted { $0.path < $1.path }
    }

    func isDocumented(_ symbol: Symbol) -> Bool { documented.contains(symbol.identifier.precise) }

    /// The fragment a type's box or name opens: none for a type only read as context.
    private func link(_ path: String) -> String? {
        byPath[path].map(isDocumented) == true ? path : nil
    }

    func fragment(_ type: Symbol) -> Fragment {
        Fragment(id: type.path, title: type.path, source: source(type), block: .declaration(declaration(type, nestedID: nil)))
    }

    private func declaration(_ type: Symbol, nestedID: String?) -> Declaration {
        let file = type.location?.uri
        let kids = children[type.path, default: []].filter(isDocumented).sorted { order($0, file) < order($1, file) }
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
                inline.ref = link(path)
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
        guard let start = byPath[root], typeKinds.contains(start.kind.identifier), isDocumented(start) else {
            throw Failure(description: "--diagram \(root): no type by that name in the symbol graph")
        }
        var visited = [root]
        var edges: [Diagram.Edge] = []
        var index = 0
        while index < visited.count {
            let path = visited[index]
            index += 1
            if leaves.contains(path) { continue }
            for member in children[path, default: []].filter(isDocumented).sorted(by: { order($0, nil) < order($1, nil) }) {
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
            guard let symbol = byPath[path], isDocumented(symbol) else { return nil }
            if typeKinds.contains(symbol.kind.identifier) { return (path, false, multiplicity) }
            if symbol.kind.identifier == "swift.typealias", symbol.pathComponents.last == "ID",
                byPath[symbol.parent].map({ typeKinds.contains($0.kind.identifier) }) == true
            {
                return (symbol.parent, true, multiplicity)
            }
            return nil
        })
    }

    /// A data-flow diagram around one function, read from signatures alone, so it shows only what
    /// the code already says and loses an arrow when the code does.
    ///
    /// The root is a box: its parameters' types flow into it; it writes the type it mutates, and
    /// returns and throws its results. The rest is grown to a fixpoint, in both directions:
    /// - Into the root: an enum that is only a choice among other types (each case one payload of
    ///   a type of these modules, `case call(AppToolCall)`) is fed by those types. A function that
    ///   returns a type flowing in is fed by its parameters and `self`.
    /// - Out of the root: the returned type's stored properties carry their types on. A function
    ///   that takes a type flowing out (as a parameter or `self`) passes it to what it returns.
    /// The mutated type is where state lives, not a message: functions that read it (`in state:`)
    /// are not linked through it. Functions become arrows, labeled with their names.
    ///
    /// Who sends what comes from a type that carries the root's input as a stored property (a
    /// script's step holding the event it plays): its static factories are named after who acts,
    /// and each flow type they take is what that one sends. They are grouped under the type.
    func dataflow(from rootPath: String, title: String? = nil) throws -> Fragment {
        guard let root = functions.first(where: { $0.path == rootPath }) else {
            let near = functions.filter { $0.parent == rootPath.split(separator: ".").dropLast().joined(separator: ".") }.map(\.path)
            throw Failure(description: "--dataflow \(rootPath): no function by that path in the symbol graphs" + (near.isEmpty ? "" : "; its type has \(near.joined(separator: ", "))"))
        }
        let rootFragments = root.declarationFragments ?? []
        let store = root.kind.identifier == "swift.method" && rootFragments.contains { $0.kind == "keyword" && $0.spelling == "mutating" } ? root.parent : nil
        var upstream: [String] = []
        /// How many steps a type is from the root, so the diagram lists the farthest first.
        var distance: [String: Int] = [:]
        var downstream: [String] = []
        var edges: [Diagram.Edge] = []
        func edge(_ from: String, _ to: String, _ label: String?) {
            guard from != to, !edges.contains(where: { $0.from == from && $0.to == to && $0.label == label }) else { return }
            edges.append(.init(from: from, to: to, label: label, multiplicity: nil, style: "flow"))
        }
        let known = { (type: String) in type == store || upstream.contains(type) || downstream.contains(type) }

        for type in parameterTypes(root) where type != store {
            if !known(type) { upstream.append(type); distance[type] = 0 }
            edge(type, root.path, nil)
        }
        if let store { edge(root.path, store, "mutating") }
        for type in types(in: root.functionSignature?.returns ?? []) {
            if !known(type) { downstream.append(type) }
            edge(root.path, type, "return")
            for property in storedProperties(of: type) {
                for carried in types(in: property.declarationFragments ?? []) where carried != type {
                    if !known(carried) { downstream.append(carried) }
                    edge(type, carried, property.baseName)
                }
            }
        }
        if let thrown = thrownType(rootFragments) {
            if !known(thrown) { downstream.append(thrown) }
            edge(root.path, thrown, "throws")
        }

        var changed = true
        while changed {
            changed = false
            for choice in upstream {
                for (name, payload) in choices(of: choice) {
                    edge(payload, choice, ".\(name)")
                    if !known(payload) { upstream.append(payload); distance[payload] = distance[choice, default: 0] + 1; changed = true }
                }
            }
            for function in functions where function.identifier.precise != root.identifier.precise {
                let name = function.pathComponents.last ?? ""
                let inputs = (parameterTypes(function) + (function.kind.identifier == "swift.method" ? [function.parent] : [])).filter { $0 != store }
                let outputs = types(in: function.functionSignature?.returns ?? []).filter { $0 != store }
                for from in inputs where downstream.contains(from) {
                    for to in outputs {
                        edge(from, to, name)
                        if !known(to) { downstream.append(to); changed = true }
                    }
                }
                for to in outputs where upstream.contains(to) {
                    for from in inputs {
                        edge(from, to, name)
                        if !known(from) { upstream.append(from); distance[from] = distance[to, default: 0] + 1; changed = true }
                    }
                }
            }
        }

        var senders: [Diagram.Node] = []
        var clusters: [Diagram.Cluster] = []
        let rootInputs = Set(parameterTypes(root))
        let everyType = byPath.values.filter { typeKinds.contains($0.kind.identifier) }.map(\.path).sorted()
        for envelope in everyType where !known(envelope) {
            guard storedProperties(of: envelope).contains(where: { !rootInputs.isDisjoint(with: types(in: $0.declarationFragments ?? [])) }) else { continue }
            let factories = functions.filter {
                $0.kind.identifier == "swift.type.method" && $0.parent == envelope && types(in: $0.functionSignature?.returns ?? []) == [envelope]
            }
            var members: [String] = []
            for name in factories.map(\.baseName).reduce(into: [String](), { if !$0.contains($1) { $0.append($1) } }) {
                let overloads = factories.filter { $0.baseName == name }
                let id = "\(envelope).\(name)"
                let sent = overloads.flatMap(parameterTypes).filter { upstream.contains($0) }
                guard !sent.isEmpty else { continue }
                for type in sent { edge(id, type, nil) }
                senders.append(.init(id: id, title: name, kind: keywords(overloads[0]), summary: overloads.lazy.compactMap(summary).first, ref: link(envelope)))
                members.append(id)
            }
            if !members.isEmpty { clusters.append(.init(id: "cluster/\(envelope)", label: envelope, members: members)) }
        }

        func node(_ path: String) -> Diagram.Node {
            let symbol = byPath[path]!
            return .init(id: path, title: path, kind: symbol.kind.identifier.replacingOccurrences(of: "swift.", with: ""), summary: summary(symbol), ref: link(path))
        }
        let rootNode = Diagram.Node(id: root.path, title: root.pathComponents.last ?? root.path, kind: keywords(root), summary: summary(root),
                                    ref: byPath[root.parent].map { typeKinds.contains($0.kind.identifier) } == true ? link(root.parent) : nil)
        let nodes = senders + upstream.enumerated().sorted { (-distance[$0.element, default: 0], $0.offset) < (-distance[$1.element, default: 0], $1.offset) }.map { node($0.element) } + [rootNode] + [store].compactMap { $0 }.map(node) + downstream.map(node)
        return Fragment(id: "dataflow/\(root.parent.isEmpty ? "" : root.parent + ".")\(root.baseName)", title: title ?? rootPath, source: source(root),
                        block: .diagram(Diagram(nodes: nodes, edges: edges, clusters: clusters.isEmpty ? nil : clusters)))
    }

    /// The module's types a type expression names: `Step.Actor?` is `Step.Actor`, `[Effect]` is
    /// `Effect`. An `ID` typealias is left out: an id names a thing, it does not carry it.
    private func types(in fragments: [Symbol.Fragment]) -> [String] {
        var names: [String] = []
        var previous: Symbol.Fragment?
        for fragment in fragments {
            defer { previous = fragment }
            guard fragment.kind == "typeIdentifier", let precise = fragment.preciseIdentifier, let path = pathByPrecise[precise] else { continue }
            if previous?.spelling == ".", !names.isEmpty { names.removeLast() }
            names.append(path)
        }
        return names.filter { typeKinds.contains(byPath[$0]?.kind.identifier ?? "") }
    }

    private func parameterTypes(_ function: Symbol) -> [String] {
        (function.functionSignature?.parameters ?? []).flatMap { types(in: $0.declarationFragments) }
    }

    /// `throws(AppToolFailure)`'s type; an untyped `throws` names none.
    private func thrownType(_ fragments: [Symbol.Fragment]) -> String? {
        guard let at = fragments.firstIndex(where: { $0.kind == "keyword" && $0.spelling == "throws" }),
            at + 2 < fragments.count, fragments[at + 1].spelling == "("
        else { return nil }
        return types(in: [fragments[at + 2]]).first
    }

    private func storedProperties(of type: String) -> [Symbol] {
        children[type, default: []].filter { $0.kind.identifier == "swift.property" && !($0.declarationFragments ?? []).contains { $0.spelling.contains("{") } }
            .sorted { order($0, nil) < order($1, nil) }
    }

    /// An enum whose every case carries exactly one value of a type of these modules is a choice
    /// among those types: each case's name and its type. Any other type has none.
    private func choices(of type: String) -> [(String, String)] {
        guard byPath[type]?.kind.identifier == "swift.enum" else { return [] }
        let cases = children[type, default: []].filter { $0.kind.identifier == "swift.enum.case" }.sorted { order($0, nil) < order($1, nil) }
        let payloads = cases.map { (symbol: Symbol) -> (String, String)? in
            let labels = (symbol.pathComponents.last ?? "").drop { $0 != "(" }.filter { $0 == ":" }.count
            let named = types(in: symbol.declarationFragments ?? [])
            return labels == 1 && named.count == 1 ? (symbol.baseName, named[0]) : nil
        }
        return cases.isEmpty || payloads.contains(where: { $0 == nil }) ? [] : payloads.compactMap { $0 }
    }

    /// `mutating func`, `static func`: the keywords before the function's name.
    private func keywords(_ function: Symbol) -> String {
        (function.declarationFragments ?? []).prefix { $0.kind != "identifier" }.filter { $0.kind == "keyword" }.map(\.spelling).joined(separator: " ")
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
    swift-adapter symbols [--access public|internal] [--diagram <Type> [--leaf <Type>]...]... [--dataflow <function>[=<title>]]...
                          [--context <other.symbols.json>]... <name.symbols.json>...
                                     one fragment per type; each --diagram adds a class diagram, model/<Type>;
                                     each --dataflow (`AppState.handle(_:)`) a data-flow diagram, dataflow/<Type.name>,
                                     titled with the function's path unless a title follows `=`. A --context graph
                                     (another module, one that extends these) only feeds the data-flow diagrams.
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
        var flows: [String] = []
        var context: [String] = []
        let takes = [
            "--diagram": "a type name", "--leaf": "a type name", "--context": "a symbol graph",
            "--dataflow": "a function's path, such as AppState.handle(_:), and may add =<title>",
        ]
        for flag in ["--diagram", "--leaf", "--dataflow", "--context"] {
            while let at = arguments.firstIndex(of: flag) {
                guard at + 1 < arguments.count else { throw Failure(description: "\(flag) takes \(takes[flag]!)") }
                switch flag {
                case "--diagram": diagrams.append(arguments[at + 1])
                case "--leaf": leaves.insert(arguments[at + 1])
                case "--context": context.append(arguments[at + 1])
                default: flows.append(arguments[at + 1])
                }
                arguments.removeSubrange(at...at + 1)
            }
        }
        guard !arguments.isEmpty else { throw Failure(description: "name at least one symbol graph; `swift package dump-symbol-graph` writes them") }
        let read = { (path: String) throws -> SymbolGraph in
            do { return try JSONDecoder().decode(SymbolGraph.self, from: Data(contentsOf: URL(fileURLWithPath: path))) } catch {
                throw Failure(description: "cannot read \(path) as a symbol graph: \(error)")
            }
        }
        let symbols = Symbols(try arguments.map(read), context: try context.map(read), root: URL(fileURLWithPath: FileManager.default.currentDirectoryPath), access: access)
        fragments = try symbols.types.map(symbols.fragment) + diagrams.map { try symbols.diagram(from: $0, leaves: leaves) }
            + flows.map { flow in
                // A function's path ends at its `)`, so `==(_:_:)=Title` splits at the first `)=`.
                let split = flow.range(of: ")=")
                return try symbols.dataflow(from: split.map { String(flow[..<$0.upperBound].dropLast()) } ?? flow,
                                            title: split.map { String(flow[$0.upperBound...]) })
            }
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
