#!/usr/bin/env bash

# VectraForge Multi-Service Unified Controller & Process Manager
# Manages Frontend (Next.js), Backend Gateway (Node.js), Python RAG Engine (FastAPI),
# local Supabase awareness (54421/54422), and Azure Dev Tunnel.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

load_root_env() {
  if [ -f "${ROOT_DIR}/.env" ]; then
    set -a
    # shellcheck source=/dev/null
    source "${ROOT_DIR}/.env" 2>/dev/null || true
    set +a
  fi
}

parse_url_port() {
  local url=$1
  local fallback=$2
  if [[ "$url" =~ ^https?://[^:/]+:([0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}"
  else
    echo "${fallback}"
  fi
}

load_root_env

if [ -z "${TZ:-}" ]; then
  if [ -f /etc/timezone ]; then
    TZ=$(cat /etc/timezone 2>/dev/null || true)
  elif [ -L /etc/localtime ]; then
    TZ=$(readlink /etc/localtime 2>/dev/null | sed 's|.*/zoneinfo/||' || true)
  fi
  export TZ="${TZ:-UTC}"
fi

LOG_DIR="${ROOT_DIR}/.logs"
mkdir -p "${LOG_DIR}"

FRONTEND_LOG="${LOG_DIR}/frontend.log"
BACKEND_LOG="${LOG_DIR}/backend.log"
PYTHON_LOG="${LOG_DIR}/python-rag.log"
TUNNEL_LOG="${LOG_DIR}/tunnel.log"

FRONTEND_PID_FILE="${LOG_DIR}/frontend.pid"
BACKEND_PID_FILE="${LOG_DIR}/backend.pid"
PYTHON_PID_FILE="${LOG_DIR}/python-rag.pid"
TUNNEL_PID_FILE="${LOG_DIR}/tunnel.pid"

SESSION="${TMUX_SESSION:-vectraforge}"
DEVTUNNEL_NAME="${DEVTUNNEL_NAME:-vectraforge-tunnel}"

FRONTEND_PORT="${FRONTEND_PORT:-3000}"
BACKEND_PORT="${PORT:-4000}"
RAG_HOST="${UVICORN_HOST:-127.0.0.1}"
DEFAULT_RAG_PORT="$(parse_url_port "${RAG_SERVICE_URL:-}" "8000")"
RAG_PORT="${RAG_PORT:-${UVICORN_PORT:-${DEFAULT_RAG_PORT}}}"

SUPABASE_API_PORT="$(parse_url_port "${SUPABASE_URL:-}" "54421")"
SUPABASE_DB_PORT="${SUPABASE_DB_PORT:-54422}"

# Locked v1 Python RAG runtime defaults (aligned with service-rag-python/run_server.sh)
EMBEDDING_DEVICE="${EMBEDDING_DEVICE:-cpu}"
HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-0}"
TRANSFORMERS_OFFLINE="${TRANSFORMERS_OFFLINE:-0}"
ENABLE_INGESTION_WORKER="${ENABLE_INGESTION_WORKER:-true}"
INGESTION_MAX_CONCURRENT="${INGESTION_MAX_CONCURRENT:-2}"
UVICORN_RELOAD="${UVICORN_RELOAD:-0}"

# Runtime flags (Azure Dev Tunnel enabled by default; pass --no-tunnel to disable)
ENABLE_TUNNEL="${ENABLE_TUNNEL:-true}"
START_SUPABASE="${START_SUPABASE:-false}"

# ANSI colors & style tokens
BOLD="\033[1m"
GREEN="\033[32m"
BLUE="\033[34m"
CYAN="\033[36m"
YELLOW="\033[33m"
RED="\033[31m"
MAGENTA="\033[35m"
RESET="\033[0m"
DIM="\033[2m"
HIDE_CURSOR="\033[?25l"
SHOW_CURSOR="\033[?25h"
CLEAR_SCREEN="\033[2J\033[H"
HOME_CURSOR="\033[H"
CLEAR_LINE="\033[K"

restore_terminal() {
  printf "${SHOW_CURSOR}" 2>/dev/null || true
  stty echo 2>/dev/null || true
}

is_placeholder_or_empty() {
  local value="${1:-}"
  if [ -z "$value" ] || [[ "$value" == replace_with_* ]]; then
    return 0
  fi
  return 1
}

read_service_pid() {
  local pid_file=$1
  if [ -f "$pid_file" ]; then
    cat "$pid_file" 2>/dev/null || true
  fi
}

is_pid_alive() {
  local pid=$1
  if [ -n "$pid" ] && [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  return 1
}

check_port_raw() {
  local port=$1
  if command -v nc >/dev/null 2>&1; then
    nc -z 127.0.0.1 "$port" 2>/dev/null
  else
    (echo > "/dev/tcp/127.0.0.1/${port}") 2>/dev/null
  fi
}

check_port() {
  local port=$1
  if check_port_raw "$port"; then
    echo "ONLINE"
  else
    echo "OFFLINE"
  fi
}

resolve_uvicorn_bin() {
  if [ -x "${ROOT_DIR}/service-rag-python/.venv/bin/uvicorn" ]; then
    echo "${ROOT_DIR}/service-rag-python/.venv/bin/uvicorn"
  elif [ -x "${ROOT_DIR}/service-rag-python/venv/bin/uvicorn" ]; then
    echo "${ROOT_DIR}/service-rag-python/venv/bin/uvicorn"
  elif command -v uvicorn >/dev/null 2>&1; then
    command -v uvicorn
  fi
}

check_http_endpoint() {
  local url=$1
  if command -v curl >/dev/null 2>&1; then
    local code
    code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "$url" 2>/dev/null || echo "000")
    case "$code" in
      200|204|301|302|307|308) return 0 ;;
      *) return 1 ;;
    esac
  fi
  return 1
}

ensure_local_supabase_if_requested() {
  if check_port_raw "${SUPABASE_API_PORT}" && check_port_raw "${SUPABASE_DB_PORT}"; then
    return 0
  fi

  if [ "${START_SUPABASE}" = "true" ] || [ "${START_SUPABASE}" = "1" ]; then
    if [ ! -f "${ROOT_DIR}/supabase/config.toml" ]; then
      echo -e "${YELLOW}[WARN] supabase/config.toml not found; skipping local Supabase startup.${RESET}"
      return 0
    fi
    echo -e "${CYAN}[+] Starting local Supabase stack (ports ${SUPABASE_API_PORT}/${SUPABASE_DB_PORT})...${RESET}"
    if ! command -v npx >/dev/null 2>&1; then
      echo -e "${YELLOW}[WARN] 'npx' not found in PATH; start Supabase manually with 'npx supabase start'.${RESET}"
      return 0
    fi
    if [ ! -x "${ROOT_DIR}/node_modules/.bin/supabase" ]; then
      echo -e "${CYAN}[+] Installing the project-pinned Supabase CLI (npm install)...${RESET}"
      (cd "${ROOT_DIR}" && npm install --no-audit --no-fund)
    fi
    (cd "${ROOT_DIR}" && npx --no-install supabase start)
    return 0
  fi

  local supa_url="${SUPABASE_URL:-http://localhost:54421}"
  if [[ "$supa_url" == *"localhost"* || "$supa_url" == *"127.0.0.1"* ]]; then
    echo -e "${YELLOW}[WARN] Local Supabase appears OFFLINE on ports ${SUPABASE_API_PORT}/${SUPABASE_DB_PORT}.${RESET}"
    echo -e "${YELLOW}       Run 'npx supabase start' or re-run './start.sh --supabase'.${RESET}"
  fi
}

