#!/usr/bin/env bash

# VectraForge Multi-Service Unified Controller & Process Manager
# Manages Frontend (Next.js), Backend (Node.js), and Python RAG Service (FastAPI)

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "${ROOT_DIR}/.env" ]; then
  set -a
  # shellcheck source=/dev/null
  source "${ROOT_DIR}/.env" 2>/dev/null || true
  set +a
fi

# Ensure local timezone is configured for all child processes and logs
if [ -z "${TZ:-}" ]; then
  DETECTED_TZ=$(timedatectl show -p Timezone --value 2>/dev/null || readlink /etc/localtime 2>/dev/null | sed 's#.*/zoneinfo/##' || cat /etc/timezone 2>/dev/null || true)
  if [ -n "$DETECTED_TZ" ]; then
    export TZ="$DETECTED_TZ"
  else
    export TZ="Asia/Manila"
  fi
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

# ANSI Colors & Style Tokens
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

# Terminal Restoration Handler
restore_terminal() {
  printf "${SHOW_CURSOR}" 2>/dev/null || true
  stty echo 2>/dev/null || true
}

# Pre-flight Requirements & Environment Verification
validate_environment() {
  local errors=0

  echo -e "${CYAN}[i] Checking environment requirements...${RESET}"

  if ! command -v node >/dev/null 2>&1; then
    echo -e "${RED}[FAIL] Error: Node.js is not installed or not in PATH.${RESET}"
    errors=$((errors + 1))
  fi

  if ! command -v npm >/dev/null 2>&1; then
    echo -e "${RED}[FAIL] Error: npm is not installed or not in PATH.${RESET}"
    errors=$((errors + 1))
  fi

  if [ ! -d "${ROOT_DIR}/frontend" ]; then
    echo -e "${RED}[FAIL] Error: Directory 'frontend' not found in ${ROOT_DIR}.${RESET}"
    errors=$((errors + 1))
  elif [ ! -f "${ROOT_DIR}/frontend/package.json" ]; then
    echo -e "${RED}[FAIL] Error: 'frontend/package.json' missing.${RESET}"
    errors=$((errors + 1))
  fi

  if [ ! -d "${ROOT_DIR}/backend-node" ]; then
    echo -e "${RED}[FAIL] Error: Directory 'backend-node' not found in ${ROOT_DIR}.${RESET}"
    errors=$((errors + 1))
  elif [ ! -f "${ROOT_DIR}/backend-node/package.json" ]; then
    echo -e "${RED}[FAIL] Error: 'backend-node/package.json' missing.${RESET}"
    errors=$((errors + 1))
  fi

  if [ ! -d "${ROOT_DIR}/service-rag-python" ]; then
    echo -e "${RED}[FAIL] Error: Directory 'service-rag-python' not found in ${ROOT_DIR}.${RESET}"
    errors=$((errors + 1))
  else
    if [ ! -d "${ROOT_DIR}/service-rag-python/.venv" ] && [ ! -d "${ROOT_DIR}/service-rag-python/venv" ]; then
      echo -e "${YELLOW}[WARN] Warning: Virtualenv (.venv or venv) missing in 'service-rag-python'.${RESET}"
      echo -e "${YELLOW}    Please run: cd service-rag-python && python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt${RESET}"
    fi
  fi

  if [ $errors -gt 0 ]; then
    echo -e "${RED}[FAIL] Pre-flight checks failed with ${errors} error(s). Aborting.${RESET}"
    exit 1
  fi

  echo -e "${GREEN}[OK] Pre-flight checks passed.${RESET}"
}

# PID Helper Functions (Persistent across subshells and tmux panes)
read_service_pid() {
  local pid_file=$1
  if [ -f "$pid_file" ]; then
    cat "$pid_file" 2>/dev/null || true
  fi
}

is_pid_alive() {
  local pid=$1
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  return 1
}

# Port Checking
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

# Safe Port & Process Release
free_port_if_needed() {
  local port=$1
  local name=$2
  local attempts=0

  while [ $attempts -lt 5 ]; do
    if ! check_port_raw "$port"; then
      break
    fi

    # Strategy 1: lsof
    if command -v lsof >/dev/null 2>&1; then
      local pids
      pids=$(lsof -t -i:"${port}" 2>/dev/null || true)
      for pid in $pids; do
        if [ -n "$pid" ] && is_pid_alive "$pid"; then
          kill -9 "$pid" 2>/dev/null || true
        fi
      done
    fi

    # Strategy 2: fuser
    if command -v fuser >/dev/null 2>&1; then
      fuser -k -9 "${port}/tcp" >/dev/null 2>&1 || true
    fi

    # Strategy 3: ss / socket statistics
    if command -v ss >/dev/null 2>&1; then
      local ss_pids
      ss_pids=$(ss -tulpn 2>/dev/null | grep -E "(:${port}\b)" | grep -o -E "pid=[0-9]+" | cut -d= -f2 || true)
      for pid in $ss_pids; do
        if [ -n "$pid" ] && is_pid_alive "$pid"; then
          kill -9 "$pid" 2>/dev/null || true
        fi
      done
    fi

    sleep 0.3
    attempts=$((attempts + 1))
  done
}

