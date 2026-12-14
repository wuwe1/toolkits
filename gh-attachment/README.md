# gh-attachment

Upload images or videos as GitHub user attachments (`https://github.com/user-attachments/assets/…`)
and print their URLs, one per line, without a browser and without posting a comment. It uses the
same endpoint and the same token as `gh issue create --attach`.

```sh
gh-attachment shot.png                       # against the current directory's repository
gh-attachment -R owner/repo a.png b.mp4      # one URL per file, in order
```

Needs `gh auth login` and write access to the repository.

A new URL opens only for you until something rendered references it: an issue, a pull request, a
comment or a README. From then on anyone who can see that content can see the file.

## Install

```sh
nix profile install 'github:wuwe1/toolkits?dir=gh-attachment'
```