validate_environment() {
  local errors=0

  echo -e "${CYAN}[i] Checking VectraForge environment requirements...${RESET}"

  if ! command -v node >/dev/null 2>&1; then
    echo -e "${RED}[FAIL] Error: Node.js is not installed or not in PATH.${RESET}"
    errors=$((errors + 1))
  fi

  if ! command -v npm >/dev/null 2>&1; then
    echo -e "${RED}[FAIL] Error: npm is not installed or not in PATH.${RESET}"
    errors=$((errors + 1))
  fi

  if [ ! -d "${ROOT_DIR}/frontend" ] || [ ! -f "${ROOT_DIR}/frontend/package.json" ]; then
    echo -e "${RED}[FAIL] Error: 'frontend/package.json' missing in ${ROOT_DIR}.${RESET}"
    errors=$((errors + 1))
  elif [ ! -d "${ROOT_DIR}/frontend/node_modules" ]; then
    echo -e "${RED}[FAIL] Error: 'frontend/node_modules' missing. Run: cd frontend && npm install${RESET}"
    errors=$((errors + 1))
  fi

  if [ ! -d "${ROOT_DIR}/backend-node" ] || [ ! -f "${ROOT_DIR}/backend-node/package.json" ]; then
    echo -e "${RED}[FAIL] Error: 'backend-node/package.json' missing in ${ROOT_DIR}.${RESET}"
    errors=$((errors + 1))
  elif [ ! -d "${ROOT_DIR}/backend-node/node_modules" ]; then
    echo -e "${RED}[FAIL] Error: 'backend-node/node_modules' missing. Run: cd backend-node && npm install${RESET}"
    errors=$((errors + 1))
  fi

  if [ ! -d "${ROOT_DIR}/service-rag-python" ] || [ ! -f "${ROOT_DIR}/service-rag-python/main.py" ]; then
    echo -e "${RED}[FAIL] Error: 'service-rag-python/main.py' missing in ${ROOT_DIR}.${RESET}"
    errors=$((errors + 1))
  elif [ -z "$(resolve_uvicorn_bin)" ]; then
    echo -e "${RED}[FAIL] Error: Python uvicorn missing (.venv/bin/uvicorn not found).${RESET}"
    echo -e "${YELLOW}       Run with Python 3.11-3.13: cd service-rag-python && python3.11 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt${RESET}"
    errors=$((errors + 1))
  elif [ -x "${ROOT_DIR}/service-rag-python/.venv/bin/python" ]; then
    local py_ver
    py_ver="$("${ROOT_DIR}/service-rag-python/.venv/bin/python" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || echo "")"
    case "$py_ver" in
      3.11|3.12|3.13) ;;
      "") ;;
      *)
        echo -e "${YELLOW}[WARN] service-rag-python/.venv uses Python ${py_ver}; OCR backends require Python 3.11-3.13 (matching Dockerfile python:3.11.11-slim).${RESET}"
        ;;
    esac
  fi

  if [ ! -f "${ROOT_DIR}/.env" ]; then
    echo -e "${YELLOW}[WARN] Root '.env' file not found. Copy '.env.example' to '.env' and fill credentials.${RESET}"
  else
    local missing_env=()
    is_placeholder_or_empty "${SUPABASE_URL:-}" && missing_env+=("SUPABASE_URL")
    is_placeholder_or_empty "${SUPABASE_ANON_KEY:-}" && missing_env+=("SUPABASE_ANON_KEY")
    is_placeholder_or_empty "${SUPABASE_SERVICE_ROLE_KEY:-}" && missing_env+=("SUPABASE_SERVICE_ROLE_KEY")
    is_placeholder_or_empty "${INTERNAL_SERVICE_SECRET:-}" && missing_env+=("INTERNAL_SERVICE_SECRET")
    is_placeholder_or_empty "${CREDENTIALS_ENCRYPTION_KEY:-}" && missing_env+=("CREDENTIALS_ENCRYPTION_KEY")
    if [ "${#missing_env[@]}" -gt 0 ]; then
      echo -e "${YELLOW}[WARN] Missing or placeholder '.env' keys: ${missing_env[*]}${RESET}"
    fi
  fi

  if [ ! -f "${ROOT_DIR}/frontend/.env.local" ]; then
    echo -e "${YELLOW}[WARN] 'frontend/.env.local' not found. Browser Supabase auth requires NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.${RESET}"
  fi

  ensure_local_supabase_if_requested

  if [ "$errors" -gt 0 ]; then
    echo -e "${RED}[FAIL] Pre-flight checks failed with ${errors} error(s). Aborting.${RESET}"
    exit 1
  fi

  echo -e "${GREEN}[OK] Pre-flight checks passed.${RESET}"
}

terminate_pid_tree() {
  local pid=$1
  if ! is_pid_alive "$pid" || [ "$pid" = "$$" ]; then
    return 0
  fi
  kill -TERM -- "-${pid}" 2>/dev/null || kill -TERM "${pid}" 2>/dev/null || true
  sleep 0.25
  if is_pid_alive "$pid"; then
    kill -9 -- "-${pid}" 2>/dev/null || kill -9 "${pid}" 2>/dev/null || true
  fi
}

free_port_if_needed() {
  local port=$1
  local attempts=0

  while [ $attempts -lt 5 ]; do
    if ! check_port_raw "$port"; then
      break
    fi

    if command -v lsof >/dev/null 2>&1; then
      local pids
      pids=$(lsof -t -i:"${port}" 2>/dev/null || true)
      for pid in $pids; do
        if is_pid_alive "$pid"; then
          kill -TERM "$pid" 2>/dev/null || true
          sleep 0.1
          is_pid_alive "$pid" && kill -9 "$pid" 2>/dev/null || true
        fi
      done
    fi

    if command -v fuser >/dev/null 2>&1; then
      fuser -k -9 "${port}/tcp" >/dev/null 2>&1 || true
    fi

    if command -v ss >/dev/null 2>&1; then
      local ss_pids
      ss_pids=$(ss -tulpn 2>/dev/null | grep -E "(:${port}\b)" | grep -o -E "pid=[0-9]+" | cut -d= -f2 || true)
      for pid in $ss_pids; do
        is_pid_alive "$pid" && kill -9 "$pid" 2>/dev/null || true
      done
    fi

    sleep 0.3
    attempts=$((attempts + 1))
  done
}

kill_existing_processes() {
  echo -e "${CYAN}[+] Stopping existing VectraForge service instances...${RESET}"

  local pid_file pid
  for pid_file in "${FRONTEND_PID_FILE}" "${BACKEND_PID_FILE}" "${PYTHON_PID_FILE}" "${TUNNEL_PID_FILE}"; do
    pid=$(read_service_pid "$pid_file")
    [ -n "$pid" ] && terminate_pid_tree "$pid"
    rm -f "$pid_file"
  done

  # Match patterns scoped to this repository root to avoid hitting unrelated projects
  pkill -TERM -f "${ROOT_DIR}/frontend" 2>/dev/null || true
  pkill -TERM -f "${ROOT_DIR}/backend-node" 2>/dev/null || true
  pkill -TERM -f "${ROOT_DIR}/service-rag-python" 2>/dev/null || true
  pkill -TERM -f "${ROOT_DIR}/scripts/start-azure-tunnel.sh" 2>/dev/null || true

  free_port_if_needed "${FRONTEND_PORT}"
  free_port_if_needed "${BACKEND_PORT}"
  free_port_if_needed "${RAG_PORT}"
}

rotate_log_if_large() {
  local log_file=$1
  if [ -f "$log_file" ]; then
    local size_kb
    size_kb=$(du -k "$log_file" 2>/dev/null | cut -f1 || echo 0)
    if [ "$size_kb" -gt 25600 ]; then
      tail -n 10000 "$log_file" > "${log_file}.tmp" 2>/dev/null && mv "${log_file}.tmp" "$log_file"
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Log exceeded 25MB, pruned to last 10,000 lines" >> "$log_file"
    fi
  fi
}

start_frontend() {
  free_port_if_needed "${FRONTEND_PORT}"
  rotate_log_if_large "${FRONTEND_LOG}"
  echo -e "${CYAN}[+] Starting Frontend (Next.js :${FRONTEND_PORT})...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Frontend (Next.js :${FRONTEND_PORT})" >> "${FRONTEND_LOG}"
  setsid bash -c "
    echo \$\$ > '${FRONTEND_PID_FILE}'
    cd '${ROOT_DIR}/frontend' || exit 1
    export TZ='${TZ}'
    export PORT='${FRONTEND_PORT}'
    export FORCE_COLOR=1
    export COLORTERM=truecolor
    export NEXT_TELEMETRY_DISABLED=1
    exec npm run dev -- --port '${FRONTEND_PORT}'
  " </dev/null >> "${FRONTEND_LOG}" 2>&1 &
}

start_backend() {
  free_port_if_needed "${BACKEND_PORT}"
  rotate_log_if_large "${BACKEND_LOG}"
  echo -e "${GREEN}[+] Starting Backend Gateway (Node.js Express :${BACKEND_PORT})...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Backend Gateway (Node.js :${BACKEND_PORT})" >> "${BACKEND_LOG}"
  setsid bash -c "
    echo \$\$ > '${BACKEND_PID_FILE}'
    cd '${ROOT_DIR}/backend-node' || exit 1
    export TZ='${TZ}'
    export PORT='${BACKEND_PORT}'
    export RAG_SERVICE_URL='http://${RAG_HOST}:${RAG_PORT}'
    export FORCE_COLOR=1
    export COLORTERM=truecolor
    exec npm run dev
  " </dev/null >> "${BACKEND_LOG}" 2>&1 &
}

