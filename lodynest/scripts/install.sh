#!/usr/bin/env bash
# Install or update the LodyNest CLI on Debian / Ubuntu Linux (x86_64, arm64).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/noxsk/LodyNest/main/lodynest/scripts/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/noxsk/LodyNest/main/lodynest/scripts/install.sh | sudo bash
#   ./install.sh --help

set -euo pipefail
umask 022

DEFAULT_REPO="noxsk/LodyNest"
REPO="${LODYNEST_REPO:-$DEFAULT_REPO}"
MODE="${LODYNEST_MODE:-standalone}"
REQUESTED_VERSION="${LODYNEST_VERSION:-}"
ALLOW_PRERELEASE="${LODYNEST_PRERELEASE:-0}"
SCOPE=""
INSTALL_DIR="${LODYNEST_INSTALL_DIR:-}"
BIN_DIR="${LODYNEST_BIN_DIR:-}"
NO_APT="0"
UNINSTALL="0"

USE_SUDO="0"
TMP_DIR=""
IS_DEBIAN_FAMILY="0"
HTTP_CLIENT=""

# --- Output helpers -----------------------------------------------------------

if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  C_INFO='\033[1;34m'
  C_OK='\033[1;32m'
  C_WARN='\033[1;33m'
  C_ERR='\033[1;31m'
  C_RESET='\033[0m'
else
  C_INFO='' C_OK='' C_WARN='' C_ERR='' C_RESET=''
fi

info() { printf '%b[lodynest]%b %s\n' "$C_INFO" "$C_RESET" "$*"; }
ok()   { printf '%b[lodynest]%b %s\n' "$C_OK"   "$C_RESET" "$*"; }
warn() { printf '%b[lodynest]%b Warning: %s\n' "$C_WARN" "$C_RESET" "$*" >&2; }
die()  { printf '%b[lodynest]%b Error: %s\n'   "$C_ERR"  "$C_RESET" "$*" >&2; exit 1; }

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf -- "$TMP_DIR"
  fi
}

usage() {
  cat <<'EOF'
Install or update the LodyNest CLI on Debian / Ubuntu Linux.

Usage:
  install.sh [options]

Options:
  --version <ver>       Install a specific version or release tag (e.g. 0.1.0-beta.2)
  --prerelease          Use the latest prerelease even if a stable release exists
  --mode <type>         Package type: standalone (default, self-contained binary)
                        or portable (includes vendor-cli; requires Node 22/24/26)
  --system              Install to /usr/local (uses sudo when not root)
  --user                Install to ~/.local (no root privileges needed)
  --install-dir <dir>   Custom package directory
  --bin-dir <dir>       Custom directory for the lodynest executable
  --no-apt              Skip installing missing base packages via apt-get
  --uninstall           Uninstall the CLI (keeps ~/.lodynest data)
  -h, --help            Show this help

Environment variables:
  LODYNEST_VERSION, LODYNEST_MODE, LODYNEST_PRERELEASE,
  LODYNEST_INSTALL_DIR, LODYNEST_BIN_DIR, LODYNEST_REPO, GITHUB_TOKEN
EOF
}