kill_existing_processes() {
  echo -e "${CYAN}[+] Stopping any stray or existing service instances...${RESET}"

  # Terminate processes by recorded PID files first
  for pid_file in "${FRONTEND_PID_FILE}" "${BACKEND_PID_FILE}" "${PYTHON_PID_FILE}" "${TUNNEL_PID_FILE}"; do
    local pid
    pid=$(read_service_pid "$pid_file")
    if [ -n "$pid" ] && is_pid_alive "$pid"; then
      kill -TERM "$pid" 2>/dev/null || true
      sleep 0.2
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$pid_file"
  done

  # Terminate stray dev processes matching command patterns
  pkill -9 -f "next dev" 2>/dev/null || true
  pkill -9 -f "nodemon index.js" 2>/dev/null || true
  pkill -9 -f "uvicorn.*8000" 2>/dev/null || true
  pkill -9 -f "uvicorn main:app" 2>/dev/null || true
  pkill -9 -f "devtunnel host" 2>/dev/null || true
  pkill -9 -f "start-azure-tunnel.sh" 2>/dev/null || true

  # Release ports cleanly
  free_port_if_needed 3000 "Frontend"
  free_port_if_needed 4000 "Backend Node"
  free_port_if_needed 8000 "Python RAG"
}

# Log Rotation Safeguard (Prune oldest lines if log exceeds 25MB)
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

# Service Launchers
start_frontend() {
  free_port_if_needed 3000 "Frontend"
  rotate_log_if_large "${FRONTEND_LOG}"
  echo -e "${CYAN}[+] Starting Frontend (Next.js)...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Frontend (Next.js)" >> "${FRONTEND_LOG}"
  setsid bash -c "
    echo \$\$ > '${FRONTEND_PID_FILE}'
    cd '${ROOT_DIR}/frontend' || exit 1
    export TZ='${TZ}'
    export FORCE_COLOR=1
    export COLORTERM=truecolor
    export NEXT_TELEMETRY_DISABLED=1
    exec npm run dev
  " </dev/null >> "${FRONTEND_LOG}" 2>&1 &
}

start_backend() {
  free_port_if_needed 4000 "Backend"
  rotate_log_if_large "${BACKEND_LOG}"
  echo -e "${GREEN}[+] Starting Backend (Node.js Express)...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Backend (Node.js Express)" >> "${BACKEND_LOG}"
  setsid bash -c "
    echo \$\$ > '${BACKEND_PID_FILE}'
    cd '${ROOT_DIR}/backend-node' || exit 1
    export TZ='${TZ}'
    export FORCE_COLOR=1
    export COLORTERM=truecolor
    exec npm run dev
  " </dev/null >> "${BACKEND_LOG}" 2>&1 &
}

start_python() {
  free_port_if_needed 8000 "Python RAG"
  rotate_log_if_large "${PYTHON_LOG}"
  echo -e "${MAGENTA}[+] Starting RAG Service (Python FastAPI/Uvicorn)...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Python RAG (FastAPI/Uvicorn)" >> "${PYTHON_LOG}"
  setsid bash -c "
    echo \$\$ > '${PYTHON_PID_FILE}'
    cd '${ROOT_DIR}/service-rag-python' || exit 1
    export TZ='${TZ}'
    if [ -d '.venv' ]; then
      source .venv/bin/activate
    elif [ -d 'venv' ]; then
      source venv/bin/activate
    fi

    export PYTHONUNBUFFERED=1
    export FORCE_COLOR=1
    export CLICOLOR_FORCE=1
    export PYTHONIOENCODING=utf-8
    export TQDM_DISABLE=1
    export HF_HUB_DISABLE_PROGRESS_BARS=1

    if [ -f '.venv/bin/uvicorn' ]; then
      exec .venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000 --reload --use-colors
    elif [ -f 'venv/bin/uvicorn' ]; then
      exec venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000 --reload --use-colors
    elif command -v uvicorn >/dev/null 2>&1; then
      exec uvicorn main:app --host 127.0.0.1 --port 8000 --reload --use-colors
    else
      echo 'Error: uvicorn executable not found in PATH or virtualenv!'
      exit 1
    fi
  " </dev/null >> "${PYTHON_LOG}" 2>&1 &
}

start_tunnel() {
  rotate_log_if_large "${TUNNEL_LOG}"
  echo -e "${YELLOW}[+] Starting Azure Dev Tunnel (${DEVTUNNEL_NAME})...${RESET}"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SYSTEM] Starting Azure Dev Tunnel (${DEVTUNNEL_NAME})" >> "${TUNNEL_LOG}"
  setsid bash -c "
    echo \$\$ > '${TUNNEL_PID_FILE}'
    export TZ='${TZ}'
    exec '${ROOT_DIR}/scripts/start-azure-tunnel.sh'
  " </dev/null >> "${TUNNEL_LOG}" 2>&1 &
}

start_all_services() {
  start_frontend
  start_backend
  start_python
  start_tunnel
}