start_python() {
  local uvicorn_bin
  uvicorn_bin=$(resolve_uvicorn_bin)
  if [ -z "$uvicorn_bin" ]; then
    echo -e "${RED}[FAIL] Cannot start Python RAG: uvicorn not found.${RESET}"
    return 1
  fi

  local worker_mode_flag="--workers 1"
  local mode_label="workers=1"
  if [ "${UVICORN_RELOAD}" = "1" ] || [ "${UVICORN_RELOAD}" = "true" ]; then
    worker_mode_flag="--reload"
    mode_label="reload"
  fi

  free_port_if_needed "${RAG_PORT}"
  rotate_log_if_large "${PYTHON_LOG}"
  echo -e "${MAGENTA}[+] Starting Python RAG Engine (${RAG_HOST}:${RAG_PORT}, ${mode_label}, device=${EMBEDDING_DEVICE}, worker=${ENABLE_INGESTION_WORKER})...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Python RAG (${RAG_HOST}:${RAG_PORT}, ${mode_label}, device=${EMBEDDING_DEVICE})" >> "${PYTHON_LOG}"

  setsid bash -c "
    echo \$\$ > '${PYTHON_PID_FILE}'
    cd '${ROOT_DIR}/service-rag-python' || exit 1
    export TZ='${TZ}'
    export PYTHONUNBUFFERED=1
    export EMBEDDING_DEVICE='${EMBEDDING_DEVICE}'
    export HF_HUB_OFFLINE='${HF_HUB_OFFLINE}'
    export TRANSFORMERS_OFFLINE='${TRANSFORMERS_OFFLINE}'
    export ENABLE_INGESTION_WORKER='${ENABLE_INGESTION_WORKER}'
    export INGESTION_MAX_CONCURRENT='${INGESTION_MAX_CONCURRENT}'
    exec '${uvicorn_bin}' main:app --host '${RAG_HOST}' --port '${RAG_PORT}' ${worker_mode_flag} --use-colors
  " </dev/null >> "${PYTHON_LOG}" 2>&1 &
}

start_tunnel() {
  rotate_log_if_large "${TUNNEL_LOG}"
  if [ ! -x "${ROOT_DIR}/scripts/start-azure-tunnel.sh" ] && [ ! -f "${ROOT_DIR}/scripts/start-azure-tunnel.sh" ]; then
    echo -e "${YELLOW}[WARN] scripts/start-azure-tunnel.sh not found; skipping tunnel.${RESET}"
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [WARN] scripts/start-azure-tunnel.sh not found" >> "${TUNNEL_LOG}"
    return 0
  fi
  if ! command -v devtunnel >/dev/null 2>&1; then
    echo -e "${YELLOW}[WARN] 'devtunnel' CLI not found in PATH; skipping Azure Dev Tunnel.${RESET}"
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [WARN] devtunnel CLI missing in PATH; tunnel skipped" >> "${TUNNEL_LOG}"
    return 0
  fi
  echo -e "${YELLOW}[+] Starting Azure Dev Tunnel (${DEVTUNNEL_NAME})...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Azure Dev Tunnel (${DEVTUNNEL_NAME})" >> "${TUNNEL_LOG}"
  setsid bash -c "
    echo \$\$ > '${TUNNEL_PID_FILE}'
    export TZ='${TZ}'
    exec bash '${ROOT_DIR}/scripts/start-azure-tunnel.sh'
  " </dev/null >> "${TUNNEL_LOG}" 2>&1 &
}

start_all_services() {
  start_frontend
  start_backend
  start_python
  if [ "${ENABLE_TUNNEL}" = "true" ] || [ "${ENABLE_TUNNEL}" = "1" ]; then
    start_tunnel
  else
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Azure Dev Tunnel disabled (set ENABLE_TUNNEL=true or omit --no-tunnel to start)" >> "${TUNNEL_LOG}"
  fi
}

wait_for_services_ready() {
  local timeout_secs="${1:-20}"
  local elapsed=0
  local py_ready=0
  local be_ready=0
  local fe_ready=0

  echo -e "${CYAN}[i] Waiting for services to pass readiness checks (timeout ${timeout_secs}s)...${RESET}"

  while [ "$elapsed" -lt "$timeout_secs" ]; do
    if [ "$py_ready" -eq 0 ] && check_http_endpoint "http://${RAG_HOST}:${RAG_PORT}/health"; then
      py_ready=1
    fi
    if [ "$be_ready" -eq 0 ] && check_http_endpoint "http://127.0.0.1:${BACKEND_PORT}/health"; then
      be_ready=1
    fi
    if [ "$fe_ready" -eq 0 ] && check_port_raw "${FRONTEND_PORT}"; then
      fe_ready=1
    fi

    if [ "$py_ready" -eq 1 ] && [ "$be_ready" -eq 1 ] && [ "$fe_ready" -eq 1 ]; then
      return 0
    fi

    sleep 1
    elapsed=$((elapsed + 1))
  done

  return 0
}

stop_service() {
  local target=$1
  local pid=""
  case "$target" in
    "frontend")
      pid=$(read_service_pid "${FRONTEND_PID_FILE}")
      [ -n "$pid" ] && terminate_pid_tree "$pid"
      pkill -TERM -f "${ROOT_DIR}/frontend" 2>/dev/null || true
      rm -f "${FRONTEND_PID_FILE}"
      free_port_if_needed "${FRONTEND_PORT}"
      last_action_msg="${YELLOW}[!] Stopped Frontend (Next.js)${RESET}"
      ;;
    "backend")
      pid=$(read_service_pid "${BACKEND_PID_FILE}")
      [ -n "$pid" ] && terminate_pid_tree "$pid"
      pkill -TERM -f "${ROOT_DIR}/backend-node" 2>/dev/null || true
      rm -f "${BACKEND_PID_FILE}"
      free_port_if_needed "${BACKEND_PORT}"
      last_action_msg="${YELLOW}[!] Stopped Backend Gateway (Node.js)${RESET}"
      ;;
    "python")
      pid=$(read_service_pid "${PYTHON_PID_FILE}")
      [ -n "$pid" ] && terminate_pid_tree "$pid"
      pkill -TERM -f "${ROOT_DIR}/service-rag-python" 2>/dev/null || true
      rm -f "${PYTHON_PID_FILE}"
      free_port_if_needed "${RAG_PORT}"
      last_action_msg="${YELLOW}[!] Stopped Python RAG Service${RESET}"
      ;;
    "tunnel")
      pid=$(read_service_pid "${TUNNEL_PID_FILE}")
      [ -n "$pid" ] && terminate_pid_tree "$pid"
      pkill -TERM -f "${ROOT_DIR}/scripts/start-azure-tunnel.sh" 2>/dev/null || true
      rm -f "${TUNNEL_PID_FILE}"
      last_action_msg="${YELLOW}[!] Stopped Azure Dev Tunnel${RESET}"
      ;;
    "all")
      stop_service "frontend"
      stop_service "backend"
      stop_service "python"
      stop_service "tunnel"
      last_action_msg="${YELLOW}[!] Stopped all background services${RESET}"
      ;;
  esac
}

stop_all_services() {
  stop_service "all"
}

get_status_badge() {
  local status=$1
  local pid_file=$2
  local log_file=$3
  local recorded_pid
  recorded_pid=$(read_service_pid "$pid_file")

  if [ "$status" == "ONLINE" ]; then
    if [ -n "$recorded_pid" ] && is_pid_alive "$recorded_pid"; then
      echo -e "${GREEN}[ONLINE] ${DIM}(PID ${recorded_pid})${RESET}"
    else
      echo -e "${GREEN}[ONLINE]${RESET}"
    fi
  elif [ -n "$recorded_pid" ] && ! is_pid_alive "$recorded_pid"; then
    echo -e "${RED}[CRASHED] (check ${log_file})${RESET}"
  elif [ -n "$recorded_pid" ]; then
    echo -e "${YELLOW}[STARTING] ${DIM}(PID ${recorded_pid})${RESET}"
  else
    echo -e "${DIM}[STOPPED]${RESET}"
  fi
}

