#!/bin/sh
# CFMod — лаунчер установщика для Linux/macOS.
# Находит Node.js не ниже требуемой версии или скачивает официальную
# portable-сборку, проверяет SHA-256 и запускает installer/index.js.
# Серверные процессы не запускаются и не завершаются.

set -u

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
CLI="$ROOT/installer/index.js"
CONSTANTS="$ROOT/installer/lib/constants.js"

if [ ! -f "$CONSTANTS" ]; then
  echo "Не найден installer/lib/constants.js" >&2
  exit 1
fi

get_const() {
  sed -n "s/.*$1[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" "$CONSTANTS" | head -n 1
}

NODE_INDEX=$(get_const nodeIndex)
NODE_DIST_BASE=$(get_const nodeDistBase)
MIN_MAJOR=$(sed -n 's/.*MIN_NODE_MAJOR[[:space:]]*=[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p' "$CONSTANTS" | head -n 1)

if [ -z "$NODE_INDEX" ] || [ -z "$NODE_DIST_BASE" ] || [ -z "$MIN_MAJOR" ]; then
  echo "Не удалось прочитать параметры Node.js из constants.js" >&2
  exit 1
fi

node_major() {
  [ -n "$1" ] || { echo 0; return; }
  version=$("$1" --version 2>/dev/null | tail -n 1)
  printf '%s' "$version" | sed -n 's/^v\\([0-9][0-9]*\\)\\..*/\\1/p'
}

NODE_EXE=""

# 1. Portable-сборка из прошлых запусков. Пути с пробелами читаем построчно.
if [ -d "$ROOT/.installer-cache/tools" ]; then
  CACHE_NODES=$(find "$ROOT/.installer-cache/tools" -type f -name node 2>/dev/null | head -n 20)
  while IFS= read -r candidate; do
    [ -n "$candidate" ] || continue
    major=$(node_major "$candidate")
    if [ -n "$major" ] && [ "$major" -ge "$MIN_MAJOR" ]; then
      NODE_EXE="$candidate"
      break
    fi
  done <<EOF
$CACHE_NODES
EOF
fi

# 2. Системный Node.js.
if [ -z "$NODE_EXE" ] && command -v node >/dev/null 2>&1; then
  major=$(node_major "$(command -v node)")
  if [ -n "$major" ] && [ "$major" -ge "$MIN_MAJOR" ]; then
    NODE_EXE="$(command -v node)"
  fi
fi

# 3. Загрузка официальной LTS-сборки.
if [ -z "$NODE_EXE" ]; then
  echo "Node.js не найден или его версия ниже $MIN_MAJOR. Загружаем официальную portable-сборку..." >&2

  if command -v curl >/dev/null 2>&1; then
    fetch() { curl -fsSL "$1"; }
    download() { curl -fsSL "$1" -o "$2"; }
  elif command -v wget >/dev/null 2>&1; then
    fetch() { wget -qO- "$1"; }
    download() { wget -q -O "$2" "$1"; }
  else
    echo "Для загрузки portable Node.js нужны curl или wget" >&2
    exit 1
  fi

  INDEX_JSON=$(fetch "$NODE_INDEX")
  RELEASE=$(printf '%s' "$INDEX_JSON" \
    | sed 's/},{/}|{/g' \
    | tr '|' '\n' \
    | grep '"lts"[[:space:]]*:' \
    | grep -v '"lts"[[:space:]]*:[[:space:]]*false' \
    | grep '"version"[[:space:]]*:[[:space:]]*"v' \
    | head -n 1 || true)

  VERSION=$(printf '%s' "$RELEASE" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\\(v[^"]*\\)".*/\\1/p' | head -n 1)
  if [ -z "$VERSION" ]; then
    echo "Не найдена LTS-версия Node.js" >&2
    exit 1
  fi

  MAJOR=$(printf '%s' "$VERSION" | sed 's/^v//' | cut -d. -f1)
  if [ "$MAJOR" -lt "$MIN_MAJOR" ]; then
    echo "Найденная версия Node.js ниже требуемой $MIN_MAJOR" >&2
    exit 1
  fi

  case "$(uname -s)" in
    Darwin) OS=darwin ;;
    Linux) OS=linux ;;
    *) echo "Неподдерживаемая ОС для portable Node.js" >&2; exit 1 ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) ARCH=x64 ;;
    arm64|aarch64) ARCH=arm64 ;;
    *) echo "Неподдерживаемая архитектура для portable Node.js" >&2; exit 1 ;;
  esac

  ARCHIVE="node-${VERSION}-${OS}-${ARCH}.tar.gz"
  VERSION_BASE=$(printf '%s' "$NODE_DIST_BASE" | sed 's#/*$##')/"$VERSION"
  SHASUMS=$(fetch "$VERSION_BASE/SHASUMS256.txt")
  EXPECTED=$(printf '%s\n' "$SHASUMS" | awk -v f="$ARCHIVE" '$2 == f || $2 == "*" f { print $1; exit }')
  if [ -z "$EXPECTED" ]; then
    echo "В SHASUMS256.txt нет суммы для $ARCHIVE" >&2
    exit 1
  fi

  CACHE="$ROOT/.installer-cache"
  mkdir -p "$CACHE/downloads" "$CACHE/tools"
  ARCHIVE_PATH="$CACHE/downloads/$ARCHIVE"
  if [ ! -f "$ARCHIVE_PATH" ]; then
    download "$VERSION_BASE/$ARCHIVE" "$ARCHIVE_PATH"
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL=$(sha256sum "$ARCHIVE_PATH" | awk '{print $1}')
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL=$(shasum -a 256 "$ARCHIVE_PATH" | awk '{print $1}')
  else
    echo "Нужна sha256sum или shasum для проверки архива" >&2
    exit 1
  fi
  if [ "$ACTUAL" != "$EXPECTED" ]; then
    echo "SHA-256 архива Node.js не совпал с SHASUMS256.txt" >&2
    exit 1
  fi

  UNPACK="$CACHE/tools/node-$VERSION-$OS-$ARCH"
  mkdir -p "$UNPACK"
  tar -xzf "$ARCHIVE_PATH" -C "$UNPACK"
  NODE_EXE=$(find "$UNPACK" -type f -name node 2>/dev/null | head -n 1)
  if [ -z "$NODE_EXE" ]; then
    echo "В архиве Node.js не найден бинарник node" >&2
    exit 1
  fi
  chmod +x "$NODE_EXE"
fi

export PATH="$(dirname "$NODE_EXE"):$PATH"
printf 'CFMod: установка из %s\n' "$ROOT"
printf 'Используемый Node.js: %s\n' "$NODE_EXE"

"$NODE_EXE" "$CLI" --root "$ROOT" "$@"
exit $?