# Service Stoppers
stop_service() {
  local target=$1
  case "$target" in
    "frontend")
      local pid
      pid=$(read_service_pid "${FRONTEND_PID_FILE}")
      if [ -n "$pid" ] && is_pid_alive "$pid"; then
        kill -TERM "$pid" 2>/dev/null || true
        kill -- "-$pid" 2>/dev/null || true
      fi
      pkill -9 -f "next dev" 2>/dev/null || true
      rm -f "${FRONTEND_PID_FILE}"
      free_port_if_needed 3000 "Frontend"
      last_action_msg="${YELLOW}[!] Stopped Frontend (Next.js)${RESET}"
      ;;
    "backend")
      local pid
      pid=$(read_service_pid "${BACKEND_PID_FILE}")
      if [ -n "$pid" ] && is_pid_alive "$pid"; then
        kill -TERM "$pid" 2>/dev/null || true
        kill -- "-$pid" 2>/dev/null || true
      fi
      pkill -9 -f "nodemon index.js" 2>/dev/null || true
      rm -f "${BACKEND_PID_FILE}"
      free_port_if_needed 4000 "Backend"
      last_action_msg="${YELLOW}[!] Stopped Backend Node.js${RESET}"
      ;;
    "python")
      local pid
      pid=$(read_service_pid "${PYTHON_PID_FILE}")
      if [ -n "$pid" ] && is_pid_alive "$pid"; then
        kill -TERM "$pid" 2>/dev/null || true
        kill -- "-$pid" 2>/dev/null || true
      fi
      pkill -9 -f "uvicorn.*8000" 2>/dev/null || true
      pkill -9 -f "uvicorn main:app" 2>/dev/null || true
      rm -f "${PYTHON_PID_FILE}"
      free_port_if_needed 8000 "Python RAG"
      last_action_msg="${YELLOW}[!] Stopped Python RAG Service${RESET}"
      ;;
    "tunnel")
      local pid
      pid=$(read_service_pid "${TUNNEL_PID_FILE}")
      if [ -n "$pid" ] && is_pid_alive "$pid"; then
        kill -TERM "$pid" 2>/dev/null || true
        kill -- "-$pid" 2>/dev/null || true
      fi
      pkill -9 -f "devtunnel host" 2>/dev/null || true
      pkill -9 -f "start-azure-tunnel.sh" 2>/dev/null || true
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

# Status Badges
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
  if [ -z "$pid" ]; then
    pid=$(pgrep -f "devtunnel host" | head -n 1)
  fi

  if [ -n "$pid" ] && is_pid_alive "$pid"; then
    echo -e "${GREEN}[ONLINE] ${DIM}(${DEVTUNNEL_NAME}, PID ${pid})${RESET}"
  else
    echo -e "${DIM}[STOPPED]${RESET}"
  fi
}

# Utility Actions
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
      last_action_msg="${GREEN}[OK] Copied last 100 log lines to system clipboard (Wayland)!${RESET}"
    elif command -v xclip >/dev/null 2>&1; then
      tail -n 100 "$target_log" | xclip -selection clipboard -i 2>/dev/null || true
      last_action_msg="${GREEN}[OK] Copied last 100 log lines to system clipboard (X11)!${RESET}"
    elif command -v xsel >/dev/null 2>&1; then
      tail -n 100 "$target_log" | xsel -i -b 2>/dev/null || true
      last_action_msg="${GREEN}[OK] Copied last 100 log lines to system clipboard!${RESET}"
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

# Non-interactive CLI Status Output
print_cli_status() {
  local fe_st
  local be_st
  local py_st
  fe_st=$(check_port 3000)
  be_st=$(check_port 4000)
  py_st=$(check_port 8000)

  local fe_pid
  local be_pid
  local py_pid
  fe_pid=$(read_service_pid "${FRONTEND_PID_FILE}")
  be_pid=$(read_service_pid "${BACKEND_PID_FILE}")
  py_pid=$(read_service_pid "${PYTHON_PID_FILE}")

  echo -e "${BOLD}VectraForge Service Status:${RESET}"
  echo -e "  Frontend (Next.js)    : Port 3000 | PID: ${fe_pid:-OFF} | Status: $(get_status_badge "$fe_st" "${FRONTEND_PID_FILE}" "${FRONTEND_LOG}")"
  echo -e "  Backend (Node Express): Port 4000 | PID: ${be_pid:-OFF} | Status: $(get_status_badge "$be_st" "${BACKEND_PID_FILE}" "${BACKEND_LOG}")"
  echo -e "  Python RAG (FastAPI)  : Port 8000 | PID: ${py_pid:-OFF} | Status: $(get_status_badge "$py_st" "${PYTHON_PID_FILE}" "${PYTHON_LOG}")"
  local tu_badge
  tu_badge=$(get_tunnel_badge)
  echo -e "  Azure Dev Tunnel      : ${DEVTUNNEL_NAME} | Status: ${tu_badge}"
}