get_tunnel_badge() {
  local pid
  pid=$(read_service_pid "${TUNNEL_PID_FILE}")
  if [ -n "$pid" ] && is_pid_alive "$pid"; then
    echo -e "${GREEN}[ONLINE] ${DIM}(${DEVTUNNEL_NAME}, PID ${pid})${RESET}"
  elif [ "${ENABLE_TUNNEL}" = "true" ] || [ "${ENABLE_TUNNEL}" = "1" ]; then
    echo -e "${DIM}[STOPPED]${RESET}"
  else
    echo -e "${DIM}[DISABLED] (--no-tunnel)${RESET}"
  fi
}

get_supabase_badge() {
  local api_st db_st
  api_st=$(check_port "${SUPABASE_API_PORT}")
  db_st=$(check_port "${SUPABASE_DB_PORT}")
  if [ "$api_st" = "ONLINE" ] && [ "$db_st" = "ONLINE" ]; then
    echo -e "${GREEN}[ONLINE] ${DIM}(API :${SUPABASE_API_PORT}, PG :${SUPABASE_DB_PORT})${RESET}"
  elif [ "$api_st" = "ONLINE" ] || [ "$db_st" = "ONLINE" ]; then
    echo -e "${YELLOW}[PARTIAL] ${DIM}(API:${api_st} PG:${db_st})${RESET}"
  else
    echo -e "${YELLOW}[OFFLINE] ${DIM}(ports ${SUPABASE_API_PORT}/${SUPABASE_DB_PORT})${RESET}"
  fi
}

clear_logs() {
  > "${FRONTEND_LOG}"
  > "${BACKEND_LOG}"
  > "${PYTHON_LOG}"
  > "${TUNNEL_LOG}"
  last_action_msg="${GREEN}[OK] All log files truncated successfully.${RESET}"
}

copy_active_log_to_clipboard() {
  local target_log=""
  case "$active_view" in
    "frontend") target_log="${FRONTEND_LOG}" ;;
    "backend") target_log="${BACKEND_LOG}" ;;
    "python") target_log="${PYTHON_LOG}" ;;
    "tunnel") target_log="${TUNNEL_LOG}" ;;
    *) target_log="${FRONTEND_LOG}" ;;
  esac

  if [ -f "$target_log" ]; then
    if command -v wl-copy >/dev/null 2>&1; then
      tail -n 100 "$target_log" | wl-copy 2>/dev/null || true
      last_action_msg="${GREEN}[OK] Copied last 100 log lines to system clipboard (Wayland).${RESET}"
    elif command -v xclip >/dev/null 2>&1; then
      tail -n 100 "$target_log" | xclip -selection clipboard -i 2>/dev/null || true
      last_action_msg="${GREEN}[OK] Copied last 100 log lines to system clipboard (X11).${RESET}"
    elif command -v xsel >/dev/null 2>&1; then
      tail -n 100 "$target_log" | xsel -i -b 2>/dev/null || true
      last_action_msg="${GREEN}[OK] Copied last 100 log lines to system clipboard.${RESET}"
    else
      last_action_msg="${YELLOW}[WARN] No clipboard utility (wl-copy/xclip/xsel) found on system.${RESET}"
    fi
  fi
}

open_url() {
  local url=$1
  local name=$2
  last_action_msg="${CYAN}[WEB] Opening ${name} (${url}) in browser...${RESET}"
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 &
  elif command -v python3 >/dev/null 2>&1; then
    python3 -m webbrowser "$url" >/dev/null 2>&1 &
  fi
}

print_cli_status() {
  local fe_st be_st py_st
  fe_st=$(check_port "${FRONTEND_PORT}")
  be_st=$(check_port "${BACKEND_PORT}")
  py_st=$(check_port "${RAG_PORT}")

  local fe_pid be_pid py_pid
  fe_pid=$(read_service_pid "${FRONTEND_PID_FILE}")
  be_pid=$(read_service_pid "${BACKEND_PID_FILE}")
  py_pid=$(read_service_pid "${PYTHON_PID_FILE}")

  local py_mode="workers=1"
  if [ "${UVICORN_RELOAD}" = "1" ] || [ "${UVICORN_RELOAD}" = "true" ]; then
    py_mode="reload"
  fi

  echo -e "${BOLD}VectraForge Service Status:${RESET}"
  echo -e "  Frontend (Next.js)     : Port ${FRONTEND_PORT} | PID: ${fe_pid:-OFF} | Status: $(get_status_badge "$fe_st" "${FRONTEND_PID_FILE}" "${FRONTEND_LOG}")"
  echo -e "  Backend (Node Gateway) : Port ${BACKEND_PORT} | PID: ${be_pid:-OFF} | Status: $(get_status_badge "$be_st" "${BACKEND_PID_FILE}" "${BACKEND_LOG}")"
  echo -e "  Python RAG (FastAPI)   : Port ${RAG_PORT} | PID: ${py_pid:-OFF} | Status: $(get_status_badge "$py_st" "${PYTHON_PID_FILE}" "${PYTHON_LOG}") ${DIM}[${py_mode}, device=${EMBEDDING_DEVICE}, worker=${ENABLE_INGESTION_WORKER}]${RESET}"
  echo -e "  Local Supabase         : Ports ${SUPABASE_API_PORT}/${SUPABASE_DB_PORT} | Status: $(get_supabase_badge)"
  echo -e "  Azure Dev Tunnel       : ${DEVTUNNEL_NAME} | Status: $(get_tunnel_badge)"
}

print_health_report() {
  local exit_code=0
  echo -e "${BOLD}VectraForge Health Verification:${RESET}"

  if check_http_endpoint "http://${RAG_HOST}:${RAG_PORT}/health"; then
    echo -e "  Python RAG (/health)   : ${GREEN}[OK]${RESET} http://${RAG_HOST}:${RAG_PORT}/health"
  else
    echo -e "  Python RAG (/health)   : ${RED}[FAIL]${RESET} http://${RAG_HOST}:${RAG_PORT}/health"
    exit_code=1
  fi

  if check_http_endpoint "http://127.0.0.1:${BACKEND_PORT}/health"; then
    echo -e "  Node Gateway (/health) : ${GREEN}[OK]${RESET} http://127.0.0.1:${BACKEND_PORT}/health"
  else
    echo -e "  Node Gateway (/health) : ${RED}[FAIL]${RESET} http://127.0.0.1:${BACKEND_PORT}/health"
    exit_code=1
  fi

  if check_http_endpoint "http://127.0.0.1:${FRONTEND_PORT}/login"; then
    echo -e "  Frontend (/login)      : ${GREEN}[OK]${RESET} http://127.0.0.1:${FRONTEND_PORT}/login"
  elif check_port_raw "${FRONTEND_PORT}"; then
    echo -e "  Frontend (TCP)         : ${YELLOW}[LISTENING]${RESET} http://127.0.0.1:${FRONTEND_PORT}"
  else
    echo -e "  Frontend               : ${RED}[FAIL]${RESET} http://127.0.0.1:${FRONTEND_PORT}"
    exit_code=1
  fi

  echo -e "  Local Supabase         : $(get_supabase_badge)"
  return "$exit_code"
}

show_usage() {
  echo -e "${BOLD}VectraForge Service Manager${RESET}"
  echo -e "Usage: ./start.sh [FLAGS] [COMMAND]"
  echo -e ""
  echo -e "Commands:"
  echo -e "  ${BOLD}(no command)${RESET}        Start Frontend, Node Gateway, and Python RAG in background"
  echo -e "  ${BOLD}-t, --tmux${RESET}          Launch or attach to balanced 2x2 tmux service dashboard"
  echo -e "  ${BOLD}-c, --controller${RESET}    Open interactive service controller & log streamer"
  echo -e "  ${BOLD}-s, --status${RESET}        Print current service statuses and exit"
  echo -e "  ${BOLD}--health${RESET}            Probe HTTP /health endpoints for all core services"
  echo -e "  ${BOLD}-r, --restart <svc>${RESET} Restart a service: frontend|backend|python|tunnel|all"
  echo -e "  ${BOLD}-k, --stop${RESET}          Stop all running services and free ports"
  echo -e "  ${BOLD}--stream-log <svc>${RESET}  Stream formatted color logs for: frontend|backend|python|tunnel"
  echo -e "  ${BOLD}-h, --help${RESET}          Show this help message"
  echo -e ""
  echo -e "Modifiers:"
  echo -e "  ${BOLD}--tunnel${RESET}            Ensure Azure Dev Tunnel is enabled (default: enabled)"
  echo -e "  ${BOLD}--no-tunnel${RESET}         Disable Azure Dev Tunnel (or set ENABLE_TUNNEL=false)"
  echo -e "  ${BOLD}--supabase${RESET}          Auto-run 'npx supabase start' if ports ${SUPABASE_API_PORT}/${SUPABASE_DB_PORT} are offline"
  echo -e "  ${BOLD}--reload${RESET}            Run Python RAG with uvicorn --reload instead of locked --workers 1"
  echo -e ""
  echo -e "Tmux Mode Shortcuts:"
  echo -e "  [Alt + Arrows]  Move focus between panes without tmux prefix"
  echo -e "  [Alt + z]       Zoom or restore active pane"
  echo -e "  [Ctrl + b d]    Detach from tmux session (services remain running)"
  echo -e ""
  echo -e "Interactive Controller Keybindings:"
  echo -e "  [f] Restart Frontend        [b] Restart Backend        [p] Restart Python RAG"
  echo -e "  [u] Restart Azure Tunnel    [a] Restart All Services   [k] Stop All Services"
  echo -e "  [c] Clear Logs              [t] Open Tmux Dashboard    [y] Copy Log to Clipboard"
  echo -e "  [o] Open Web App            [d] Open Python /health    [h] Help Legend"
  echo -e "  [q] Quit & Shutdown"
}

