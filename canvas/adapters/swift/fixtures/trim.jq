# Cuts a symbol graph down to the symbols a test reads, keeping every field main.swift decodes as
# the compiler wrote it, with the checkout's path dropped from source locations (only the file's name is left):
#   jq --argjson keep '["Event", "Event.call(_:)"]' -f trim.jq <dumped>.symbols.json > <name>.symbols.json
# `$keep` lists symbols by path; leave it out (`--argjson keep null`) to keep them all.
(.symbols | map(select($keep == null or ((.pathComponents | join(".")) as $p | $keep | index($p))))) as $kept
| ($kept | map(.identifier.precise)) as $ids
| {
    metadata,
    module: {name: .module.name},
    symbols: ($kept | map(
      del(.names, .identifier.interfaceLanguage, .kind.displayName, .swiftExtension, .functionSignature.parameters[]?.name, .functionSignature.parameters[]?.internalName)
      | if .docComment then .docComment = {lines: [.docComment.lines[] | {text}]} else . end
      | if .location then .location.uri |= sub("^file://.*/"; "file:///checkout/") else . end)),
    relationships: [.relationships[] | select(.kind == "memberOf" and (.source as $s | $ids | index($s)))]
  }