# CLI Help Usage
show_usage() {
  echo -e "${BOLD}VectraForge Service Manager${RESET}"
  echo -e "Usage: ./start.sh [OPTION]"
  echo -e ""
  echo -e "Options:"
  echo -e "  ${BOLD}(no args)${RESET}         Start all services in background and exit"
  echo -e "  ${BOLD}-t, --tmux${RESET}        Launch or attach to balanced 2x2 tmux service dashboard"
  echo -e "  ${BOLD}-c, --controller${RESET}  Open interactive service controller & log streamer"
  echo -e "  ${BOLD}-s, --status${RESET}      Print current service statuses and exit"
  echo -e "  ${BOLD}-r, --restart <svc>${RESET} Restart a service: frontend|backend|python|tunnel|all"
  echo -e "  ${BOLD}-k, --stop${RESET}        Stop all running services and free ports"
  echo -e "  ${BOLD}--stream-log <svc>${RESET} Stream formatted color logs for: frontend|backend|python|tunnel"
  echo -e "  ${BOLD}-h, --help${RESET}        Show this help message"
  echo -e ""
  echo -e "Tmux Mode Shortcuts:"
  echo -e "  [Alt + Arrows]  Seamlessly navigate between panes without tmux prefix"
  echo -e "  [Alt + z]       Zoom/maximize active pane (press again to restore)"
  echo -e "  [Ctrl + b d]    Detach from tmux session (leaves all services running)"
  echo -e "  [Ctrl + b z]    Native tmux pane zoom toggle"
  echo -e ""
  echo -e "Interactive Controller Keybindings (in bottom pane or with -c):"
  echo -e "  [f] Restart Frontend        [b] Restart Backend        [p] Restart Python RAG"
  echo -e "  [u] Restart Azure Tunnel    [a] Restart All Services   [k] Stop All Services"
  echo -e "  [c] Clear Logs              [t] Open Tmux Dashboard    [y] Copy Log to Clipboard"
  echo -e "  [o] Open Web App            [d] Open FastAPI Docs      [h] Help Legend"
  echo -e "  [q] Quit & Shutdown"
}

# Tmux Mode (Balanced 2x2 Service Grid + Bottom Process Controller)
launch_tmux() {
  if ! command -v tmux >/dev/null 2>&1; then
    echo -e "${RED}[WARN] tmux is not installed on this system. Falling back to standard interactive menu.${RESET}"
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

  # Start background services if any are stopped
  touch "${FRONTEND_LOG}" "${BACKEND_LOG}" "${PYTHON_LOG}" "${TUNNEL_LOG}"
  local fe_pid be_pid py_pid tu_pid
  fe_pid=$(read_service_pid "${FRONTEND_PID_FILE}")
  be_pid=$(read_service_pid "${BACKEND_PID_FILE}")
  py_pid=$(read_service_pid "${PYTHON_PID_FILE}")
  tu_pid=$(read_service_pid "${TUNNEL_PID_FILE}")

  [ -z "$fe_pid" ] || ! is_pid_alive "$fe_pid" && start_frontend
  [ -z "$be_pid" ] || ! is_pid_alive "$be_pid" && start_backend
  [ -z "$py_pid" ] || ! is_pid_alive "$py_pid" && start_python
  [ -z "$tu_pid" ] || ! is_pid_alive "$tu_pid" && start_tunnel

  # Check if tmux session already exists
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

  # 1. Create session with Frontend in initial pane (Top-Left)
  local P_FE
  P_FE=$(tmux new-session -d -P -F "#{pane_id}" -s "$SESSION" -n "VectraForge" "bash '${ROOT_DIR}/start.sh' --stream-log frontend")

  # Tmux Ergonomics & Visual Configuration
  tmux set-option -t "$SESSION" -g mouse on
  tmux set-option -t "$SESSION" -g history-limit 50000
  tmux set-option -t "$SESSION" -g set-clipboard on
  tmux set-option -t "$SESSION" pane-border-status top
  tmux set-option -t "$SESSION" pane-border-style "fg=colour238"
  tmux set-option -t "$SESSION" pane-active-border-style "fg=colour51,bold"
  tmux set-option -t "$SESSION" pane-border-format " #[bold]#{pane_title}#[default] "

  # Status Bar Configuration
  tmux set-option -t "$SESSION" status on
  tmux set-option -t "$SESSION" status-interval 2
  tmux set-option -t "$SESSION" status-style "bg=colour235,fg=colour252"
  tmux set-option -t "$SESSION" status-left "#[bold]#[fg=colour51] VectraForge #[default]│ "
  tmux set-option -t "$SESSION" status-left-length 20
  tmux set-option -t "$SESSION" status-right "#[fg=colour244]%Y-%m-%d %H:%M:%S #[bold]#[fg=colour84]│ Alt+Arrows: Move Pane │ Alt+z: Zoom #[default]"
  tmux set-option -t "$SESSION" status-right-length 75

  # Quick Navigation Bindings (no prefix required)
  tmux bind-key -n M-Left select-pane -L
  tmux bind-key -n M-Right select-pane -R
  tmux bind-key -n M-Up select-pane -U
  tmux bind-key -n M-Down select-pane -D
  tmux bind-key -n M-z resize-pane -Z

  # Clipboard bindings (Wayland & X11)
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

  # 2. Split vertically to create the bottom Controller pane (takes exactly 7 lines at bottom)
  local P_CTRL
  P_CTRL=$(tmux split-window -v -l 7 -P -F "#{pane_id}" -t "$P_FE" "bash '${ROOT_DIR}/start.sh' --tmux-controller")

  # 3. Split top area horizontally: Left side stays Frontend (P_FE), Right side is Backend (P_BE)
  local P_BE
  P_BE=$(tmux split-window -h -P -F "#{pane_id}" -t "$P_FE" "bash '${ROOT_DIR}/start.sh' --stream-log backend")

  # 4. Split P_FE vertically: Top-Left is Frontend (P_FE), Bottom-Left is Python RAG (P_PY)
  local P_PY
  P_PY=$(tmux split-window -v -P -F "#{pane_id}" -t "$P_FE" "bash '${ROOT_DIR}/start.sh' --stream-log python")

  # 5. Split P_BE vertically: Top-Right is Backend (P_BE), Bottom-Right is Azure Tunnel (P_TU)
  local P_TU
  P_TU=$(tmux split-window -v -P -F "#{pane_id}" -t "$P_BE" "bash '${ROOT_DIR}/start.sh' --stream-log tunnel")

  # Tag each pane accurately by its immutable pane ID
  [ -n "$P_FE" ] && tmux select-pane -t "$P_FE" -T "[1] Frontend (Next.js :3000)"
  [ -n "$P_BE" ] && tmux select-pane -t "$P_BE" -T "[2] Backend Gateway (Node :4000)"
  [ -n "$P_PY" ] && tmux select-pane -t "$P_PY" -T "[3] Python RAG Engine (:8000)"
  [ -n "$P_TU" ] && tmux select-pane -t "$P_TU" -T "[4] Azure Dev Tunnel (${DEVTUNNEL_NAME})"
  [ -n "$P_CTRL" ] && tmux select-pane -t "$P_CTRL" -T "[5] VectraForge Process Controller"

  # Focus the interactive controller pane
  [ -n "$P_CTRL" ] && tmux select-pane -t "$P_CTRL"

  # Handle non-interactive environments (scripts / headless runner / dumb terminal)
  if { [ ! -t 0 ] || [ "$TERM" = "dumb" ] || [ -z "$TERM" ]; } && [ -z "${TMUX:-}" ]; then
    echo -e "${GREEN}[OK] Created tmux session '${SESSION}' in background.${RESET}"
    echo -e "${DIM}Attach anytime in your terminal with: tmux attach-session -t ${SESSION}${RESET}"
    return
  fi

  # Handle nesting vs standalone attach
  if [ -n "${TMUX:-}" ]; then
    echo -e "${GREEN}[OK] Created tmux session '${SESSION}'.${RESET}"
    tmux switch-client -t "$SESSION" 2>/dev/null || {
      echo -e "${YELLOW}[WARN] Nested inside tmux. Switch to session '${SESSION}' with: tmux switch-client -t ${SESSION}${RESET}"
    }
  else
    echo -e "${GREEN}[OK] Attaching to tmux session '${SESSION}'...${RESET}"
    echo -e "${DIM}(Press Ctrl+b d to detach without stopping services)${RESET}"
    tmux attach-session -t "$SESSION"
    echo -e "${GREEN}[OK] Detached from tmux session '${SESSION}'. Services remain running.${RESET}"
  fi
}