launch_tmux() {
  if ! command -v tmux >/dev/null 2>&1; then
    echo -e "${RED}[WARN] tmux is not installed on this system. Falling back to interactive controller.${RESET}"
    local fe_pid be_pid py_pid
    fe_pid=$(read_service_pid "${FRONTEND_PID_FILE}")
    be_pid=$(read_service_pid "${BACKEND_PID_FILE}")
    py_pid=$(read_service_pid "${PYTHON_PID_FILE}")
    if [ -z "$fe_pid" ] || ! is_pid_alive "$fe_pid" || [ -z "$be_pid" ] || ! is_pid_alive "$be_pid" || [ -z "$py_pid" ] || ! is_pid_alive "$py_pid"; then
      kill_existing_processes
      start_all_services
    fi
    sleep 1.5
    run_controller
    return
  fi

  touch "${FRONTEND_LOG}" "${BACKEND_LOG}" "${PYTHON_LOG}" "${TUNNEL_LOG}"
  local fe_pid be_pid py_pid tu_pid
  fe_pid=$(read_service_pid "${FRONTEND_PID_FILE}")
  be_pid=$(read_service_pid "${BACKEND_PID_FILE}")
  py_pid=$(read_service_pid "${PYTHON_PID_FILE}")
  tu_pid=$(read_service_pid "${TUNNEL_PID_FILE}")

  if [ -z "$fe_pid" ] || ! is_pid_alive "$fe_pid"; then start_frontend; fi
  if [ -z "$be_pid" ] || ! is_pid_alive "$be_pid"; then start_backend; fi
  if [ -z "$py_pid" ] || ! is_pid_alive "$py_pid"; then start_python; fi
  if [ "${ENABLE_TUNNEL}" = "true" ] || [ "${ENABLE_TUNNEL}" = "1" ]; then
    if [ -z "$tu_pid" ] || ! is_pid_alive "$tu_pid"; then start_tunnel; fi
  fi

  if tmux has-session -t "$SESSION" 2>/dev/null; then
    if [ -n "${TMUX:-}" ]; then
      echo -e "${GREEN}[OK] Already inside tmux. Switching to session '${SESSION}'...${RESET}"
      tmux switch-client -t "$SESSION" 2>/dev/null || true
      return
    else
      echo -e "${GREEN}[OK] Existing tmux session '${SESSION}' found. Attaching...${RESET}"
      echo -e "${DIM}(Press Ctrl+b d to detach without stopping services)${RESET}"
      tmux attach-session -t "$SESSION"
      echo -e "${GREEN}[OK] Detached from tmux session '${SESSION}'. Services remain running.${RESET}"
      return
    fi
  fi

  local term_cols term_lines
  term_cols=$(tput cols 2>/dev/null || echo 160)
  term_lines=$(tput lines 2>/dev/null || echo 44)
  if ! [[ "$term_cols" =~ ^[0-9]+$ ]] || [ "$term_cols" -lt 120 ]; then
    term_cols=160
  fi
  if ! [[ "$term_lines" =~ ^[0-9]+$ ]] || [ "$term_lines" -lt 32 ]; then
    term_lines=44
  fi

  local P_FE
  P_FE=$(tmux new-session -d -x "$term_cols" -y "$term_lines" -P -F "#{pane_id}" -s "$SESSION" -n "VectraForge" "bash '${ROOT_DIR}/start.sh' --stream-log frontend")

  tmux set-option -t "$SESSION" -g mouse on
  tmux set-option -t "$SESSION" -g history-limit 50000
  tmux set-option -t "$SESSION" -g set-clipboard on
  tmux set-option -t "$SESSION" pane-border-status top
  tmux set-option -t "$SESSION" pane-border-style "fg=colour238"
  tmux set-option -t "$SESSION" pane-active-border-style "fg=colour51,bold"
  tmux set-option -t "$SESSION" pane-border-format " #[bold]#{pane_title}#[default] "

  tmux set-option -t "$SESSION" status on
  tmux set-option -t "$SESSION" status-interval 2
  tmux set-option -t "$SESSION" status-style "bg=colour235,fg=colour252"
  tmux set-option -t "$SESSION" status-left "#[bold]#[fg=colour51] VectraForge #[default]| "
  tmux set-option -t "$SESSION" status-left-length 20
  tmux set-option -t "$SESSION" status-right "#[fg=colour244]%Y-%m-%d %H:%M:%S #[bold]#[fg=colour84]| Alt+Arrows: Move Pane | Alt+z: Zoom #[default]"
  tmux set-option -t "$SESSION" status-right-length 75

  tmux bind-key -n M-Left select-pane -L
  tmux bind-key -n M-Right select-pane -R
  tmux bind-key -n M-Up select-pane -U
  tmux bind-key -n M-Down select-pane -D
  tmux bind-key -n M-z resize-pane -Z

  if command -v wl-copy >/dev/null 2>&1; then
    tmux bind-key -T copy-mode C-c send-keys -X copy-pipe "wl-copy"
    tmux bind-key -T copy-mode-vi C-c send-keys -X copy-pipe "wl-copy"
    tmux bind-key -T copy-mode-vi MouseDragEnd1Pane send-keys -X copy-pipe "wl-copy"
  elif command -v xclip >/dev/null 2>&1; then
    tmux bind-key -T copy-mode C-c send-keys -X copy-pipe "xclip -selection clipboard -i"
    tmux bind-key -T copy-mode-vi C-c send-keys -X copy-pipe "xclip -selection clipboard -i"
    tmux bind-key -T copy-mode-vi MouseDragEnd1Pane send-keys -X copy-pipe "xclip -selection clipboard -i"
  elif command -v xsel >/dev/null 2>&1; then
    tmux bind-key -T copy-mode C-c send-keys -X copy-pipe "xsel -i -b"
    tmux bind-key -T copy-mode-vi C-c send-keys -X copy-pipe "xsel -i -b"
    tmux bind-key -T copy-mode-vi MouseDragEnd1Pane send-keys -X copy-pipe "xsel -i -b"
  fi

  local P_CTRL
  P_CTRL=$(tmux split-window -v -l 6 -P -F "#{pane_id}" -t "$P_FE" "bash '${ROOT_DIR}/start.sh' --tmux-controller")

  local P_BE
  P_BE=$(tmux split-window -h -l 50% -P -F "#{pane_id}" -t "$P_FE" "bash '${ROOT_DIR}/start.sh' --stream-log backend")

  local P_PY
  P_PY=$(tmux split-window -v -l 50% -P -F "#{pane_id}" -t "$P_FE" "bash '${ROOT_DIR}/start.sh' --stream-log python")

  local P_TU
  P_TU=$(tmux split-window -v -l 50% -P -F "#{pane_id}" -t "$P_BE" "bash '${ROOT_DIR}/start.sh' --stream-log tunnel")

  [ -n "$P_FE" ] && tmux select-pane -t "$P_FE" -T "[1] Frontend (Next.js :${FRONTEND_PORT})"
  [ -n "$P_BE" ] && tmux select-pane -t "$P_BE" -T "[2] Backend Gateway (Node :${BACKEND_PORT})"
  [ -n "$P_PY" ] && tmux select-pane -t "$P_PY" -T "[3] Python RAG Engine (:${RAG_PORT})"
  [ -n "$P_TU" ] && tmux select-pane -t "$P_TU" -T "[4] Azure Dev Tunnel (${DEVTUNNEL_NAME})"
  [ -n "$P_CTRL" ] && tmux select-pane -t "$P_CTRL" -T "[5] VectraForge Process Controller"
  [ -n "$P_CTRL" ] && tmux select-pane -t "$P_CTRL"

  if { [ ! -t 0 ] || [ "${TERM:-}" = "dumb" ] || [ -z "${TERM:-}" ]; } && [ -z "${TMUX:-}" ]; then
    echo -e "${GREEN}[OK] Created tmux session '${SESSION}' in background.${RESET}"
    echo -e "${DIM}Attach anytime in your terminal with: tmux attach-session -t ${SESSION}${RESET}"
    return
  fi

  if [ -n "${TMUX:-}" ]; then
    echo -e "${GREEN}[OK] Created tmux session '${SESSION}'.${RESET}"
    tmux switch-client -t "$SESSION" 2>/dev/null || {
      echo -e "${YELLOW}[WARN] Nested inside tmux. Switch with: tmux switch-client -t ${SESSION}${RESET}"
    }
  else
    echo -e "${GREEN}[OK] Attaching to tmux session '${SESSION}'...${RESET}"
    echo -e "${DIM}(Press Ctrl+b d to detach without stopping services)${RESET}"
    tmux attach-session -t "$SESSION"
    echo -e "${GREEN}[OK] Detached from tmux session '${SESSION}'. Services remain running.${RESET}"
  fi
}

