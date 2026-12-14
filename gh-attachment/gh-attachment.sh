# Upload images or videos as GitHub user attachments and print their URLs, one per line.
#
# It calls the endpoint behind `gh issue create --attach` (cli/cli, internal/attachments/client.go)
# with gh's token, so it needs no browser and posts nothing. The endpoint answers 404, not 403,
# when the token cannot write to the repository.
#
# A new URL resolves only for the uploader until rendered content (an issue, a PR, a comment, a
# README) references it; from then on it is as visible as that content.

usage() {
  echo "usage: gh-attachment [-R owner/repo] FILE..." >&2
  exit 2
}

repo='{owner}/{repo}' # gh api fills these in from the current directory's repository
while getopts "R:h" opt; do
  case $opt in
    R) repo=$OPTARG ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))
(($#)) || usage

repo_id=$(gh api "repos/$repo" --jq .id)
token=$(gh auth token)

for f in "$@"; do
  if [[ ! -f $f ]]; then
    echo "gh-attachment: $f: no such file" >&2
    exit 1
  fi
  type=$(file --brief --mime-type "$f")
  case $type in
    image/* | video/*) ;;
    *)
      echo "gh-attachment: $f is $type; only images and videos can be attached" >&2
      exit 1
      ;;
  esac
  query=$(jq -rn --arg n "$(basename "$f")" --arg t "$type" --arg r "$repo_id" \
    '"name=\($n|@uri)&content_type=\($t|@uri)&repository_id=\($r)"')
  # The token goes in through a file descriptor so it never shows in the process list.
  resp=$(curl -sS -w '\n%{http_code}' -X POST "https://uploads.github.com/user-attachments/assets?$query" \
    -H @<(printf 'Authorization: Bearer %s\n' "$token") \
    -H 'Accept: application/vnd.github+json' \
    -H 'Content-Type: application/octet-stream' \
    --data-binary @"$f")
  status=${resp##*$'\n'}
  body=${resp%$'\n'*}
  case $status in
    201) jq -er .url <<<"$body" ;;
    404)
      echo "gh-attachment: $f: GitHub answered 404, which here means you cannot push to $repo;" \
        "pass -R with a repository you can write to" >&2
      exit 1
      ;;
    *)
      echo "gh-attachment: $f: upload failed with HTTP $status: $body" >&2
      exit 1
      ;;
  esac
done
