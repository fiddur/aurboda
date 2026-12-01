#!/bin/sh
# Fetches the proxy files of docs/proxy/ (see docs/api-endpoints.md) for the Aurboda version a server
# runs, so a forward-auth proxy lets through the paths of that version. Run it again after each upgrade.
#
#   scripts/aurboda-proxy-files.sh <aurboda-url> <directory> [traefik-host] [traefik-service]
#
# The version comes from <aurboda-url>/api/status; set AURBODA_VERSION to skip that request. The Traefik
# routers get <traefik-host> and <traefik-service> in place of their placeholders.
set -eu

[ $# -ge 2 ] || {
  echo "usage: $0 <aurboda-url> <directory> [traefik-host] [traefik-service]" >&2
  exit 2
}
url=${1%/}
dir=$2
host=${3:-}
service=${4:-}

files="open-paths.json nginx-audiences.conf traefik-public.yml traefik-login.yml traefik-federation.yml traefik-webhook.yml traefik-token_url.yml"

version=${AURBODA_VERSION:-$(curl -fsS "$url/api/status" | sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p')}
case $version in
  '')
    echo "No version in $url/api/status; set AURBODA_VERSION" >&2
    exit 1
    ;;
  dev) ref=develop ;;
  [0-9]*.[0-9]*.[0-9]*) ref=v$version ;;
  *) ref=$version ;;
esac
case $ref in *[!A-Za-z0-9._-]*)
  echo "Unexpected version: $version" >&2
  exit 1
  ;;
esac

case "$host$service" in *[!A-Za-z0-9.@_-]*)
  echo "Unexpected characters in the Traefik host or service" >&2
  exit 1
  ;;
esac

base="https://raw.githubusercontent.com/fiddur/aurboda/$ref/docs/proxy"
mkdir -p "$dir"
for file in $files; do
  curl -fsS "$base/$file" -o "$dir/$file.download"
  sed -e "s/aurboda\.example\.com/${host:-aurboda.example.com}/" \
    -e "s/^      service: aurboda\$/      service: ${service:-aurboda}/" "$dir/$file.download" >"$dir/$file.tmp"
  rm "$dir/$file.download"
  mv "$dir/$file.tmp" "$dir/$file"
done
echo "Fetched the proxy files of Aurboda $version ($ref) into $dir. Reload nginx; Traefik picks them up itself."