stream_log() {
  local service=$1
  local target_log=""
  local title=""
  case "$service" in
    "frontend") target_log="${FRONTEND_LOG}"; title="Next.js Frontend (Port ${FRONTEND_PORT})" ;;
    "backend") target_log="${BACKEND_LOG}"; title="Node.js Gateway (Port ${BACKEND_PORT})" ;;
    "python") target_log="${PYTHON_LOG}"; title="Python RAG Service (Port ${RAG_PORT})" ;;
    "tunnel") target_log="${TUNNEL_LOG}"; title="Azure Dev Tunnel (${DEVTUNNEL_NAME})" ;;
    *) echo "Unknown service: $service"; exit 1 ;;
  esac

  touch "$target_log"
  echo -e "${BOLD}${CYAN}[LOG] Streaming ${title}...${RESET} ${DIM}[Timezone: ${TZ:-$(date +%Z)}]${RESET}"
  echo -e "${DIM}[File: ${target_log} | Alt+z: Zoom | Alt+Arrows: Navigate]${RESET}\n"

  while true; do
    tail -n 60 -F "$target_log" 2>/dev/null | colorize_logs
    sleep 0.5
  done
}

tail_pid=""

stop_tail() {
  if [ -n "$tail_pid" ] && is_pid_alive "$tail_pid"; then
    kill "$tail_pid" 2>/dev/null || true
    tail_pid=""
  fi
}

colorize_logs() {
  sed -u \
    -e 's/\(\[[0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}[ T][0-9]\{2\}:[0-9]\{2\}:[0-9]\{2\}\(\.[0-9]\{3\}\)\?[^]]*\]\)/\x1b[36m\x1b[2m\1\x1b[0m/g' \
    -e 's/\([0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}[ T][0-9]\{2\}:[0-9]\{2\}:[0-9]\{2\}\)/\x1b[36m\x1b[2m\1\x1b[0m/g' \
    -e 's/\(Next\.js[^\x1b]*\)/\x1b[36m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(Compiled[^\x1b]*\)/\x1b[32m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(Compiling[^\x1b]*\)/\x1b[33m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(Failed to compile[^\x1b]*\)/\x1b[31m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(Ready in [0-9]\+ms\)/\x1b[32m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(INFO:\?[[:space:]]\+\)/\x1b[32m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(\[INFO\]\)/\x1b[32m\x1b[1m[INFO]\x1b[0m/g' \
    -e 's/\(WARNING:\?[[:space:]]\+\)/\x1b[33m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(\[WARNING\]\)/\x1b[33m\x1b[1m[WARNING]\x1b[0m/g' \
    -e 's/\(WARN:\?[[:space:]]\+\)/\x1b[33m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(\[WARN\]\)/\x1b[33m\x1b[1m[WARN]\x1b[0m/g' \
    -e 's/\(ERROR:\?[[:space:]]\+\)/\x1b[31m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(\[ERROR\]\)/\x1b[31m\x1b[1m[ERROR]\x1b[0m/g' \
    -e 's/\(CRITICAL:\?[[:space:]]\+\)/\x1b[35m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(DEBUG:\?[[:space:]]\+\)/\x1b[34m\1\x1b[0m/g' \
    -e 's/\(\[HTTP\]\)/\x1b[34m\x1b[1m[HTTP]\x1b[0m/g' \
    -e 's/\(\[SYSTEM\]\)/\x1b[35m\x1b[1m[SYSTEM]\x1b[0m/g' \
    -e 's/\([[:space:]]GET[[:space:]]\)/ \x1b[36m\x1b[1mGET\x1b[0m /g' \
    -e 's/\([[:space:]]POST[[:space:]]\)/ \x1b[35m\x1b[1mPOST\x1b[0m /g' \
    -e 's/\([[:space:]]PUT[[:space:]]\)/ \x1b[34m\x1b[1mPUT\x1b[0m /g' \
    -e 's/\([[:space:]]DELETE[[:space:]]\)/ \x1b[31m\x1b[1mDELETE\x1b[0m /g' \
    -e 's/\("GET[^"]*"\)/\x1b[36m\1\x1b[0m/g' \
    -e 's/\("POST[^"]*"\)/\x1b[35m\1\x1b[0m/g' \
    -e 's/\( 200 OK\| 200 \| 201 \| 304 \)/\x1b[32m\1\x1b[0m/g' \
    -e 's/\( 401 \| 403 \| 404 \| 400 \| 422 \)/\x1b[33m\1\x1b[0m/g' \
    -e 's/\( 500 \| 502 \| 503 \)/\x1b[31m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(in [0-9]\+ms\)/\x1b[36m\1\x1b[0m/g'
}

run_tmux_controller() {
  trap cleanup_and_exit SIGINT SIGTERM
  trap restore_terminal EXIT

  local last_msg=""

  while true; do
    local fe_st be_st py_st tu_st
    fe_st=$(check_port "${FRONTEND_PORT}")
    be_st=$(check_port "${BACKEND_PORT}")
    py_st=$(check_port "${RAG_PORT}")
    tu_st=$(get_tunnel_badge)

    local fe_badge="${RED}[${FRONTEND_PORT} OFF]${RESET}"
    local be_badge="${RED}[${BACKEND_PORT} OFF]${RESET}"
    local py_badge="${RED}[${RAG_PORT} OFF]${RESET}"
    local tu_badge="${DIM}[TUNNEL OFF]${RESET}"

    [ "$fe_st" == "ONLINE" ] && fe_badge="${GREEN}[${FRONTEND_PORT} OK]${RESET}"
    [ "$be_st" == "ONLINE" ] && be_badge="${GREEN}[${BACKEND_PORT} OK]${RESET}"
    [ "$py_st" == "ONLINE" ] && py_badge="${GREEN}[${RAG_PORT} OK]${RESET}"
    [[ "$tu_st" == *"ONLINE"* ]] && tu_badge="${GREEN}[TUNNEL OK]${RESET}"

    printf "\033[H\033[J"
    echo -e "${BOLD}${CYAN}VECTRAFORGE CONTROLLER${RESET} | FE: ${fe_badge} | BE: ${be_badge} | PY: ${py_badge} | ${tu_badge} | ${DIM}Alt+Arrows: Move | Alt+z: Zoom${RESET}"
    echo -e " ${BOLD}Hotkeys:${RESET} [${BOLD}f${RESET}] Restart FE   [${BOLD}b${RESET}] Restart BE   [${BOLD}p${RESET}] Restart Python   [${BOLD}u${RESET}] Restart Tunnel   [${BOLD}a${RESET}] Restart All"
    echo -e "          [${BOLD}c${RESET}] Clear Logs    [${BOLD}o${RESET}] Open App UI  [${BOLD}d${RESET}] Open /health     [${BOLD}k${RESET}] Stop All         [${BOLD}q${RESET}] Shutdown & Exit"
    if [ -n "$last_msg" ]; then
      echo -e " ${last_msg}"
    else
      echo -e " ${DIM}Ready. Press a hotkey above to manage services.${RESET}"
    fi

    local cmd=""
    read -s -n 1 -t 2 cmd 2>/dev/null || cmd=""

    if [ "$cmd" == $'\x1b' ]; then
      read -s -n 2 -t 0.05 extra 2>/dev/null || true
      cmd=""
    fi

    if [ -n "$cmd" ]; then
      case "$cmd" in
        "f"|"F")
          stop_service "frontend"
          start_frontend
          last_msg="${GREEN}[OK] Restarted Frontend (Next.js)${RESET}"
          ;;
        "b"|"B")
          stop_service "backend"
          start_backend
          last_msg="${GREEN}[OK] Restarted Backend Gateway (Node.js)${RESET}"
          ;;
        "p"|"P")
          stop_service "python"
          start_python
          last_msg="${GREEN}[OK] Restarted Python RAG Service${RESET}"
          ;;
        "u"|"U")
          stop_service "tunnel"
          start_tunnel
          last_msg="${GREEN}[OK] Triggered Azure Dev Tunnel${RESET}"
          ;;
        "a"|"A")
          stop_service "all"
          start_all_services
          last_msg="${GREEN}[OK] Restarted Core Services${RESET}"
          ;;
        "c"|"C")
          clear_logs
          last_msg="${GREEN}[OK] All log files truncated successfully.${RESET}"
          ;;
        "o"|"O")
          open_url "http://localhost:${FRONTEND_PORT}" "Frontend App"
          last_msg="${CYAN}[WEB] Opening Frontend in browser...${RESET}"
          ;;
        "d"|"D")
          open_url "http://${RAG_HOST}:${RAG_PORT}/health" "Python RAG Health"
          last_msg="${CYAN}[WEB] Opening Python /health in browser...${RESET}"
          ;;
        "k"|"K")
          stop_service "all"
          last_msg="${YELLOW}[WARN] Stopped all background services${RESET}"
          ;;
        "q"|"Q")
          cleanup_and_exit
          ;;
      esac
    fi
  done
}