# --- Argument parsing & validation --------------------------------------------

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --version)
        [[ $# -ge 2 ]] || die "--version requires a value"
        REQUESTED_VERSION="$2"
        shift 2
        ;;
      --version=*)
        REQUESTED_VERSION="${1#*=}"
        shift
        ;;
      --prerelease)
        ALLOW_PRERELEASE="1"
        shift
        ;;
      --mode)
        [[ $# -ge 2 ]] || die "--mode requires a value (standalone or portable)"
        MODE="$2"
        shift 2
        ;;
      --mode=*)
        MODE="${1#*=}"
        shift
        ;;
      --system)
        SCOPE="system"
        shift
        ;;
      --user)
        SCOPE="user"
        shift
        ;;
      --install-dir)
        [[ $# -ge 2 ]] || die "--install-dir requires a path"
        INSTALL_DIR="$2"
        shift 2
        ;;
      --install-dir=*)
        INSTALL_DIR="${1#*=}"
        shift
        ;;
      --bin-dir)
        [[ $# -ge 2 ]] || die "--bin-dir requires a path"
        BIN_DIR="$2"
        shift 2
        ;;
      --bin-dir=*)
        BIN_DIR="${1#*=}"
        shift
        ;;
      --no-apt)
        NO_APT="1"
        shift
        ;;
      --uninstall)
        UNINSTALL="1"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "Unknown option: $1 (run with --help for usage)"
        ;;
    esac
  done

  if [[ "$MODE" != "standalone" && "$MODE" != "portable" ]]; then
    die "Invalid --mode '$MODE'. Use 'standalone' or 'portable'."
  fi

  if [[ ! "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
    die "Invalid repository format: '$REPO' (expected owner/name)"
  fi

  if [[ -n "$REQUESTED_VERSION" ]]; then
    if [[ ! "$REQUESTED_VERSION" =~ ^(lodynest-)?v?[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
      die "Invalid version format: '$REQUESTED_VERSION'"
    fi
  fi
}

# --- Environment & privilege detection ----------------------------------------

normalize_abs_path() {
  local raw="$1"
  [[ "$raw" == /* ]] || raw="${PWD}/${raw}"
  if command -v realpath >/dev/null 2>&1 && realpath -m / >/dev/null 2>&1; then
    realpath -m -- "$raw"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import os, sys; print(os.path.normpath(os.path.abspath(sys.argv[1])))' "$raw"
  else
    # Pure bash fallback: collapse repeated slashes and trailing slashes/dots
    while [[ "$raw" == *"//"* ]]; do raw="${raw//\/\//\/}"; done
    while [[ "$raw" == *"/." ]]; do raw="${raw%/.}"; done
    while [[ "$raw" != "/" && "$raw" == *"/" ]]; do raw="${raw%/}"; done
    printf '%s\n' "${raw:-/}"
  fi
}

resolve_paths_and_privilege() {
  if [[ -z "$SCOPE" ]]; then
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
      SCOPE="system"
    else
      SCOPE="user"
    fi
  fi

  if [[ "$SCOPE" == "system" ]]; then
    INSTALL_DIR="${INSTALL_DIR:-/usr/local/lib/lodynest}"
    BIN_DIR="${BIN_DIR:-/usr/local/bin}"
    if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
      command -v sudo >/dev/null 2>&1 || die "--system requires root privileges or sudo"
      if ! sudo -n true 2>/dev/null && [[ ! -t 0 ]]; then
        die "--system requires sudo, which cannot prompt over a piped stdin. Run: curl -fsSL <url> | sudo bash"
      fi
      USE_SUDO="1"
    fi
  else
    local data_home="${XDG_DATA_HOME:-${HOME}/.local/share}"
    INSTALL_DIR="${INSTALL_DIR:-${data_home}/lodynest}"
    BIN_DIR="${BIN_DIR:-${HOME}/.local/bin}"
  fi

  # Normalize to canonical absolute paths and guard against dangerous system directories
  case "$INSTALL_DIR" in *$'\n'*) die "Refusing install directory containing newline" ;; esac
  case "$BIN_DIR" in *$'\n'*) die "Refusing bin directory containing newline" ;; esac
  INSTALL_DIR="$(normalize_abs_path "$INSTALL_DIR")"
  BIN_DIR="$(normalize_abs_path "$BIN_DIR")"
  local home_norm
  home_norm="$(normalize_abs_path "${HOME:-/root}")"

  case "$INSTALL_DIR" in
    ""|"/"|"/bin"|"/sbin"|"/lib"|"/lib64"|"/usr"|"/usr/bin"|"/usr/sbin"|"/usr/lib"|"/usr/local"|"/usr/local/bin"|"/usr/local/lib"|"/opt"|"/var"|"/etc"|"/root"|"/tmp"|"/home"|"$home_norm"|*$'\n'*|*"/.."*|*"../"*)
      die "Refusing unsafe install directory: '${INSTALL_DIR:-/}'"
      ;;
  esac
  case "$BIN_DIR" in
    ""|"/"|"/etc"|"/var"|"/root"|"/home"|"$home_norm"|*$'\n'*|*"/.."*|*"../"*)
      die "Refusing unsafe bin directory: '${BIN_DIR:-/}'"
      ;;
  esac
}

run_priv() {
  if [[ "$USE_SUDO" == "1" ]]; then
    sudo -- "$@"
  else
    "$@"
  fi
}

detect_platform() {
  local os_name
  os_name="$(uname -s)"
  [[ "$os_name" == "Linux" ]] || die "This installer targets Debian/Ubuntu Linux (detected: ${os_name}). See docs/cli-install.md for macOS/Windows."

  local raw_arch
  raw_arch="$(uname -m)"
  case "$raw_arch" in
    x86_64|amd64)   ARCH="x64" ;;
    aarch64|arm64)  ARCH="arm64" ;;
    *)              die "Unsupported CPU architecture: ${raw_arch} (supported: x86_64/amd64, aarch64/arm64)" ;;
  esac

  if [[ -r /etc/os-release ]]; then
    local os_id os_like
    os_id="$(awk -F= '$1=="ID" { gsub(/"/, "", $2); print tolower($2); exit }' /etc/os-release)"
    os_like="$(awk -F= '$1=="ID_LIKE" { gsub(/"/, "", $2); print tolower($2); exit }' /etc/os-release)"
    case " $os_id $os_like " in
      *" debian "*|*" ubuntu "*) IS_DEBIAN_FAMILY="1" ;;
    esac
  fi

  if [[ "$IS_DEBIAN_FAMILY" != "1" ]]; then
    warn "Non-Debian/Ubuntu Linux detected; continuing with generic Linux x64/arm64 install (skipping apt)."
  fi

  # Standalone SEA binaries require glibc >= 2.28 (Debian 10+ / Ubuntu 20.04+)
  if [[ "$MODE" == "standalone" ]] && command -v ldd >/dev/null 2>&1; then
    local ldd_out glibc_ver
    ldd_out="$(ldd --version 2>&1 | head -n 1 || true)"
    if [[ "$ldd_out" == *musl* ]]; then
      die "musl libc detected; standalone SEA binaries require glibc (Debian/Ubuntu). Use --mode portable with Node.js instead."
    fi
    glibc_ver="$(printf '%s\n' "$ldd_out" | awk '{ for (i=1; i<=NF; i++) if ($i ~ /^[0-9]+\.[0-9]+(\.[0-9]+)?$/) { print $i; exit } }')"
    if [[ -n "$glibc_ver" ]]; then
      local major minor
      IFS='.' read -r major minor _ <<< "$glibc_ver"
      if (( 10#${major:-0} < 2 || (10#${major:-0} == 2 && 10#${minor:-0} < 28) )); then
        die "glibc ${glibc_ver} is too old; LodyNest standalone requires glibc >= 2.28 (Debian 10+ / Ubuntu 20.04+)."
      fi
    fi
  fi
}

ensure_dependencies() {
  local missing_pkgs=()
  command -v tar >/dev/null 2>&1 || missing_pkgs+=("tar")
  command -v gzip >/dev/null 2>&1 || missing_pkgs+=("gzip")
  command -v sha256sum >/dev/null 2>&1 || missing_pkgs+=("coreutils")
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    missing_pkgs+=("curl")
  fi
  if [[ "$IS_DEBIAN_FAMILY" == "1" && ! -f /etc/ssl/certs/ca-certificates.crt ]]; then
    missing_pkgs+=("ca-certificates")
  fi

  if [[ ${#missing_pkgs[@]} -gt 0 ]]; then
    if [[ "$IS_DEBIAN_FAMILY" == "1" && "$NO_APT" != "1" ]] && command -v apt-get >/dev/null 2>&1; then
      if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
        info "Installing missing base packages: ${missing_pkgs[*]}"
        DEBIAN_FRONTEND=noninteractive apt-get update -qq
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing_pkgs[@]}"
      elif command -v sudo >/dev/null 2>&1 && { sudo -n true 2>/dev/null || [[ -t 0 ]]; }; then
        info "Installing missing base packages via sudo apt-get: ${missing_pkgs[*]}"
        sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
        sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing_pkgs[@]}"
      else
        die "Missing required packages (${missing_pkgs[*]}). Install them first: sudo apt-get update && sudo apt-get install -y ${missing_pkgs[*]}"
      fi
    else
      die "Missing required tools/packages: ${missing_pkgs[*]}"
    fi
  fi

  if command -v curl >/dev/null 2>&1; then
    HTTP_CLIENT="curl"
  elif command -v wget >/dev/null 2>&1; then
    HTTP_CLIENT="wget"
  else
    die "Neither curl nor wget is available."
  fi

  if [[ "$MODE" == "portable" ]]; then
    check_portable_node
  fi
}

check_portable_node() {
  command -v node >/dev/null 2>&1 || die "Portable mode requires Node.js (>=22.23.4 <23, >=24.22.1 <25, or >=26.12.1 <27). Install Node.js or use default --mode standalone."
  local ver_str major minor patch ok_ver="0"
  ver_str="$(node -v 2>/dev/null | sed 's/^v//')"
  IFS='.' read -r major minor patch <<< "$ver_str"
  major="${major:-0}"; minor="${minor:-0}"; patch="${patch%%-*}"; patch="${patch:-0}"
  if [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ && "$patch" =~ ^[0-9]+$ ]]; then
    if (( 10#$major == 22 && (10#$minor > 23 || (10#$minor == 23 && 10#$patch >= 4)) )); then
      ok_ver="1"
    elif (( 10#$major == 24 && (10#$minor > 22 || (10#$minor == 22 && 10#$patch >= 1)) )); then
      ok_ver="1"
    elif (( 10#$major == 26 && (10#$minor > 12 || (10#$minor == 12 && 10#$patch >= 1)) )); then
      ok_ver="1"
    fi
  fi
  if [[ "$ok_ver" != "1" ]]; then
    die "Detected Node.js v${ver_str}, but portable mode requires >=22.23.4 <23, >=24.22.1 <25, or >=26.12.1 <27. Upgrade Node.js or use --mode standalone."
  fi
}

# --- HTTPS download & GitHub release resolution -------------------------------

http_get() {
  local url="$1"
  local out_file="${2:-}"
  local auth_cfg=""

  # Pass GITHUB_TOKEN via a 0600 temporary config file so it never leaks in /proc/<pid>/cmdline.
  if [[ -n "${GITHUB_TOKEN:-}" && "$url" == https://api.github.com/* ]]; then
    auth_cfg="$(mktemp "${TMP_DIR:-/tmp}/lodynest-http-cfg.XXXXXX")"
    chmod 0600 "$auth_cfg"
    if [[ "$HTTP_CLIENT" == "curl" ]]; then
      printf 'header = "Authorization: Bearer %s"\n' "$GITHUB_TOKEN" > "$auth_cfg"
    else
      printf 'header = Authorization: Bearer %s\n' "$GITHUB_TOKEN" > "$auth_cfg"
    fi
  fi

  local rc=0
  if [[ "$HTTP_CLIENT" == "curl" ]]; then
    local args=(--proto '=https' --tlsv1.2 -fsSL --retry 3 --retry-delay 1 --connect-timeout 15)
    [[ "$url" == https://api.github.com/* ]] && args+=(-H "Accept: application/vnd.github+json")
    [[ -n "$auth_cfg" ]] && args+=(-K "$auth_cfg")
    if [[ -n "$out_file" ]]; then
      curl "${args[@]}" -o "$out_file" "$url" || rc=$?
    else
      curl "${args[@]}" "$url" || rc=$?
    fi
  else
    local args=(--https-only --secure-protocol=TLSv1_2 -q --tries=3 --timeout=15)
    [[ "$url" == https://api.github.com/* ]] && args+=(--header="Accept: application/vnd.github+json")
    [[ -n "$auth_cfg" ]] && args+=(--config="$auth_cfg")
    if [[ -n "$out_file" ]]; then
      wget "${args[@]}" -O "$out_file" "$url" || rc=$?
    else
      wget "${args[@]}" -O - "$url" || rc=$?
    fi
  fi

  [[ -n "$auth_cfg" ]] && rm -f -- "$auth_cfg"
  return "$rc"
}

parse_first_release_tag() {
  local json_file="$1"
  local allow_pre="$2"

  if command -v jq >/dev/null 2>&1; then
    jq -r --argjson allow_pre "$( [[ "$allow_pre" == "1" ]] && echo true || echo false )" '
      (if type == "array" then . else [.] end)
      | map(select((.draft // false) == false and ($allow_pre or ((.prerelease // false) == false))))
      | .[0].tag_name // empty
    ' "$json_file" 2>/dev/null && return 0
  fi

  if command -v python3 >/dev/null 2>&1; then
    python3 - "$json_file" "$allow_pre" <<'PY' 2>/dev/null && return 0
import json, sys
path, allow_pre = sys.argv[1], sys.argv[2] == "1"
with open(path, "r", encoding="utf-8") as fh:
    data = json.load(fh)
items = [data] if isinstance(data, dict) else (data if isinstance(data, list) else [])
for rel in items:
    if not isinstance(rel, dict):
        continue
    tag = rel.get("tag_name")
    if not isinstance(tag, str) or not tag:
        continue
    if rel.get("draft") is True:
        continue
    if not allow_pre and rel.get("prerelease") is True:
        continue
    print(tag)
    break
PY
  fi

  # Single-line & multi-line JSON compatible awk fallback (no ^ line-start anchor dependency)
  tr -d '\r\n' < "$json_file" | awk -v allow_pre="$allow_pre" '
    {
      s = $0
      while (match(s, /"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"/)) {
        chunk = substr(s, RSTART, RLENGTH)
        sub(/^"tag_name"[[:space:]]*:[[:space:]]*"/, "", chunk)
        sub(/"$/, "", chunk)
        tag = chunk
        rest = substr(s, RSTART + RLENGTH)
        # Inspect window up to next tag_name for draft/prerelease booleans
        next_idx = index(rest, "\"tag_name\"")
        seg = (next_idx > 0) ? substr(rest, 1, next_idx - 1) : rest
        is_draft = (seg ~ /"draft"[[:space:]]*:[[:space:]]*true/)
        is_pre = (seg ~ /"prerelease"[[:space:]]*:[[:space:]]*true/)
        if (!is_draft && (allow_pre == "1" || !is_pre)) {
          print tag
          exit
        }
        s = rest
      }
    }
  '
}

resolve_release() {
  if [[ -n "$REQUESTED_VERSION" ]]; then
    if [[ "$REQUESTED_VERSION" == lodynest-* ]]; then
      RELEASE_TAG="$REQUESTED_VERSION"
      VERSION="${REQUESTED_VERSION#lodynest-}"
      VERSION="${VERSION#v}"
    else
      VERSION="${REQUESTED_VERSION#v}"
      RELEASE_TAG="lodynest-v${VERSION}"
    fi
    return 0
  fi

  local api_file="${TMP_DIR}/release.json"
  local tag=""

  if [[ "$ALLOW_PRERELEASE" != "1" ]]; then
    if http_get "https://api.github.com/repos/${REPO}/releases/latest" "$api_file" 2>/dev/null; then
      tag="$(parse_first_release_tag "$api_file" "0")"
    fi
  fi

  if [[ -z "$tag" ]]; then
    http_get "https://api.github.com/repos/${REPO}/releases?per_page=20" "$api_file" \
      || die "Failed to query GitHub Releases for ${REPO}. Pass --version <ver> or set GITHUB_TOKEN if rate-limited."
    if [[ "$ALLOW_PRERELEASE" != "1" ]]; then
      tag="$(parse_first_release_tag "$api_file" "0")"
      if [[ -z "$tag" ]]; then
        tag="$(parse_first_release_tag "$api_file" "1")"
        [[ -n "$tag" ]] && warn "No stable release published yet; using latest prerelease ${tag}."
      fi
    else
      tag="$(parse_first_release_tag "$api_file" "1")"
    fi
  fi

  [[ -n "$tag" ]] || die "Could not determine latest release tag for ${REPO}."
  if [[ ! "$tag" =~ ^(lodynest-)?v?[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
    die "Resolved release tag has unexpected format: '${tag}'"
  fi

  RELEASE_TAG="$tag"
  VERSION="${tag#lodynest-}"
  VERSION="${VERSION#v}"
}

# --- Verification & atomic installation ---------------------------------------

verify_sha256() {
  local archive_path="$1"
  local sums_path="$2"
  local asset_name="$3"

  local expected actual
  expected="$(awk -v file="$asset_name" '
    {
      sub(/\r$/, "")
      name = $2
      sub(/^\*/, "", name)
      if (name == file && $1 ~ /^[0-9a-fA-F]{64}$/) {
        print tolower($1)
        exit
      }
    }
  ' "$sums_path")"

  [[ -n "$expected" ]] || die "SHA-256 entry for '${asset_name}' not found in SHA256SUMS.txt"

  actual="$(sha256sum "$archive_path" | awk '{ print tolower($1) }')"
  if [[ "$actual" != "$expected" ]]; then
    die "SHA-256 mismatch for ${asset_name}! Expected ${expected}, got ${actual}."
  fi
  ok "SHA-256 verified (${actual:0:16}...)"
}

install_release() {
  local bundle_name asset_name entry_rel
  if [[ "$MODE" == "standalone" ]]; then
    bundle_name="lodynest-standalone-${VERSION}-linux-${ARCH}"
    asset_name="${bundle_name}.tar.gz"
    entry_rel="lodynest"
  else
    bundle_name="lodynest-server-cli-${VERSION}"
    asset_name="${bundle_name}.tar.gz"
    entry_rel="packages/cli/bin/lodynest.mjs"
  fi

  local base_url="https://github.com/${REPO}/releases/download/${RELEASE_TAG}"
  local archive_path="${TMP_DIR}/${asset_name}"
  local sums_path="${TMP_DIR}/SHA256SUMS.txt"

  info "Downloading ${asset_name} (${RELEASE_TAG}, mode=${MODE}, arch=linux-${ARCH})..."
  http_get "${base_url}/${asset_name}" "$archive_path" \
    || die "Failed to download ${base_url}/${asset_name}"
  http_get "${base_url}/SHA256SUMS.txt" "$sums_path" \
    || die "Failed to download ${base_url}/SHA256SUMS.txt"

  verify_sha256 "$archive_path" "$sums_path" "$asset_name"

  local extract_dir="${TMP_DIR}/extract"
  local tar_help=""
  local tar_flags=()
  mkdir -p -- "$extract_dir"
  tar_help="$(tar --help 2>&1 || true)"
  [[ "$tar_help" == *"--no-same-owner"* ]] && tar_flags+=(--no-same-owner)
  [[ "$tar_help" == *"--no-same-permissions"* ]] && tar_flags+=(--no-same-permissions)
  tar "${tar_flags[@]}" -xzf "$archive_path" -C "$extract_dir"

  local staged_src="${extract_dir}/${bundle_name}"
  if [[ ! -d "$staged_src" || ! -f "${staged_src}/${entry_rel}" || -L "${staged_src}/${entry_rel}" ]]; then
    die "Archive layout mismatch: expected regular file ${bundle_name}/${entry_rel}"
  fi
  if [[ "$MODE" == "portable" ]]; then
    if [[ ! -f "${staged_src}/bin/lodynest" || -L "${staged_src}/bin/lodynest" ]]; then
      die "Archive layout mismatch: expected regular launcher ${bundle_name}/bin/lodynest"
    fi
  fi

  local parent_dir stage_parent stage_dst backup_dst
  parent_dir="$(dirname -- "$INSTALL_DIR")"
  run_priv mkdir -p -- "$parent_dir" "$BIN_DIR"
  stage_parent="$(run_priv mktemp -d "${parent_dir}/.lodynest-stage.XXXXXX")"
  stage_dst="${stage_parent}/new"
  backup_dst="${stage_parent}/bak"

  run_priv cp -RP -- "$staged_src" "$stage_dst"
  run_priv chmod -- 0755 "$stage_dst" "${stage_dst}/${entry_rel}"
  if [[ "$MODE" == "portable" && -f "${stage_dst}/bin/lodynest" ]]; then
    run_priv chmod -- 0755 "${stage_dst}/bin/lodynest"
  fi
  if [[ "$SCOPE" == "system" ]]; then
    run_priv chown -R -- 0:0 "$stage_dst"
  fi

  # Atomic swap with rollback on failure
  if [[ -e "$INSTALL_DIR" ]]; then
    run_priv mv -- "$INSTALL_DIR" "$backup_dst"
  fi
  if ! run_priv mv -- "$stage_dst" "$INSTALL_DIR"; then
    [[ -e "$backup_dst" ]] && run_priv mv -- "$backup_dst" "$INSTALL_DIR" || true
    run_priv rm -rf -- "$stage_parent"
    die "Failed to replace ${INSTALL_DIR}"
  fi
  run_priv rm -rf -- "$stage_parent"

  local bin_path="${BIN_DIR}/lodynest"
  if [[ "$MODE" == "standalone" ]]; then
    run_priv ln -sfn -- "${INSTALL_DIR}/lodynest" "$bin_path"
  else
    local wrapper_tmp="${TMP_DIR}/lodynest-wrapper"
    local escaped_dir
    escaped_dir="$(printf '%s' "$INSTALL_DIR" | sed "s/'/'\\\\''/g")"
    printf "#!/bin/sh\nexec '%s/bin/lodynest' \"\$@\"\n" "$escaped_dir" > "$wrapper_tmp"
    chmod -- 0755 "$wrapper_tmp"
    run_priv rm -f -- "$bin_path"
    run_priv cp -- "$wrapper_tmp" "$bin_path"
    run_priv chmod -- 0755 "$bin_path"
    [[ "$SCOPE" == "system" ]] && run_priv chown -- 0:0 "$bin_path"
  fi

  local installed_ver
  installed_ver="$("$bin_path" --version 2>&1)" || die "Installed binary failed smoke check (${bin_path} --version)"

  ok "Installed ${installed_ver}"
  info "Install dir : ${INSTALL_DIR}"
  info "Executable  : ${bin_path}"

  if [[ ":${PATH}:" != *":${BIN_DIR}:"* ]]; then
    warn "${BIN_DIR} is not currently in your PATH."
    printf '  Add it to your shell profile:\n    export PATH="%s:$PATH"\n' "$BIN_DIR"
  fi

  cat <<'EOF'

Next steps:
  # Start a Mesh node on port 8787:
  lodynest mesh create --mode personal --name "My Mesh"
  lodynest mesh start --listen-host 0.0.0.0

  # Join an existing Mesh network from this machine:
  lodynest mesh join "<lodynest://pair/v1?...>" --role headless-host

  # Or start a dedicated HTTPS server on port 8443:
  lodynest server init --public-ip <YOUR_IP> --port 8443
  lodynest server start
EOF
}

do_uninstall() {
  local bin_path="${BIN_DIR}/lodynest"
  local removed="0"

  if [[ -L "$bin_path" || -f "$bin_path" ]]; then
    run_priv rm -f -- "$bin_path"
    info "Removed ${bin_path}"
    removed="1"
  fi

  if [[ -d "$INSTALL_DIR" ]]; then
    run_priv rm -rf -- "$INSTALL_DIR"
    info "Removed ${INSTALL_DIR}"
    removed="1"
  fi

  if [[ "$removed" == "1" ]]; then
    ok "LodyNest CLI uninstalled. User data in ~/.lodynest was preserved."
  else
    warn "No LodyNest installation found at ${INSTALL_DIR} or ${bin_path}."
  fi
}

main() {
  parse_args "$@"
  resolve_paths_and_privilege

  if [[ "$UNINSTALL" == "1" ]]; then
    do_uninstall
    return 0
  fi

  detect_platform
  ensure_dependencies

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lodynest-install.XXXXXX")"
  trap cleanup EXIT INT TERM

  resolve_release
  install_release
}

main "$@"