# Stream individual service log in pane with colorization
stream_log() {
  local service=$1
  local target_log=""
  local title=""
  case "$service" in
    "frontend") target_log="${FRONTEND_LOG}"; title="Next.js Frontend (Port 3000)" ;;
    "backend") target_log="${BACKEND_LOG}"; title="Node.js Gateway (Port 4000)" ;;
    "python") target_log="${PYTHON_LOG}"; title="Python RAG Service (Port 8000)" ;;
    "tunnel") target_log="${TUNNEL_LOG}"; title="Azure Dev Tunnel (${DEVTUNNEL_NAME})" ;;
    *) echo "Unknown service: $service"; exit 1 ;;
  esac

  touch "$target_log"
  echo -e "${BOLD}${CYAN}[LOG] Streaming ${title}...${RESET} ${DIM}[Timezone: ${TZ:-$(date +%Z)}]${RESET}"
  echo -e "${DIM}[File: ${target_log} │ Alt+z: Zoom │ Alt+Arrows: Navigate]${RESET}\n"

  while true; do
    tail -n 60 -F "$target_log" 2>/dev/null | colorize_logs
    sleep 0.5
  done
}

# Log Tail & Colorizer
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
    -e 's/\(▲ Next.js[^\x1b]*\)/\x1b[36m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(✓ Compiled[^\x1b]*\)/\x1b[32m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(✓[[:space:]]\+\)/\x1b[32m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(○ Compiling[^\x1b]*\)/\x1b[33m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(○[[:space:]]\+\)/\x1b[33m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(⨯[[:space:]]\+\)/\x1b[31m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(Failed to compile[^\x1b]*\)/\x1b[31m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(Ready in [0-9]\+ms\)/\x1b[32m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(⚠[[:space:]]\+\)/\x1b[33m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(Fast Refresh[^\x1b]*\)/\x1b[35m\x1b[1m\1\x1b[0m/g' \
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
    -e 's/\( 404 \| 400 \| 422 \)/\x1b[33m\1\x1b[0m/g' \
    -e 's/\( 500 \| 502 \| 503 \)/\x1b[31m\x1b[1m\1\x1b[0m/g' \
    -e 's/\(in [0-9]\+ms\)/\x1b[36m\1\x1b[0m/g'
}