active_view="status"
first_draw=true
last_action_msg=""

show_header() {
  render_status_buffer
}

render_status_buffer() {
  local fe_st be_st py_st
  fe_st=$(check_port "${FRONTEND_PORT}")
  be_st=$(check_port "${BACKEND_PORT}")
  py_st=$(check_port "${RAG_PORT}")

  local tu_badge supa_badge
  tu_badge=$(get_tunnel_badge)
  supa_badge=$(get_supabase_badge)

  local buf=""
  buf+="${BOLD}${CYAN}VECTRAFORGE MULTI-SERVICE CONTROLLER${RESET}${CLEAR_LINE}\n"
  buf+=" ${BOLD}1. Frontend (Next.js)${RESET}     : http://localhost:${FRONTEND_PORT} | Status: $(get_status_badge "$fe_st" "${FRONTEND_PID_FILE}" "${FRONTEND_LOG}")${CLEAR_LINE}\n"
  buf+=" ${BOLD}2. Backend Gateway (Node)${RESET} : http://localhost:${BACKEND_PORT} | Status: $(get_status_badge "$be_st" "${BACKEND_PID_FILE}" "${BACKEND_LOG}")${CLEAR_LINE}\n"
  buf+=" ${BOLD}3. RAG Engine (Python)${RESET}    : http://${RAG_HOST}:${RAG_PORT} | Status: $(get_status_badge "$py_st" "${PYTHON_PID_FILE}" "${PYTHON_LOG}")${CLEAR_LINE}\n"
  buf+=" ${BOLD}4. Azure Dev Tunnel${RESET}       : ${DEVTUNNEL_NAME} | Status: ${tu_badge}${CLEAR_LINE}\n"
  buf+=" ${BOLD}5. Local Supabase${RESET}         : Ports ${SUPABASE_API_PORT}/${SUPABASE_DB_PORT} | Status: ${supa_badge}${CLEAR_LINE}\n"
  buf+=" ${BOLD}Views:${RESET}   [1] FE Logs  [2] BE Logs  [3] Python Logs  [4] Tunnel  [5] Combined  [s] Status${CLEAR_LINE}\n"
  buf+=" ${BOLD}Actions:${RESET} [f] Rest FE  [b] Rest BE  [p] Rest Python  [u] Tunnel  [a] Rest All  [t] Tmux${CLEAR_LINE}\n"
  buf+=" ${BOLD}Utils:${RESET}   [c] Clear    [y] Copy     [o] Open Web App [d] /health [k] Stop All  [h] Help  [q] Quit${CLEAR_LINE}\n"

  if [ -n "$last_action_msg" ]; then
    buf+=" ${last_action_msg}${CLEAR_LINE}\n"
  else
    buf+="${CLEAR_LINE}\n"
  fi

  printf "%b" "$buf"
}

render_view() {
  stop_tail
  if [ "$first_draw" = true ]; then
    printf "${CLEAR_SCREEN}${HIDE_CURSOR}"
    first_draw=false
  fi

  if [ "$active_view" == "status" ]; then
    printf "\033[H%b\033[J" "$(render_status_buffer)"
    return
  fi

  printf "${HOME_CURSOR}${HIDE_CURSOR}"
  show_header

  case "$active_view" in
    "frontend")
      echo -e "${BOLD}${CYAN}[LIVE LOGS: FRONTEND] (Press 's' for Status, 'q' to Quit)${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${FRONTEND_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "backend")
      echo -e "${BOLD}${GREEN}[LIVE LOGS: BACKEND NODE (${TZ:-$(date +%Z)})] (Press 's' for Status, 'q' to Quit)${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${BACKEND_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "python")
      echo -e "${BOLD}${MAGENTA}[LIVE LOGS: PYTHON RAG (${TZ:-$(date +%Z)})] (Press 's' for Status, 'q' to Quit)${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${PYTHON_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "tunnel")
      echo -e "${BOLD}${YELLOW}[LIVE LOGS: AZURE DEV TUNNEL (${TZ:-$(date +%Z)})] (Press 's' for Status, 'q' to Quit)${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${TUNNEL_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "combined")
      echo -e "${BOLD}${YELLOW}[LIVE COMBINED LOGS (${TZ:-$(date +%Z)})] (Press 's' for Status, 'q' to Quit)${RESET}${CLEAR_LINE}"
      tail -n 15 -F "${FRONTEND_LOG}" "${BACKEND_LOG}" "${PYTHON_LOG}" "${TUNNEL_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "help")
      echo -e "${BOLD}${CYAN}[CONTROL KEYBOARD SHORTCUTS HELP]${RESET}${CLEAR_LINE}"
      echo -e "   ${BOLD}1${RESET} : Stream Frontend Logs        ${BOLD}f${RESET} : Restart Frontend${CLEAR_LINE}"
      echo -e "   ${BOLD}2${RESET} : Stream Backend Logs         ${BOLD}b${RESET} : Restart Backend${CLEAR_LINE}"
      echo -e "   ${BOLD}3${RESET} : Stream Python RAG Logs      ${BOLD}p${RESET} : Restart Python RAG${CLEAR_LINE}"
      echo -e "   ${BOLD}4${RESET} : Stream Azure Tunnel Logs    ${BOLD}u${RESET} : Restart Azure Tunnel${CLEAR_LINE}"
      echo -e "   ${BOLD}5${RESET} : Stream Combined Logs        ${BOLD}a${RESET} : Restart All Services${CLEAR_LINE}"
      echo -e "   ${BOLD}s${RESET} : View Service Status         ${BOLD}k${RESET} : Stop All Services${CLEAR_LINE}"
      echo -e "   ${BOLD}t${RESET} : Open Tmux Split Dashboard   ${BOLD}c${RESET} : Truncate / Clear Logs${CLEAR_LINE}"
      echo -e "   ${BOLD}y${RESET} : Copy Active Log to Clipboard ${BOLD}o${RESET} : Open App (localhost:${FRONTEND_PORT})${CLEAR_LINE}"
      echo -e "   ${BOLD}d${RESET} : Open Python /health JSON    ${BOLD}q${RESET} : Shutdown & Quit${CLEAR_LINE}"
      echo -e ""
      echo -e "  * Note: Python RAG internal routes require X-Internal-Service-Key; /health is unauthenticated.${CLEAR_LINE}"
      echo -e "  * Press 's' to return to Status view.${CLEAR_LINE}"
      ;;
    *)
      echo -e "${BOLD}${GREEN}All services managed automatically in background.${RESET}${CLEAR_LINE}"
      echo -e "${DIM}Logs directory: ${LOG_DIR}${RESET}${CLEAR_LINE}"
      echo -e "\nPress control key [1-5, s, t, f, b, p, a, c, o, d, k, q, h]...${CLEAR_LINE}"
      ;;
  esac
}

