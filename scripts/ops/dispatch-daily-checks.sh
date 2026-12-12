#!/usr/bin/env bash
# Ask GitHub to start daily-checks.yml on master. For the TrueNAS Cron Job.
# Reads a fine-grained token from a root-only file. Never prints the token.
set -euo pipefail

token_file="${YUM4LESS_GITHUB_DISPATCH_TOKEN_FILE:-/root/.config/yum4less/github-dispatch-token}"

if [ ! -f "$token_file" ]; then
  echo "GitHub dispatch token file is missing." >&2
  exit 1
fi

if [ ! -r "$token_file" ]; then
  echo "GitHub dispatch token file is not readable." >&2
  exit 1
fi

token="$(tr -d '[:space:]' < "$token_file")"
if [ -z "$token" ]; then
  echo "GitHub dispatch token file is empty." >&2
  exit 1
fi

body_file="$(mktemp)"
header_file="$(mktemp)"
cleanup() {
  rm -f "$body_file" "$header_file"
}
trap cleanup EXIT

umask 077
printf 'Authorization: Bearer %s\nAccept: application/vnd.github+json\nX-GitHub-Api-Version: 2022-11-28\n' "$token" > "$header_file"
unset token

set +e
http_code="$(
  curl --silent --show-error --output "$body_file" --write-out '%{http_code}' \
    --header "@${header_file}" \
    --request POST \
    --data '{"ref":"master","inputs":{"reason":"nas"}}' \
    "https://api.github.com/repos/sfh1980/Yum4Less/actions/workflows/daily-checks.yml/dispatches"
)"
curl_status=$?
set -e

echo "HTTP ${http_code:-000}"
if [ "$curl_status" -ne 0 ] || [ "${http_code:-000}" != "204" ]; then
  exit 1
fi