# Dedicated Tmux Compact Controller (Fixed 5-line non-scrolling process dashboard)
run_tmux_controller() {
  trap cleanup_and_exit SIGINT SIGTERM
  trap restore_terminal EXIT

  local last_msg=""

  while true; do
    local fe_st be_st py_st tu_st
    fe_st=$(check_port 3000)
    be_st=$(check_port 4000)
    py_st=$(check_port 8000)
    tu_st=$(get_tunnel_badge)

    local fe_badge="${RED}[3000 OFF]${RESET}"
    local be_badge="${RED}[4000 OFF]${RESET}"
    local py_badge="${RED}[8000 OFF]${RESET}"
    local tu_badge="${RED}[TUNNEL OFF]${RESET}"

    [ "$fe_st" == "ONLINE" ] && fe_badge="${GREEN}[3000 OK]${RESET}"
    [ "$be_st" == "ONLINE" ] && be_badge="${GREEN}[4000 OK]${RESET}"
    [ "$py_st" == "ONLINE" ] && py_badge="${GREEN}[8000 OK]${RESET}"
    [[ "$tu_st" == *"ONLINE"* ]] && tu_badge="${GREEN}[TUNNEL OK]${RESET}"

    printf "\033[H\033[J"
    echo -e "${BOLD}${CYAN}VECTRAFORGE CONTROLLER${RESET} │ FE: ${fe_badge} │ BE: ${be_badge} │ PY: ${py_badge} │ ${tu_badge} │ ${DIM}Alt+Arrows: Move │ Alt+z: Zoom${RESET}"
    echo -e " ${BOLD}Hotkeys:${RESET} [${BOLD}f${RESET}] Restart FE   [${BOLD}b${RESET}] Restart BE   [${BOLD}p${RESET}] Restart Python   [${BOLD}u${RESET}] Restart Tunnel   [${BOLD}a${RESET}] Restart All"
    echo -e "          [${BOLD}c${RESET}] Clear Logs    [${BOLD}o${RESET}] Open App UI  [${BOLD}d${RESET}] Open API Docs    [${BOLD}k${RESET}] Stop All         [${BOLD}q${RESET}] Shutdown & Exit"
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
          last_msg="${GREEN}[OK] Restarted Backend Node.js${RESET}"
          ;;
        "p"|"P")
          stop_service "python"
          start_python
          last_msg="${GREEN}[OK] Restarted Python RAG Service${RESET}"
          ;;
        "u"|"U")
          stop_service "tunnel"
          start_tunnel
          last_msg="${GREEN}[OK] Restarted Azure Dev Tunnel${RESET}"
          ;;
        "a"|"A")
          stop_service "all"
          start_frontend
          start_backend
          start_python
          start_tunnel
          last_msg="${GREEN}[OK] Restarted All Services${RESET}"
          ;;
        "c"|"C")
          clear_logs
          last_msg="${GREEN}[OK] All log files truncated successfully.${RESET}"
          ;;
        "o"|"O")
          open_url "http://localhost:3000" "Frontend App"
          last_msg="${CYAN}[WEB] Opening Frontend in browser...${RESET}"
          ;;
        "d"|"D")
          open_url "http://localhost:8000/docs" "FastAPI Docs"
          last_msg="${CYAN}[WEB] Opening API Docs in browser...${RESET}"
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

# TUI Views & Rendering
active_view="status"
first_draw=true
last_action_msg=""

show_header() {
  render_status_buffer
}