run_controller() {
  trap cleanup_and_exit SIGINT SIGTERM
  trap restore_terminal EXIT

  render_view

  while true; do
    local cmd=""
    read -s -n 1 -t 2 cmd 2>/dev/null || cmd=""

    if [ "$cmd" == $'\x1b' ]; then
      read -s -n 2 -t 0.05 extra 2>/dev/null || true
      cmd=""
    fi

    if [ -n "$cmd" ]; then
      case "$cmd" in
        "1") active_view="frontend"; render_view ;;
        "2") active_view="backend"; render_view ;;
        "3") active_view="python"; render_view ;;
        "4") active_view="tunnel"; render_view ;;
        "5") active_view="combined"; render_view ;;
        "s"|"S") active_view="status"; render_view ;;
        "t"|"T") launch_tmux ;;
        "c"|"C") clear_logs; render_view ;;
        "y"|"Y") copy_active_log_to_clipboard; render_view ;;
        "o"|"O") open_url "http://localhost:${FRONTEND_PORT}" "Frontend App"; render_view ;;
        "d"|"D") open_url "http://${RAG_HOST}:${RAG_PORT}/health" "Python RAG Health"; render_view ;;
        "h"|"H"|"?") active_view="help"; render_view ;;
        "k"|"K")
          stop_service "all"
          render_view
          ;;
        "f"|"F")
          stop_service "frontend"
          start_frontend
          last_action_msg="${GREEN}[OK] Restarted Frontend (Next.js)${RESET}"
          sleep 1
          render_view
          ;;
        "b"|"B")
          stop_service "backend"
          start_backend
          last_action_msg="${GREEN}[OK] Restarted Backend Gateway (Node.js)${RESET}"
          sleep 1
          render_view
          ;;
        "p"|"P")
          stop_service "python"
          start_python
          last_action_msg="${GREEN}[OK] Restarted Python RAG Service${RESET}"
          sleep 1
          render_view
          ;;
        "u"|"U")
          stop_service "tunnel"
          start_tunnel
          last_action_msg="${GREEN}[OK] Triggered Azure Dev Tunnel${RESET}"
          sleep 1
          render_view
          ;;
        "a"|"A")
          stop_service "all"
          start_all_services
          last_action_msg="${GREEN}[OK] Restarted Core Services${RESET}"
          sleep 1
          render_view
          ;;
        "q"|"Q")
          cleanup_and_exit
          ;;
      esac
    else
      if [ "$active_view" == "status" ]; then
        printf "\033[H%b\033[J" "$(render_status_buffer)"
      fi
    fi
  done
}

cleanup_and_exit() {
  stop_tail
  restore_terminal
  echo -e "\n${YELLOW}[WARN] Stopping all services...${RESET}"
  stop_all_services

  if [ -n "${TMUX:-}" ]; then
    local current_session
    current_session=$(tmux display-message -p '#S' 2>/dev/null || true)
    if [ "$current_session" == "$SESSION" ]; then
      echo -e "${GREEN}[OK] Closing tmux session '${SESSION}'...${RESET}"
      tmux kill-session -t "$SESSION" 2>/dev/null || true
    fi
  fi

  echo -e "${GREEN}[OK] All services stopped cleanly.${RESET}"
  exit 0
}

handle_restart_command() {
  local target="${1:-all}"
  case "$target" in
    frontend|fe)
      stop_service "frontend"
      start_frontend
      echo -e "${GREEN}[OK] Restarted Frontend (Next.js)${RESET}"
      ;;
    backend|be)
      stop_service "backend"
      start_backend
      echo -e "${GREEN}[OK] Restarted Backend Gateway (Node.js)${RESET}"
      ;;
    python|py|rag)
      stop_service "python"
      start_python
      echo -e "${GREEN}[OK] Restarted Python RAG Service${RESET}"
      ;;
    tunnel|tun)
      stop_service "tunnel"
      start_tunnel
      echo -e "${GREEN}[OK] Triggered Azure Dev Tunnel${RESET}"
      ;;
    all|*)
      kill_existing_processes
      start_all_services
      wait_for_services_ready 20
      echo -e "${GREEN}[OK] Restarted Services${RESET}"
      ;;
  esac
}

# Parse global modifiers while preserving positional command & target
COMMAND=""
COMMAND_ARG=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --tunnel)
      ENABLE_TUNNEL="true"
      shift
      ;;
    --no-tunnel)
      ENABLE_TUNNEL="false"
      shift
      ;;
    --supabase)
      START_SUPABASE="true"
      shift
      ;;
    --reload)
      UVICORN_RELOAD="1"
      shift
      ;;
    -r|--restart|-restart|restart|--stream-log)
      if [ -z "$COMMAND" ]; then
        COMMAND="$1"
        COMMAND_ARG="${2:-}"
        if [ -n "${2:-}" ]; then
          shift 2
        else
          shift
        fi
      else
        shift
      fi
      ;;
    *)
      if [ -z "$COMMAND" ]; then
        COMMAND="$1"
      elif [ -z "$COMMAND_ARG" ]; then
        COMMAND_ARG="$1"
      fi
      shift
      ;;
  esac
done

case "${COMMAND:-}" in
  -h|--help|-help|help)
    show_usage
    exit 0
    ;;
  -s|--status|-status|status)
    print_cli_status
    exit 0
    ;;
  --health|health)
    print_health_report
    exit $?
    ;;
  -k|--stop|-stop|stop|kill)
    echo -e "${YELLOW}[WARN] Stopping all running services...${RESET}"
    stop_all_services
    echo -e "${GREEN}[OK] All services stopped cleanly.${RESET}"
    exit 0
    ;;
  -r|--restart|-restart|restart)
    validate_environment
    handle_restart_command "${COMMAND_ARG:-all}"
    exit 0
    ;;
  -t|--tmux|-tmux|tmux)
    validate_environment
    launch_tmux
    exit 0
    ;;
  --tmux-controller)
    run_tmux_controller
    exit 0
    ;;
  --stream-log)
    stream_log "${COMMAND_ARG:-frontend}"
    exit 0
    ;;
  -c|--controller|-controller|controller|-i|--interactive|-interactive|interactive)
    validate_environment
    fe_pid=$(read_service_pid "${FRONTEND_PID_FILE}")
    be_pid=$(read_service_pid "${BACKEND_PID_FILE}")
    py_pid=$(read_service_pid "${PYTHON_PID_FILE}")
    tu_pid=$(read_service_pid "${TUNNEL_PID_FILE}")
    if [ -z "$fe_pid" ] || ! is_pid_alive "$fe_pid" || [ -z "$be_pid" ] || ! is_pid_alive "$be_pid" || [ -z "$py_pid" ] || ! is_pid_alive "$py_pid"; then
      kill_existing_processes
      start_all_services
      wait_for_services_ready 20
    elif [ "${ENABLE_TUNNEL}" = "true" ] || [ "${ENABLE_TUNNEL}" = "1" ]; then
      if [ -z "$tu_pid" ] || ! is_pid_alive "$tu_pid"; then
        start_tunnel
      fi
    fi
    run_controller
    exit 0
    ;;
  "")
    validate_environment
    kill_existing_processes
    start_all_services
    wait_for_services_ready 20
    echo -e ""
    print_cli_status
    echo -e "\n${GREEN}[OK] VectraForge core services started in background.${RESET}"
    echo -e "${DIM}  - View live status  : ./start.sh --status${RESET}"
    echo -e "${DIM}  - Probe /health     : ./start.sh --health${RESET}"
    echo -e "${DIM}  - Stream logs       : tail -f ${LOG_DIR}/*.log${RESET}"
    echo -e "${DIM}  - Service manager   : ./start.sh --controller${RESET}"
    echo -e "${DIM}  - Tmux dashboard    : ./start.sh --tmux${RESET}"
    echo -e "${DIM}  - Stop all services : ./start.sh --stop${RESET}\n"
    exit 0
    ;;
  *)
    echo -e "${RED}[FAIL] Unknown option: ${COMMAND}${RESET}"
    show_usage
    exit 1
    ;;
esac