render_status_buffer() {
  local fe_st be_st py_st
  fe_st=$(check_port 3000)
  be_st=$(check_port 4000)
  py_st=$(check_port 8000)

  local tu_badge
  tu_badge=$(get_tunnel_badge)

  local buf=""
  buf+="${BOLD}${BLUE}======================================================================${RESET}${CLEAR_LINE}\n"
  buf+="${BOLD}${CYAN}               VECTRAFORGE MULTI-SERVICE CONTROLLER                  ${RESET}${CLEAR_LINE}\n"
  buf+="${BOLD}${BLUE}======================================================================${RESET}${CLEAR_LINE}\n"
  buf+=" ${BOLD}1. Frontend (Next.js)${RESET}     : http://localhost:3000 | Status: $(get_status_badge "$fe_st" "${FRONTEND_PID_FILE}" "${FRONTEND_LOG}")${CLEAR_LINE}\n"
  buf+=" ${BOLD}2. Backend (Node.js)${RESET}     : http://localhost:4000 | Status: $(get_status_badge "$be_st" "${BACKEND_PID_FILE}" "${BACKEND_LOG}")${CLEAR_LINE}\n"
  buf+=" ${BOLD}3. RAG Service (Python)${RESET}  : http://localhost:8000 | Status: $(get_status_badge "$py_st" "${PYTHON_PID_FILE}" "${PYTHON_LOG}")${CLEAR_LINE}\n"
  buf+=" ${BOLD}4. Azure Dev Tunnel${RESET}      : ${DEVTUNNEL_NAME} | Status: ${tu_badge}${CLEAR_LINE}\n"
  buf+="${BLUE}----------------------------------------------------------------------${RESET}${CLEAR_LINE}\n"
  buf+=" ${BOLD}Controls & Hotkeys:${RESET}${CLEAR_LINE}\n"
  buf+="   [${BOLD}1-4${RESET}] View Logs   [${BOLD}5${RESET}] Combined Logs   [${BOLD}s${RESET}] Status Screen   [${BOLD}c${RESET}] Clear Logs${CLEAR_LINE}\n"
  buf+="   [${BOLD}f/b/p/u/a${RESET}] Restart Service (u: Tunnel)  [${BOLD}k${RESET}] Stop All${CLEAR_LINE}\n"
  buf+="   [${BOLD}o${RESET}] Open App UI     [${BOLD}d${RESET}] Open API Docs    [${BOLD}t${RESET}] Tmux Mode     [${BOLD}q${RESET}] Quit All${CLEAR_LINE}\n"
  buf+="   [${BOLD}h${RESET}] Help Legend${CLEAR_LINE}\n"
  buf+="${BLUE}======================================================================${RESET}${CLEAR_LINE}\n"

  if [ -n "$last_action_msg" ]; then
    buf+=" ${last_action_msg}${CLEAR_LINE}\n"
    buf+="${BLUE}----------------------------------------------------------------------${RESET}${CLEAR_LINE}\n"
  fi

  if [ "$active_view" == "status" ]; then
    buf+="${BOLD}${GREEN}All services managed automatically in background.${RESET}${CLEAR_LINE}\n"
    buf+="${DIM}Logs directory: ${LOG_DIR}${RESET}${CLEAR_LINE}\n"
    buf+="\nPress control key [1-4, s, t, f, b, p, a, c, o, d, k, q, h]...${CLEAR_LINE}\n"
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
      echo -e "${BOLD}${CYAN}--- LIVE LOGS: FRONTEND (Press 's' for Status, 'q' to Quit) ---${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${FRONTEND_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "backend")
      echo -e "${BOLD}${GREEN}--- LIVE LOGS: BACKEND NODE [${TZ:-$(date +%Z)}] (Press 's' for Status, 'q' to Quit) ---${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${BACKEND_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "python")
      echo -e "${BOLD}${MAGENTA}--- LIVE LOGS: PYTHON RAG [${TZ:-$(date +%Z)}] (Press 's' for Status, 'q' to Quit) ---${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${PYTHON_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "tunnel")
      echo -e "${BOLD}${YELLOW}--- LIVE LOGS: AZURE DEV TUNNEL [${TZ:-$(date +%Z)}] (Press 's' for Status, 'q' to Quit) ---${RESET}${CLEAR_LINE}"
      tail -n 25 -F "${TUNNEL_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "combined")
      echo -e "${BOLD}${YELLOW}--- LIVE COMBINED LOGS [${TZ:-$(date +%Z)}] (Press 's' for Status, 'q' to Quit) ---${RESET}${CLEAR_LINE}"
      tail -n 15 -F "${FRONTEND_LOG}" "${BACKEND_LOG}" "${PYTHON_LOG}" "${TUNNEL_LOG}" | colorize_logs &
      tail_pid=$!
      ;;
    "help")
      echo -e "${BOLD}${CYAN}--- CONTROL KEYBOARD SHORTCUTS HELP ---${RESET}${CLEAR_LINE}"
      echo -e "   ${BOLD}1${RESET} : Stream Frontend Logs        ${BOLD}f${RESET} : Restart Frontend${CLEAR_LINE}"
      echo -e "   ${BOLD}2${RESET} : Stream Backend Logs         ${BOLD}b${RESET} : Restart Backend${CLEAR_LINE}"
      echo -e "   ${BOLD}3${RESET} : Stream Python RAG Logs      ${BOLD}p${RESET} : Restart Python RAG${CLEAR_LINE}"
      echo -e "   ${BOLD}4${RESET} : Stream Azure Tunnel Logs    ${BOLD}u${RESET} : Restart Azure Tunnel${CLEAR_LINE}"
      echo -e "   ${BOLD}5${RESET} : Stream Combined Logs        ${BOLD}a${RESET} : Restart All Services${CLEAR_LINE}"
      echo -e "   ${BOLD}s${RESET} : View Service Status         ${BOLD}k${RESET} : Stop All Services${CLEAR_LINE}"
      echo -e "   ${BOLD}t${RESET} : Open Tmux Split Dashboard   ${BOLD}c${RESET} : Truncate / Clear Logs${CLEAR_LINE}"
      echo -e "   ${BOLD}y${RESET} : Copy Active Log to Clipboard ${BOLD}o${RESET} : Open App (localhost:3000)${CLEAR_LINE}"
      echo -e "   ${BOLD}d${RESET} : Open API Docs (localhost:8000/docs) ${BOLD}q${RESET} : Shutdown & Quit${CLEAR_LINE}"
      echo -e ""
      echo -e "  * Note: In Tmux mode or terminal, mouse drag or clipboard hotkeys copy directly.${CLEAR_LINE}"
      echo -e "  * Press 's' to return to Status view.${CLEAR_LINE}"
      ;;
    *)
      echo -e "${BOLD}${GREEN}All services managed automatically in background.${RESET}${CLEAR_LINE}"
      echo -e "${DIM}Logs directory: ${LOG_DIR}${RESET}${CLEAR_LINE}"
      echo -e "\nPress control key [1-4, s, t, f, b, p, a, c, o, d, k, q, h]...${CLEAR_LINE}"
      ;;
  esac
}

# Main Interactive Controller Loop
run_controller() {
  # Trap SIGINT/SIGTERM for clean shutdown
  trap cleanup_and_exit SIGINT SIGTERM
  # Trap EXIT only to restore cursor and echo (never kills services on normal exit)
  trap restore_terminal EXIT

  render_view

  while true; do
    local cmd=""
    # Direct non-blocking read without subshell fork overhead
    read -s -n 1 -t 2 cmd 2>/dev/null || cmd=""

    # Silent escape-sequence flush for arrow keys / mouse scroll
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
        "o"|"O") open_url "http://localhost:3000" "Frontend App"; render_view ;;
        "d"|"D") open_url "http://localhost:8000/docs" "Python FastAPI Docs"; render_view ;;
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
          last_action_msg="${GREEN}[OK] Restarted Backend Node.js${RESET}"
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
          last_action_msg="${GREEN}[OK] Restarted Azure Dev Tunnel${RESET}"
          sleep 1
          render_view
          ;;
        "a"|"A")
          stop_service "all"
          start_frontend
          start_backend
          start_python
          start_tunnel
          last_action_msg="${GREEN}[OK] Restarted All Services${RESET}"
          sleep 1
          render_view
          ;;
        "q"|"Q")
          cleanup_and_exit
          ;;
        *)
          ;;
      esac
    else
      # Periodic non-blocking atomic refresh of status screen without buffer flicker or scroll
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

  # If running inside the VectraForge tmux session, close the session too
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

# Top-Level Command-Line Argument Dispatcher
case "${1:-}" in
  -h|--help|-help|help)
    show_usage
    exit 0
    ;;
  -s|--status|-status|status)
    print_cli_status
    exit 0
    ;;
  -k|--stop|-stop|stop|kill)
    echo -e "${YELLOW}[WARN] Stopping all running services...${RESET}"
    stop_all_services
    echo -e "${GREEN}[OK] All services stopped cleanly.${RESET}"
    exit 0
    ;;
  -r|--restart|-restart|restart)
    case "${2:-all}" in
      frontend|fe)
        stop_service "frontend"
        start_frontend
        echo -e "${GREEN}[OK] Restarted Frontend (Next.js)${RESET}"
        ;;
      backend|be)
        stop_service "backend"
        start_backend
        echo -e "${GREEN}[OK] Restarted Backend Node.js${RESET}"
        ;;
      python|py|rag)
        stop_service "python"
        start_python
        echo -e "${GREEN}[OK] Restarted Python RAG Service${RESET}"
        ;;
      tunnel|tun)
        stop_service "tunnel"
        start_tunnel
        echo -e "${GREEN}[OK] Restarted Azure Dev Tunnel${RESET}"
        ;;
      all|*)
        kill_existing_processes
        start_all_services
        echo -e "${GREEN}[OK] Restarted All Services${RESET}"
        ;;
    esac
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
    stream_log "${2:-frontend}"
    exit 0
    ;;
  -c|--controller|-controller|controller|-i|--interactive|-interactive|interactive)
    # Open interactive service controller & log streamer
    validate_environment
    fe_pid=$(read_service_pid "${FRONTEND_PID_FILE}")
    be_pid=$(read_service_pid "${BACKEND_PID_FILE}")
    py_pid=$(read_service_pid "${PYTHON_PID_FILE}")
    if [ -z "$fe_pid" ] || ! is_pid_alive "$fe_pid" || [ -z "$be_pid" ] || ! is_pid_alive "$be_pid" || [ -z "$py_pid" ] || ! is_pid_alive "$py_pid"; then
      kill_existing_processes
      start_all_services
    fi
    run_controller
    exit 0
    ;;
  *)
    # Default execution: start all services cleanly in background and print status
    validate_environment
    kill_existing_processes
    start_all_services
    sleep 1
    echo -e ""
    print_cli_status
    echo -e "\n${GREEN}[OK] All VectraForge services started successfully in background.${RESET}"
    echo -e "${DIM}  • View live status  : ./start.sh --status${RESET}"
    echo -e "${DIM}  • Stream logs       : tail -f ${LOG_DIR}/*.log${RESET}"
    echo -e "${DIM}  • Service manager   : ./start.sh --controller${RESET}"
    echo -e "${DIM}  • Tmux dashboard    : ./start.sh --tmux${RESET}"
    echo -e "${DIM}  • System monitor    : ./scripts/system_monitor.sh${RESET}"
    echo -e "${DIM}  • Stop all services : ./start.sh --stop${RESET}\n"
    exit 0
    ;;
esac
