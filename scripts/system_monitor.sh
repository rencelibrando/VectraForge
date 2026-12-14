#!/usr/bin/env bash

# VectraForge Live System, RAG Pipeline & Runtime Monitor
# Displays real-time host hardware metrics (CPU, RAM, Swap, Disk, Net I/O),
# per-core CPU load, service process resources, DB pools, ingestion worker,
# OCR/embedding runtime, online users directory, and RAG pipeline telemetry.

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
MONITOR_SCRIPT="${SCRIPT_DIR}/system_monitor.sh"
START_MTIME=$(stat -c %Y "${MONITOR_SCRIPT}" 2>/dev/null || echo 0)

# Source environment files if present
for env_file in "${ROOT_DIR}/.env" "${ROOT_DIR}/service-rag-python/.env" "${ROOT_DIR}/backend-node/.env"; do
  if [ -f "$env_file" ]; then
    # shellcheck source=/dev/null
    set -a
    source "$env_file" 2>/dev/null || true
    set +a
  fi
done

parse_url_port() {
  local url=$1
  local fallback=$2
  if [[ "$url" =~ ^https?://[^:/]+:([0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}"
  else
    echo "${fallback}"
  fi
}

SESSION_NAME="${TMUX_SESSION:-vectraforge}"
MONITOR_WINDOW_NAME="System-Monitor"
DEVTUNNEL_NAME="${DEVTUNNEL_NAME:-vectraforge-tunnel}"

FRONTEND_PORT="${FRONTEND_PORT:-3010}"
BACKEND_PORT="${PORT:-4010}"
DEFAULT_RAG_PORT="$(parse_url_port "${RAG_SERVICE_URL:-}" "8010")"
RAG_PORT="${RAG_PORT:-${UVICORN_PORT:-${DEFAULT_RAG_PORT}}}"
SUPABASE_API_PORT="$(parse_url_port "${SUPABASE_URL:-}" "54421")"
SUPABASE_DB_PORT="${SUPABASE_DB_PORT:-54422}"

# Shared memory cache paths for ultra-fast non-blocking data exchange
CACHE_DIR="/dev/shm"
[ ! -d "$CACHE_DIR" ] && CACHE_DIR="/tmp"
QUEUE_CACHE="${CACHE_DIR}/vectraforge_mon_queue.json"
USERS_CACHE="${CACHE_DIR}/vectraforge_mon_users.json"
GW_CACHE="${CACHE_DIR}/vectraforge_mon_gw.json"
POLL_LOCK="${CACHE_DIR}/vectraforge_mon_poll.lock"

# ANSI Color & Formatting Tokens
BOLD="\033[1m"
DIM="\033[2m"
RESET="\033[0m"

RED="\033[31m"
GREEN="\033[32m"
YELLOW="\033[33m"
BLUE="\033[34m"
MAGENTA="\033[35m"
CYAN="\033[36m"
WHITE="\033[37m"

CLEAR_LINE="\033[K"
ESC=$'\033'

# Terminal state tracking
in_alternate_screen=false
USER_SCROLL_OFFSET=0
RESIZE_NEEDED=0

# Terminal restoration & cleanup handler
cleanup() {
  printf "\033[?1000l\033[?1006l" 2>/dev/null || true
  if [ "$in_alternate_screen" = true ]; then
    printf "\033[?1049l\033[?25h" 2>/dev/null || true
  else
    printf "\033[?25h" 2>/dev/null || true
  fi
  stty echo 2>/dev/null || true
  rm -f "$POLL_LOCK" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

handle_winch() {
  RESIZE_NEEDED=1
}
trap handle_winch WINCH

# Static host hardware cached once at startup
CPU_MODEL=$(lscpu 2>/dev/null | grep -m1 "Model name:" | sed 's/Model name:[[:space:]]*//' | sed 's/[[:space:]]\+/ /g' || true)
[ -z "$CPU_MODEL" ] && CPU_MODEL="Generic x86_64 CPU"
CPU_CORES=$(nproc 2>/dev/null || echo 1)
HOST_NAME=$(hostname -s 2>/dev/null || uname -n 2>/dev/null || echo "localhost")
ARCH_NAME=$(uname -m 2>/dev/null || echo "x86_64")
DEFAULT_IFACE=$(ip route 2>/dev/null | grep -m1 '^default' | awk '{print $5}' || echo "")

# CPU calculation state maintained across ticks
PREV_TOTAL=0
PREV_IDLE=0
CPU_PCT="0.0"

# Per-core CPU calculation state
declare -A PREV_CORE_TOT
declare -A PREV_CORE_IDL
declare -a CORE_PCTS

# Network I/O calculation state
PREV_RX=0
PREV_TX=0
PREV_NET_SEC=0
RX_RATE_STR="0.0 KB/s"
TX_RATE_STR="0.0 KB/s"

# Cached Process Stats (updated every 2 seconds)
LAST_PROC_UPDATE=0
FE_STATS="-"
BE_STATS="-"
PY_STATS="-"
TU_STATS="-"

# Cached Disk Space (updated every 5 seconds)
LAST_DISK_CHECK=0
CACHED_DISK_INFO="-"
CACHED_DISK_PCT="0"

# Background Poller State (debounced every 3 seconds)
LAST_POLL_TIME=0

# Update Total CPU Usage with pure integer math
update_cpu_usage() {
  local cpu_line
  cpu_line=$(grep '^cpu ' /proc/stat 2>/dev/null || true)
  if [ -z "$cpu_line" ]; then
    CPU_PCT="0.0"
    return
  fi

  local user nice system idle iowait irq softirq steal
  read -r _ user nice system idle iowait irq softirq steal _ <<< "$cpu_line"

  local total=$(( user + nice + system + idle + iowait + irq + softirq + steal ))
  local idle_all=$(( idle + iowait ))

  if [ "$PREV_TOTAL" -eq 0 ]; then
    PREV_TOTAL=$total
    PREV_IDLE=$idle_all
    CPU_PCT="0.0"
    return
  fi

  local diff_total=$(( total - PREV_TOTAL ))
  local diff_idle=$(( idle_all - PREV_IDLE ))

  PREV_TOTAL=$total
  PREV_IDLE=$idle_all

  if [ "$diff_total" -le 0 ]; then
    CPU_PCT="0.0"
    return
  fi

  local pct_10x=$(( ((diff_total - diff_idle) * 1000) / diff_total ))
  CPU_PCT="$(( pct_10x / 10 )).$(( pct_10x % 10 ))"
}

# Update Per-Core CPU Usage with pure integer math
update_core_stats() {
  local c_idx=0
  while read -r c_name user nice sys idle iowait irq softirq steal _; do
    local tot=$(( user + nice + sys + idle + iowait + irq + softirq + steal ))
    local idl=$(( idle + iowait ))
    local prev_t="${PREV_CORE_TOT[$c_idx]:-0}"
    local prev_i="${PREV_CORE_IDL[$c_idx]:-0}"

    PREV_CORE_TOT[$c_idx]=$tot
    PREV_CORE_IDL[$c_idx]=$idl

    if [ "$prev_t" -gt 0 ]; then
      local dt=$(( tot - prev_t ))
      local di=$(( idl - prev_i ))
      if [ "$dt" -gt 0 ]; then
        CORE_PCTS[$c_idx]=$(( ((dt - di) * 100) / dt ))
      else
        CORE_PCTS[$c_idx]=0
      fi
    else
      CORE_PCTS[$c_idx]=0
    fi
    c_idx=$((c_idx + 1))
  done < <(grep -E '^cpu[0-9]+' /proc/stat 2>/dev/null || true)
}

# Update Real-time Network Throughput
update_network_usage() {
  local cur_rx=0 cur_tx=0 line iface r_bytes t_bytes
  while read -r line; do
    [[ "$line" =~ : ]] || continue
    iface="${line%%:*}"
    iface="${iface// /}"
    [ "$iface" = "lo" ] && continue
    read -r r_bytes _ _ _ _ _ _ _ t_bytes _ <<< "${line#*:}"
    cur_rx=$(( cur_rx + r_bytes ))
    cur_tx=$(( cur_tx + t_bytes ))
  done < /proc/net/dev 2>/dev/null
  local now
  now=$(date +%s)

  if [ "$PREV_NET_SEC" -eq 0 ] || [ "$PREV_RX" -eq 0 ]; then
    PREV_RX=$cur_rx
    PREV_TX=$cur_tx
    PREV_NET_SEC=$now
    RX_RATE_STR="0.0 KB/s"
    TX_RATE_STR="0.0 KB/s"
    return
  fi

  local dt=$(( now - PREV_NET_SEC ))
  [ "$dt" -le 0 ] && dt=1

  local diff_rx=$(( cur_rx - PREV_RX ))
  local diff_tx=$(( cur_tx - PREV_TX ))
  [ "$diff_rx" -lt 0 ] && diff_rx=0
  [ "$diff_tx" -lt 0 ] && diff_tx=0

  PREV_RX=$cur_rx
  PREV_TX=$cur_tx
  PREV_NET_SEC=$now

  if [ "$diff_rx" -ge 1048576 ]; then
    RX_RATE_STR="$(( diff_rx / (1048576 * dt) )).$(( ((diff_rx % (1048576 * dt)) * 10) / (1048576 * dt) )) MB/s"
  else
    RX_RATE_STR="$(( diff_rx / (1024 * dt) )).$(( ((diff_rx % (1024 * dt)) * 10) / (1024 * dt) )) KB/s"
  fi

  if [ "$diff_tx" -ge 1048576 ]; then
    TX_RATE_STR="$(( diff_tx / (1048576 * dt) )).$(( ((diff_tx % (1048576 * dt)) * 10) / (1048576 * dt) )) MB/s"
  else
    TX_RATE_STR="$(( diff_tx / (1024 * dt) )).$(( ((diff_tx % (1024 * dt)) * 10) / (1024 * dt) )) KB/s"
  fi
}

# Update Service Process Resource Telemetry (cached for 2s, PID file first)
update_proc_metrics() {
  local now
  now=$(date +%s)
  if [ $(( now - LAST_PROC_UPDATE )) -lt 2 ] && [ "$LAST_PROC_UPDATE" -gt 0 ]; then
    return
  fi
  LAST_PROC_UPDATE=$now

  local p_fe="" p_be="" p_py="" p_tu=""
  local pid_dir="${ROOT_DIR}/.logs"
  [ -f "${pid_dir}/frontend.pid" ] && p_fe=$(cat "${pid_dir}/frontend.pid" 2>/dev/null || true)
  [ -f "${pid_dir}/backend.pid" ] && p_be=$(cat "${pid_dir}/backend.pid" 2>/dev/null || true)
  [ -f "${pid_dir}/python-rag.pid" ] && p_py=$(cat "${pid_dir}/python-rag.pid" 2>/dev/null || true)
  if [ -f "${pid_dir}/tunnel.pid" ]; then
    p_tu=$(cat "${pid_dir}/tunnel.pid" 2>/dev/null || true)
  elif [ -f "${pid_dir}/azure-tunnel.pid" ]; then
    p_tu=$(cat "${pid_dir}/azure-tunnel.pid" 2>/dev/null || true)
  fi

  if [ -z "$p_fe" ] || ! kill -0 "$p_fe" 2>/dev/null; then
    p_fe=$(fuser "${FRONTEND_PORT}/tcp" 2>/dev/null | awk '{print $1}')
  fi
  if [ -z "$p_be" ] || ! kill -0 "$p_be" 2>/dev/null; then
    p_be=$(fuser "${BACKEND_PORT}/tcp" 2>/dev/null | awk '{print $1}')
  fi
  if [ -z "$p_py" ] || ! kill -0 "$p_py" 2>/dev/null; then
    p_py=$(fuser "${RAG_PORT}/tcp" 2>/dev/null | awk '{print $NF}')
  fi
  if [ -z "$p_tu" ] || ! kill -0 "$p_tu" 2>/dev/null; then
    p_tu=$(pgrep -f "devtunnel host ${DEVTUNNEL_NAME}" 2>/dev/null | head -n 1 || true)
  fi

  FE_STATS="-"
  BE_STATS="-"
  PY_STATS="-"
  TU_STATS="-"

  local pids=()
  [ -n "$p_fe" ] && pids+=("$p_fe")
  [ -n "$p_be" ] && pids+=("$p_be")
  [ -n "$p_py" ] && pids+=("$p_py")
  [ -n "$p_tu" ] && pids+=("$p_tu")

  if [ ${#pids[@]} -gt 0 ]; then
    local pid_list
    pid_list=$(IFS=,; echo "${pids[*]}")
    while read -r pid pcpu rss _; do
      local mem_str=""
      if [ -n "$rss" ] && [ "$rss" -gt 0 ] 2>/dev/null; then
        if [ "$rss" -ge 1048576 ]; then
          mem_str="$(( rss / 1048576 )).$(( ((rss % 1048576) * 10) / 1048576 ))G"
        else
          mem_str="$(( rss / 1024 ))M"
        fi
      fi
      local stat_str="${pcpu}% CPU, ${mem_str} RAM"

      if [ "$pid" = "$p_fe" ]; then FE_STATS="$stat_str"; fi
      if [ "$pid" = "$p_be" ]; then BE_STATS="$stat_str"; fi
      if [ "$pid" = "$p_py" ]; then PY_STATS="$stat_str"; fi
      if [ "$pid" = "$p_tu" ]; then TU_STATS="${pcpu}% CPU"; fi
    done < <(ps -p "$pid_list" -o pid,%cpu,rss,comm --no-headers 2>/dev/null || true)
  fi
}

# Prime CPU & Network usage
update_cpu_usage
update_core_stats
update_network_usage

# Fast local port check using pure bash socket (fallback to nc)
check_port() {
  local port=$1
  (exec 3<>"/dev/tcp/127.0.0.1/${port}" && exec 3<&-) 2>/dev/null || (command -v nc >/dev/null 2>&1 && nc -z -w 1 127.0.0.1 "$port" 2>/dev/null)
}

# Fast Progress Bar Renderer that scales proportionally to width
draw_bar() {
  local pct=${1:-0}
  local width=${2:-16}
  local default_color=${3:-$GREEN}

  local num=${pct%.*}
  num=${num:-0}
  [ "$num" -lt 0 ] && num=0
  [ "$num" -gt 100 ] && num=100

  local filled=$(( num * width / 100 ))
  local empty=$(( width - filled ))

  local bar=""
  for ((i=0; i<filled; i++)); do bar+="█"; done
  local empty_bar=""
  for ((i=0; i<empty; i++)); do empty_bar+="░"; done

  local color="$default_color"
  if [ "$num" -ge 90 ]; then
    color="$RED"
  elif [ "$num" -ge 75 ]; then
    color="$YELLOW"
  fi

  printf "${color}${bar}${DIM}${WHITE}${empty_bar}${RESET} %5.1f%%" "$pct"
}

# Mini Core Progress Meter
draw_mini_bar() {
  local p=${1:-0}
  local b=""
  if [ "$p" -ge 80 ]; then b="${RED}████${RESET}"
  elif [ "$p" -ge 60 ]; then b="${YELLOW}███░${RESET}"
  elif [ "$p" -ge 40 ]; then b="${CYAN}██░░${RESET}"
  elif [ "$p" -ge 20 ]; then b="${GREEN}█░░░${RESET}"
  else b="${DIM}░░░░${RESET}"
  fi
  printf "%b %2d%%" "$b" "$p"
}

# Poll Python RAG and Backend Node telemetry endpoints into shared memory cache
poll_endpoints() {
  local rag_url="${RAG_SERVICE_URL:-http://127.0.0.1:${RAG_PORT}}"
  rag_url="${rag_url%/}"
  local -a rag_headers=()
  if [ -n "${INTERNAL_SERVICE_SECRET:-}" ]; then
    rag_headers=(-H "X-Internal-Service-Key: ${INTERNAL_SERVICE_SECRET}")
  fi
  curl -sf --connect-timeout 0.6 --max-time 1.2 "${rag_headers[@]}" "${rag_url}/system/queue-status" > "${QUEUE_CACHE}.tmp" 2>/dev/null && \
    mv -f "${QUEUE_CACHE}.tmp" "$QUEUE_CACHE" 2>/dev/null || rm -f "${QUEUE_CACHE}.tmp" "$QUEUE_CACHE" 2>/dev/null

  local gw_port="${BACKEND_PORT}"
  curl -sf --connect-timeout 0.5 --max-time 1.0 "http://127.0.0.1:${gw_port}/api/system/online-users" > "${USERS_CACHE}.tmp" 2>/dev/null && \
    mv -f "${USERS_CACHE}.tmp" "$USERS_CACHE" 2>/dev/null || rm -f "${USERS_CACHE}.tmp" "$USERS_CACHE" 2>/dev/null

  curl -sf --connect-timeout 0.6 --max-time 1.2 "http://127.0.0.1:${gw_port}/api/system/status" > "${GW_CACHE}.tmp" 2>/dev/null && \
    mv -f "${GW_CACHE}.tmp" "$GW_CACHE" 2>/dev/null || rm -f "${GW_CACHE}.tmp" "$GW_CACHE" 2>/dev/null
}

# Non-blocking Asynchronous API Poller (debounced every 3s in memory)
trigger_background_poll() {
  local force=${1:-false}
  local now
  now=$(date +%s)

  if [ "$force" != true ]; then
    if [ $(( now - LAST_POLL_TIME )) -lt 3 ]; then
      return
    fi
  fi
  LAST_POLL_TIME=$now

  poll_endpoints &
}

# Initial synchronization if cache does not exist
if [ ! -f "$QUEUE_CACHE" ] || [ ! -f "$USERS_CACHE" ] || [ ! -f "$GW_CACHE" ]; then
  poll_endpoints
  LAST_POLL_TIME=$(date +%s)
fi

# Dedicated Tmux Launcher Subroutine
launch_in_tmux() {
  if ! command -v tmux >/dev/null 2>&1; then
    echo -e "${YELLOW}[!] tmux is not installed on this system. Falling back to direct terminal monitor...${RESET}"
    sleep 1
    render_dashboard
    return
  fi

  local MON_SESSION="vectraforge-monitor"

  if ! tmux has-session -t "$MON_SESSION" 2>/dev/null; then
    echo -e "${GREEN}[OK] Launching dedicated system monitor session '${MON_SESSION}'...${RESET}"
    tmux new-session -d -s "$MON_SESSION" -n "$MONITOR_WINDOW_NAME" "bash '${MONITOR_SCRIPT}'"
    tmux set-option -t "$MON_SESSION" -g mouse on 2>/dev/null || true
    tmux set-window-option -t "$MON_SESSION" -g aggressive-resize on 2>/dev/null || true
  fi

  if [ -n "${TMUX:-}" ]; then
    tmux switch-client -t "$MON_SESSION" 2>/dev/null || tmux attach-session -t "$MON_SESSION"
  else
    tmux attach-session -t "$MON_SESSION"
  fi
  exit 0
}

# Detect terminal dimensions in pure bash / stty
get_terminal_dimensions() {
  local lines="" cols=""
  read -r lines cols < <(stty size 2>/dev/null || echo "${LINES:-24} ${COLUMNS:-80}")
  [ -z "$cols" ] || [ "$cols" -lt 80 ] 2>/dev/null && cols=80
  [ -z "$lines" ] || [ "$lines" -lt 20 ] 2>/dev/null && lines=20
  echo "$lines $cols"
}

# Single snapshot frame generator
generate_frame() {
  local term_lines=${1:-24}
  local term_cols=${2:-80}

  [ "$term_cols" -lt 80 ] && term_cols=80
  [ "$term_lines" -lt 20 ] && term_lines=20

  local inner_width=$(( term_cols - 2 ))
  local border_str
  printf -v border_str '%*s' "$inner_width" ''
  border_str="${border_str// /═}"

  local BOX_TOP="${BOLD}${BLUE}╔${border_str}╗${RESET}${CLEAR_LINE}\n"
  local BOX_MID="${BOLD}${BLUE}╠${border_str}╣${RESET}${CLEAR_LINE}\n"
  local BOX_BOT="${BOLD}${BLUE}╚${border_str}╝${RESET}${CLEAR_LINE}\n"

  local now_str
  now_str=$(date "+%Y-%m-%d %H:%M:%S %Z")

  local uptime_str=""
  if [ -f /proc/uptime ]; then
    local up_sec
    read -r up_sec _ < /proc/uptime
    up_sec=${up_sec%.*}
    local days=$(( up_sec / 86400 ))
    local hours=$(( (up_sec % 86400) / 3600 ))
    local mins=$(( (up_sec % 3600) / 60 ))
    if [ "$days" -gt 0 ]; then
      uptime_str="${days}d ${hours}h ${mins}m"
    elif [ "$hours" -gt 0 ]; then
      uptime_str="${hours}h ${mins}m"
    else
      uptime_str="${mins}m"
    fi
  else
    uptime_str=$(uptime -p 2>/dev/null || echo "live")
  fi

  local load_avg=""
  if [ -f /proc/loadavg ]; then
    local la1 la2 la3
    read -r la1 la2 la3 _ < /proc/loadavg
    load_avg="$la1 $la2 $la3"
  else
    load_avg="0.0 0.0 0.0"
  fi

  # Real-time resource updates
  update_cpu_usage
  update_core_stats
  update_network_usage
  update_proc_metrics

  # Real-time CPU Frequency
  local cpu_freq_ghz=""
  if [ -f /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq ]; then
    local cur_khz
    read -r cur_khz < /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq
    if [ -n "$cur_khz" ] && [ "$cur_khz" -gt 0 ] 2>/dev/null; then
      local ghz_100x=$(( cur_khz / 10000 ))
      cpu_freq_ghz="$(( ghz_100x / 100 )).$(( ghz_100x % 100 )) GHz"
    fi
  fi
  [ -z "$cpu_freq_ghz" ] && cpu_freq_ghz="Dynamic"

  # Memory parsing from /proc/meminfo
  local mem_total_kb=0 mem_avail_kb=0 swap_total_kb=0 swap_free_kb=0
  while read -r key val _; do
    case "$key" in
      "MemTotal:") mem_total_kb=$val ;;
      "MemAvailable:") mem_avail_kb=$val ;;
      "SwapTotal:") swap_total_kb=$val ;;
      "SwapFree:") swap_free_kb=$val ;;
    esac
  done < /proc/meminfo

  local mem_used_kb=$(( mem_total_kb - mem_avail_kb ))
  local mem_pct="0.0"
  if [ "$mem_total_kb" -gt 0 ]; then
    local m_10x=$(( (mem_used_kb * 1000) / mem_total_kb ))
    mem_pct="$(( m_10x / 10 )).$(( m_10x % 10 ))"
  fi

  local swap_used_kb=$(( swap_total_kb - swap_free_kb ))
  local swap_pct="0.0"
  if [ "$swap_total_kb" -gt 0 ]; then
    local s_10x=$(( (swap_used_kb * 1000) / swap_total_kb ))
    swap_pct="$(( s_10x / 10 )).$(( s_10x % 10 ))"
  fi

  local mem_total_gb="$(( mem_total_kb / 1048576 )).$(( ((mem_total_kb % 1048576) * 10) / 1048576 ))"
  local mem_used_gb="$(( mem_used_kb / 1048576 )).$(( ((mem_used_kb % 1048576) * 10) / 1048576 ))"
  local mem_avail_gb="$(( mem_avail_kb / 1048576 )).$(( ((mem_avail_kb % 1048576) * 10) / 1048576 ))"
  local swap_total_gb="$(( swap_total_kb / 1048576 )).$(( ((swap_total_kb % 1048576) * 10) / 1048576 ))"
  local swap_used_gb="$(( swap_used_kb / 1048576 )).$(( ((swap_used_kb % 1048576) * 10) / 1048576 ))"

  # Cached disk space (updated once every 5 seconds)
  local now_sec
  now_sec=$(date +%s)
  if [ $(( now_sec - LAST_DISK_CHECK )) -ge 5 ] || [ -z "$CACHED_DISK_INFO" ]; then
    LAST_DISK_CHECK=$now_sec
    local d_size d_used d_pct
    {
      read -r _
      read -r _ d_size d_used _ d_pct _
    } < <(df -hP / 2>/dev/null)
    CACHED_DISK_INFO="${d_used:-0}/${d_size:-0}"
    d_pct="${d_pct%%%}"
    CACHED_DISK_PCT="${d_pct:-0}"
  fi
  local disk_info="${CACHED_DISK_INFO:--}"
  local disk_pct="${CACHED_DISK_PCT:-0}"

  # Read Python RAG telemetry from cached JSON in /dev/shm
  local queue_json=""
  [ -f "$QUEUE_CACHE" ] && queue_json=$(cat "$QUEUE_CACHE" 2>/dev/null || true)

  local rag_telemetry_ok=false
  local active_queries=0 total_served=0
  local active_cloud=0 total_cloud=0
  local ing_running=false ing_active=0 ing_max=0
  local embed_dev="${EMBEDDING_DEVICE:-cpu}" ocr_eng="${OCR_ENGINE:-paddleocr_onnx}" ocr_loaded=false ocr_langs="${OCR_LANGUAGES:-en}"
  local py_pool_out=0 py_pool_max=0 stream_active=0 stream_retained=0

  if [ -n "$queue_json" ] && command -v jq >/dev/null 2>&1; then
    local q_tsv=""
    q_tsv=$(echo "$queue_json" | jq -r '[
      (.active_queries // 0),
      (.total_served // 0),
      (.active_cloud_queries // 0),
      (.total_cloud_served // 0),
      (if .ingestion_worker.running then "true" else "false" end),
      (.ingestion_worker.active_jobs // 0),
      (.ingestion_worker.max_concurrent // 0),
      (.embedding_device // "cpu"),
      (.ocr_engine // "none"),
      (if .ocr_loaded then "true" else "false" end),
      ((.ocr_languages // ["en"]) | if type == "array" then join(",") else tostring end),
      (.db_pool.checked_out // 0),
      (.db_pool.maxconn // 0),
      (.stream_jobs.active_jobs // 0),
      (.stream_jobs.retained_jobs // 0)
    ] | @tsv' 2>/dev/null || true)

    if [ -n "$q_tsv" ]; then
      local q_ing_run q_ocr_load
      IFS=$'\t' read -r active_queries total_served active_cloud total_cloud q_ing_run ing_active ing_max embed_dev ocr_eng q_ocr_load ocr_langs py_pool_out py_pool_max stream_active stream_retained <<< "$q_tsv"
      rag_telemetry_ok=true
      [ "$q_ing_run" = "true" ] && ing_running=true
      [ "$q_ocr_load" = "true" ] && ocr_loaded=true
    fi
  fi

  # Read Node Gateway telemetry from cached JSON in /dev/shm
  local gw_json=""
  [ -f "$GW_CACHE" ] && gw_json=$(cat "$GW_CACHE" 2>/dev/null || true)
  local gw_pool_total=0 gw_pool_idle=0 gw_pool_wait=0 gw_pool_max=0 gw_el_p95="0"
  if [ -n "$gw_json" ] && command -v jq >/dev/null 2>&1; then
    IFS=$'\t' read -r gw_pool_total gw_pool_idle gw_pool_wait gw_pool_max gw_el_p95 < <(
      echo "$gw_json" | jq -r '[
        (.gateway.dbPool.totalCount // 0),
        (.gateway.dbPool.idleCount // 0),
        (.gateway.dbPool.waitingCount // 0),
        (.gateway.dbPool.max // 0),
        (.gateway.eventLoopDelayMs.p95 // 0)
      ] | @tsv' 2>/dev/null || echo -e "0\t0\t0\t0\t0"
    )
  fi

  # Read Online Users from cached JSON in /dev/shm
  local users_json=""
  [ -f "$USERS_CACHE" ] && users_json=$(cat "$USERS_CACHE" 2>/dev/null || true)

  local online_count=0
  local -a online_users_lines=()

  if [ -n "$users_json" ] && command -v jq >/dev/null 2>&1; then
    online_count=$(echo "$users_json" | jq -r '.onlineCount // (.users | length) // 0' 2>/dev/null || echo 0)
    while IFS=$'\t' read -r u_name u_email u_status u_last_seen u_ip u_client; do
      [ "$u_name" = "-" ] && u_name=""
      [ "$u_email" = "-" ] && u_email=""
      [ -z "$u_email" ] && [ -z "$u_name" ] && continue
      online_users_lines+=("$u_name	$u_email	$u_status	$u_last_seen	$u_ip	$u_client")
    done < <(echo "$users_json" | jq -r '(.users // [])[] | [
      (if (.fullName == null or .fullName == "") then "-" else .fullName end),
      (if (.email == null or .email == "") then "-" else .email end),
      ([.currentView, .status] | map(select(. != null and . != "")) | first // "Active"),
      ((.lastSeenSec // 0)|tostring),
      (if (.ip == null or .ip == "") then "-" else .ip end),
      (if (.client == null or .client == "") then "Browser" else .client end)
    ] | @tsv' 2>/dev/null || true)
  fi

  # Service Port Statuses
  local st_fe st_be st_py st_db st_sb st_tu
  check_port "$FRONTEND_PORT" && st_fe="${GREEN}● ONLINE${RESET}" || st_fe="${RED}○ OFFLINE${RESET}"
  check_port "$BACKEND_PORT" && st_be="${GREEN}● ONLINE${RESET}" || st_be="${RED}○ OFFLINE${RESET}"
  check_port "$RAG_PORT" && st_py="${GREEN}● ONLINE${RESET}" || st_py="${RED}○ OFFLINE${RESET}"
  check_port "$SUPABASE_DB_PORT" && st_db="${GREEN}● ONLINE${RESET}" || st_db="${RED}○ OFFLINE${RESET}"
  check_port "$SUPABASE_API_PORT" && st_sb="${GREEN}● ONLINE${RESET}" || st_sb="${RED}○ OFFLINE${RESET}"

  local devtunnel_pid
  devtunnel_pid=$(pgrep -f "devtunnel host ${DEVTUNNEL_NAME}" 2>/dev/null | head -n 1 || true)
  if [ -n "$devtunnel_pid" ]; then
    st_tu="${GREEN}● ACTIVE ${DIM}(PID ${devtunnel_pid})${RESET}"
  else
    st_tu="${DIM}○ INACTIVE${RESET}"
  fi

  # Dynamic progress bar sizing
  local main_bar_width=16
  if [ "$term_cols" -ge 180 ]; then
    main_bar_width=45
  elif [ "$term_cols" -ge 140 ]; then
    main_bar_width=32
  elif [ "$term_cols" -ge 110 ]; then
    main_bar_width=22
  elif [ "$term_cols" -ge 90 ]; then
    main_bar_width=16
  else
    main_bar_width=10
  fi

  local frame=""

  # Section: Header
  frame+="${BOX_TOP}"
  if [ "$term_cols" -ge 140 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}${CYAN}VECTRAFORGE LIVE SYSTEM, RESOURCE & CONCURRENCY MONITOR${RESET}  ${DIM}│ Host:${RESET} ${WHITE}${HOST_NAME}${RESET}  ${DIM}│ Arch:${RESET} ${WHITE}${ARCH_NAME}${RESET}  ${DIM}│ CPU:${RESET} ${CYAN}${CPU_MODEL}${RESET}  ${DIM}│ Threads:${RESET} ${YELLOW}${CPU_CORES}T${RESET}  ${DIM}│ Status:${RESET} ${GREEN}Live Telemetry${RESET}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  ${DIM}Time:${RESET} ${WHITE}${now_str}${RESET}  ${DIM}│ Uptime:${RESET} ${WHITE}${uptime_str}${RESET}  ${DIM}│ Session:${RESET} ${CYAN}${SESSION_NAME}${RESET}  ${DIM}│ Window:${RESET} ${CYAN}${MONITOR_WINDOW_NAME}${RESET}  ${DIM}│ Screen:${RESET} ${YELLOW}${term_cols}x${term_lines}${RESET}  ${DIM}│ RAM:${RESET} ${WHITE}${mem_total_gb}G Total${RESET}  ${DIM}│ Swap:${RESET} ${WHITE}${swap_total_gb}G${RESET}  ${DIM}│ Poll:${RESET} ${GREEN}Real-time${RESET}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}${CYAN}VECTRAFORGE LIVE SYSTEM, RESOURCE & CONCURRENCY MONITOR${RESET}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  ${DIM}Time:${RESET} ${WHITE}${now_str}${RESET}  ${DIM}│ Uptime:${RESET} ${WHITE}${uptime_str}${RESET}  ${DIM}│ Win:${RESET} ${CYAN}${MONITOR_WINDOW_NAME}${RESET}  ${DIM}│ Screen:${RESET} ${YELLOW}${term_cols}x${term_lines}${RESET}${CLEAR_LINE}\n"
  fi
  frame+="${BOX_MID}"

  # Section 1: VectraForge RAG Pipeline, Ingestion & Query Telemetry
  frame+="${BOLD}${BLUE}║${RESET} ${BOLD}${MAGENTA} VECTRAFORGE RAG PIPELINE, INGESTION & CONCURRENCY${RESET}${CLEAR_LINE}\n"

  local ing_badge="${DIM}○ STOPPED${RESET}"
  if [ "$rag_telemetry_ok" != true ]; then
    ing_badge="${RED}○ OFFLINE${RESET}"
  elif [ "$ing_running" = true ]; then
    if [ "$ing_active" -gt 0 ]; then
      ing_badge="${YELLOW}${BOLD}● INGESTING (${ing_active}/${ing_max})${RESET}"
    else
      ing_badge="${GREEN}● IDLE (0/${ing_max})${RESET}"
    fi
  fi
  local ocr_state="Lazy"
  [ "$ocr_loaded" = true ] && ocr_state="Loaded"

  local total_active_queries=$(( active_cloud + active_queries ))
  local total_served_all=$(( total_cloud + total_served ))

  if [ "$term_cols" -ge 140 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${DIM}Worker:${RESET} ${ing_badge}  ${DIM}│ Embed:${RESET} ${CYAN}${embed_dev}${RESET}  ${DIM}│ OCR:${RESET} ${WHITE}${ocr_eng}${RESET} ${DIM}(${ocr_state}, ${ocr_langs})${RESET}  ${DIM}│ SSE Streams:${RESET} ${WHITE}${stream_active} active / ${stream_retained} kept${RESET}  ${DIM}│ LLM Mode:${RESET} ${CYAN}Cloud / Tenant BYOM${RESET}${CLEAR_LINE}\n"
  elif [ "$term_cols" -ge 105 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${DIM}Worker:${RESET} ${ing_badge}  ${DIM}│ Embed:${RESET} ${CYAN}${embed_dev}${RESET}  ${DIM}│ OCR:${RESET} ${WHITE}${ocr_eng}${RESET} ${DIM}(${ocr_state})${RESET}  ${DIM}│ SSE:${RESET} ${WHITE}${stream_active}/${stream_retained}${RESET}  ${DIM}│ Mode:${RESET} ${CYAN}Cloud/BYOM${RESET}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${DIM}Worker:${RESET} ${ing_badge}  ${DIM}│ Embed:${RESET} ${CYAN}${embed_dev}${RESET}  ${DIM}│ OCR:${RESET} ${WHITE}${ocr_eng}${RESET}  ${DIM}│ SSE:${RESET} ${WHITE}${stream_active}/${stream_retained}${RESET}${CLEAR_LINE}\n"
  fi

  local ing_util_pct=0
  if [ "$ing_max" -gt 0 ]; then
    ing_util_pct=$(( (ing_active * 100) / ing_max ))
  fi

  local pipeline_badge="${CYAN}CLOUD / BYOM READY${RESET}"
  if [ "$rag_telemetry_ok" != true ]; then
    pipeline_badge="${RED}ENGINE OFFLINE${RESET}"
  elif [ "$ing_active" -ge "$ing_max" ] && [ "$ing_max" -gt 0 ]; then
    pipeline_badge="${RED}${BOLD}INGEST FULL (${ing_active}/${ing_max})${RESET}"
  elif [ "$ing_active" -gt 0 ] && [ "$total_active_queries" -gt 0 ]; then
    pipeline_badge="${YELLOW}${BOLD}INGEST + QUERY ACTIVE${RESET}"
  elif [ "$ing_active" -gt 0 ]; then
    pipeline_badge="${YELLOW}${BOLD}INGESTING (${ing_active}/${ing_max})${RESET}"
  elif [ "$total_active_queries" -gt 0 ]; then
    pipeline_badge="${CYAN}${BOLD}STREAMING (${total_active_queries} ACTIVE)${RESET}"
  fi

  local ing_bar_str
  ing_bar_str=$(draw_bar "$ing_util_pct" "$main_bar_width" "$MAGENTA")

  if [ "$term_cols" -ge 110 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}Ingest Slots:${RESET} [${ing_bar_str}] ${WHITE}${ing_active}/${ing_max} Jobs${RESET}  ${DIM}│ Queries:${RESET} ${CYAN}${total_active_queries} Active${RESET} · ${WHITE}${total_served_all} Served${RESET}  ${DIM}│ Status:${RESET} ${pipeline_badge}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}Ingest:${RESET} [${ing_bar_str}] ${WHITE}${ing_active}/${ing_max} Jobs${RESET} -> ${pipeline_badge}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}Queries:${RESET} ${CYAN}${total_active_queries} Active${RESET}  ${DIM}│ Served:${RESET} ${WHITE}${total_served_all}${RESET}  ${DIM}│ DB Pool:${RESET} ${WHITE}${py_pool_out}/${py_pool_max}${RESET}${CLEAR_LINE}\n"
  fi

  if [ "$rag_telemetry_ok" != true ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${MAGENTA}↳ Pipeline Activity:${RESET} ${DIM}Waiting for Python RAG telemetry on port ${RAG_PORT}${RESET}${CLEAR_LINE}\n"
  elif [ "$total_active_queries" -gt 0 ] && [ "$ing_active" -gt 0 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${MAGENTA}↳ Pipeline Activity:${RESET} ${CYAN}${total_active_queries} Cloud/BYOM query stream(s)${RESET} · ${YELLOW}${ing_active} ingestion job(s) running${RESET}${CLEAR_LINE}\n"
  elif [ "$total_active_queries" -gt 0 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${MAGENTA}↳ Pipeline Activity:${RESET} ${CYAN}${total_active_queries} concurrent Cloud/BYOM query stream(s) running (${stream_active} SSE active)${RESET}${CLEAR_LINE}\n"
  elif [ "$ing_active" -gt 0 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${MAGENTA}↳ Pipeline Activity:${RESET} ${YELLOW}Processing ${ing_active}/${ing_max} document ingestion job(s) in worker pool${RESET}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${MAGENTA}↳ Pipeline Activity:${RESET} ${DIM}Cloud/BYOM RAG pipeline ready · Ingestion & query streams idle${RESET}${CLEAR_LINE}\n"
  fi

  frame+="${BOX_MID}"

  # Section 2: Online Platform Users
  local fixed_lines=0
  fixed_lines=$(( fixed_lines + 4 ))
  fixed_lines=$(( fixed_lines + 2 ))
  [ "$term_cols" -ge 110 ] && fixed_lines=$(( fixed_lines + 1 )) || fixed_lines=$(( fixed_lines + 2 ))
  fixed_lines=$(( fixed_lines + 1 ))
  fixed_lines=$(( fixed_lines + 1 ))

  fixed_lines=$(( fixed_lines + 1 ))
  [ "$term_cols" -ge 115 ] && fixed_lines=$(( fixed_lines + 1 ))
  fixed_lines=$(( fixed_lines + 1 ))

  fixed_lines=$(( fixed_lines + 5 ))
  [ ${#CORE_PCTS[@]} -gt 0 ] && fixed_lines=$(( fixed_lines + 1 ))
  fixed_lines=$(( fixed_lines + 5 ))
  fixed_lines=$(( fixed_lines + 2 ))

  local visible_user_rows=$(( term_lines - fixed_lines ))
  [ "$visible_user_rows" -lt 3 ] && visible_user_rows=3

  local total_users=${#online_users_lines[@]}
  local max_scroll_offset=$(( total_users > visible_user_rows ? total_users - visible_user_rows : 0 ))
  [ "$USER_SCROLL_OFFSET" -gt "$max_scroll_offset" ] && USER_SCROLL_OFFSET=$max_scroll_offset
  [ "$USER_SCROLL_OFFSET" -lt 0 ] && USER_SCROLL_OFFSET=0

  local online_badge="${GREEN}● ${online_count} Online${RESET}"
  [ "$online_count" -eq 0 ] && online_badge="${DIM}○ 0 Online${RESET}"

  local scroll_info=""
  if [ "$total_users" -gt "$visible_user_rows" ]; then
    local view_start=$(( USER_SCROLL_OFFSET + 1 ))
    local view_end=$(( USER_SCROLL_OFFSET + visible_user_rows ))
    [ "$view_end" -gt "$total_users" ] && view_end=$total_users

    local dir_indicator="Up/Down More"
    if [ "$USER_SCROLL_OFFSET" -eq 0 ]; then
      dir_indicator="Top · Down More"
    elif [ "$USER_SCROLL_OFFSET" -ge "$max_scroll_offset" ]; then
      dir_indicator="Up More · Bottom"
    fi
    if [ "$term_cols" -ge 110 ]; then
      scroll_info="${DIM}│ Viewing ${WHITE}${view_start}-${view_end}${DIM} of ${WHITE}${total_users}${DIM} │ ${YELLOW}${dir_indicator}${DIM} (Scroll: ↑/↓, j/k, PgUp/PgDn, Mouse)${RESET}"
    else
      scroll_info="${DIM}│ ${WHITE}${view_start}-${view_end}${DIM}/${WHITE}${total_users}${DIM} │ ${YELLOW}${dir_indicator}${RESET}"
    fi
  else
    if [ "$total_users" -gt 0 ]; then
      if [ "$term_cols" -ge 100 ]; then
        scroll_info="${DIM}│ All ${total_users} active session(s) visible on screen  │ Viewport: ${visible_user_rows} slots${RESET}"
      else
        scroll_info="${DIM}│ All ${total_users} session(s)${RESET}"
      fi
    fi
  fi

  frame+="${BOLD}${BLUE}║${RESET} ${BOLD}${CYAN} ONLINE PLATFORM USERS (${online_badge}${BOLD}${CYAN}) ${scroll_info}${RESET}${CLEAR_LINE}\n"

  if [ "$term_cols" -ge 160 ]; then
    local table_hdr
    printf -v table_hdr "  ${DIM}%-2s  %-26.26s  %-30.30s  %-22.22s  %-12.12s  %-16.16s  %-24.24s  %s${RESET}" \
      "#" "USER / IDENTITY" "EMAIL ADDRESS" "ACTIVITY STATUS" "LAST SEEN" "IP ADDRESS" "CLIENT / PLATFORM" "SESSION DETAILS"
    frame+="${BOLD}${BLUE}║${RESET}${table_hdr}${CLEAR_LINE}\n"
  elif [ "$term_cols" -ge 115 ]; then
    local table_hdr
    printf -v table_hdr "  ${DIM}%-2s  %-24.24s  %-26.26s  %-18.18s  %-10.10s  %-22.22s${RESET}" \
      "#" "USER / IDENTITY" "EMAIL ADDRESS" "STATUS" "SEEN" "CLIENT / PLATFORM"
    frame+="${BOLD}${BLUE}║${RESET}${table_hdr}${CLEAR_LINE}\n"
  fi

  local rows_rendered=0
  if [ "$total_users" -gt 0 ]; then
    local slice_end=$(( USER_SCROLL_OFFSET + visible_user_rows ))
    [ "$slice_end" -gt "$total_users" ] && slice_end=$total_users

    for ((u_i=USER_SCROLL_OFFSET; u_i<slice_end; u_i++)); do
      local u_line="${online_users_lines[$u_i]}"
      IFS=$'\t' read -r u_name u_email u_status u_last_seen u_ip u_client <<< "$u_line"

      local dot="${GREEN}●${RESET}"
      local st_color="${GREEN}"
      local disp_status="$u_status"
      if [[ "$u_status" =~ (Running|Query) ]]; then
        dot="${CYAN}●${RESET}"
        st_color="${BOLD}${CYAN}"
        [ "$term_cols" -lt 95 ] && disp_status="Running Query"
      elif [ "$u_last_seen" -gt 300 ] 2>/dev/null; then
        dot="${DIM}○${RESET}"
        st_color="${DIM}"
        [ "$term_cols" -lt 95 ] && disp_status="Idle"
      elif [ "$u_last_seen" -gt 60 ] 2>/dev/null; then
        dot="${YELLOW}●${RESET}"
        st_color="${YELLOW}"
      fi

      local time_str="Active"
      if [ "$u_last_seen" -gt 60 ] 2>/dev/null; then
        time_str="$((u_last_seen / 60))m ago"
      elif [ "$u_last_seen" -gt 5 ] 2>/dev/null; then
        time_str="${u_last_seen}s ago"
      fi

      local scroll_track=""
      if [ "$total_users" -gt "$visible_user_rows" ]; then
        local thumb_pos=$(( USER_SCROLL_OFFSET * (visible_user_rows - 1) / (max_scroll_offset > 0 ? max_scroll_offset : 1) ))
        if [ "$rows_rendered" -eq "$thumb_pos" ]; then
          scroll_track=" ${CYAN}█${RESET}"
        else
          scroll_track=" ${DIM}│${RESET}"
        fi
      fi
      rows_rendered=$(( rows_rendered + 1 ))

      local disp_client="$u_client"
      if [ "$term_cols" -lt 95 ]; then
        disp_client=$(echo "$disp_client" | sed -e 's/ (Windows)/\/Win/' -e 's/ (Linux)/\/Linux/' -e 's/ (iOS)/\/iOS/' -e 's/ (macOS)/\/Mac/')
      fi

      local user_content=""
      if [ "$term_cols" -ge 160 ]; then
        local extra_detail="Live Heartbeat · Active Session"
        if [[ "$u_status" =~ (Running|Query) ]]; then
          extra_detail="Active RAG Query Analysis"
        elif [ "$u_last_seen" -gt 300 ] 2>/dev/null; then
          extra_detail="Session Idle (> 5 minutes inactive)"
        fi
        local name_field email_field status_field tail_fields
        printf -v name_field "%-26.26s" "$u_name"
        printf -v email_field "%-30.30s" "$u_email"

        printf -v status_field "%-22.22s" "$disp_status"
        local pad_st="${status_field:${#disp_status}}"
        local colored_status="${st_color}${disp_status}${RESET}${pad_st}"

        printf -v tail_fields "%-12.12s  %-16.16s  %-24.24s  %s" "$time_str" "$u_ip" "$disp_client" "$extra_detail"
        user_content="  ${dot}  ${BOLD}${WHITE}${name_field}${RESET}  ${DIM}${email_field}${RESET}  ${colored_status}  ${DIM}${tail_fields}${RESET}"
      elif [ "$term_cols" -ge 120 ]; then
        local email_str=""
        [ -n "$u_email" ] && [ "$u_email" != "$u_name" ] && email_str=" ${DIM}<${u_email}>${RESET}"
        user_content="  ${dot} ${BOLD}${WHITE}${u_name}${RESET}${email_str} ${st_color}${disp_status}${RESET} ${DIM}(${time_str} · IP: ${u_ip} · ${disp_client})${RESET}"
      else
        user_content="  ${dot} ${BOLD}${WHITE}${u_name}${RESET} ${st_color}${disp_status}${RESET} ${DIM}(${time_str} · ${disp_client})${RESET}"
      fi

      frame+="${BOLD}${BLUE}║${RESET}${user_content}${scroll_track}${CLEAR_LINE}\n"
    done
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${DIM}No active users currently detected (0 active sessions in last 30m)${RESET}${CLEAR_LINE}\n"
    rows_rendered=$(( rows_rendered + 1 ))
  fi

  while [ "$rows_rendered" -lt "$visible_user_rows" ]; do
    rows_rendered=$(( rows_rendered + 1 ))
    local slot_num=$rows_rendered
    local empty_content=""
    if [ "$term_cols" -ge 160 ]; then
      local empty_row
      printf -v empty_row "%-26.26s  %-30.30s  %-22.22s  %-12.12s  %-16.16s  %-24.24s  %s" \
        "[Slot #${slot_num} Available]" "--" "Standby / Ready" "--" "--" "--" "Connection pool standby"
      empty_content="  ${DIM}·  ${empty_row}${RESET}"
    elif [ "$term_cols" -ge 115 ]; then
      local empty_row
      printf -v empty_row "%-24.24s  %-26.26s  %-18.18s  %-10.10s  %-22.22s" \
        "[Slot #${slot_num} Available]" "--" "Standby / Ready" "--" "--"
      empty_content="  ${DIM}·  ${empty_row}${RESET}"
    else
      empty_content="  ${DIM}·  [Slot #${slot_num} Available] -- Standby / Ready${RESET}"
    fi
    frame+="${BOLD}${BLUE}║${RESET}${empty_content}${CLEAR_LINE}\n"
  done

  frame+="${BOX_MID}"

  # Section 3: Host Hardware & Real-time Resource Telemetry
  local cpu_bar ram_bar swap_bar disk_bar
  cpu_bar=$(draw_bar "$CPU_PCT" "$main_bar_width" "$CYAN")
  ram_bar=$(draw_bar "$mem_pct" "$main_bar_width" "$GREEN")
  swap_bar=$(draw_bar "$swap_pct" "$main_bar_width" "$YELLOW")
  disk_bar=$(draw_bar "$disk_pct" "$main_bar_width" "$BLUE")

  local hw_title=" HOST HARDWARE & REALTIME UTILIZATION"
  if [ "$term_cols" -ge 95 ]; then
    hw_title+=" (${CPU_MODEL}, ${CPU_CORES}T @ ${cpu_freq_ghz})"
  else
    hw_title+=" (${CPU_CORES}T @ ${cpu_freq_ghz})"
  fi
  frame+="${BOLD}${BLUE}║${RESET} ${BOLD}${CYAN}${hw_title}${RESET}${CLEAR_LINE}\n"

  if [ "$term_cols" -ge 140 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}CPU Total  :${RESET} [${cpu_bar}]  ${DIM}Clock:${RESET} ${WHITE}${cpu_freq_ghz}${RESET}  ${DIM}│ Load Avg:${RESET} ${WHITE}${load_avg} (1m, 5m, 15m)${RESET}  ${DIM}│ Cores:${RESET} ${CYAN}${CPU_CORES} Threads (${CPU_MODEL})${RESET}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}CPU Load :${RESET} [${cpu_bar}]  ${DIM}Clock:${RESET} ${WHITE}${cpu_freq_ghz}${RESET}  ${DIM}│ Load Avg:${RESET} ${WHITE}${load_avg}${RESET}${CLEAR_LINE}\n"
  fi

  if [ ${#CORE_PCTS[@]} -gt 0 ]; then
    local core_str=""
    if [ "$term_cols" -ge 150 ]; then
      for ((ci=0; ci<${#CORE_PCTS[@]} && ci<8; ci++)); do
        local cp="${CORE_PCTS[$ci]:-0}"
        core_str+="C${ci}:[$(draw_mini_bar "$cp")]    "
      done
      core_str+="${DIM}│ Mode:${RESET} ${GREEN}Performance Telemetry${RESET}"
    elif [ "$term_cols" -ge 118 ]; then
      for ((ci=0; ci<${#CORE_PCTS[@]} && ci<8; ci++)); do
        local cp="${CORE_PCTS[$ci]:-0}"
        core_str+="C${ci}:[$(draw_mini_bar "$cp")] "
      done
    elif [ "$term_cols" -ge 92 ]; then
      for ((ci=0; ci<${#CORE_PCTS[@]} && ci<8; ci++)); do
        local cp="${CORE_PCTS[$ci]:-0}"
        local c_col="${CYAN}"
        [ "$cp" -ge 75 ] && c_col="${YELLOW}"
        [ "$cp" -ge 90 ] && c_col="${RED}"
        core_str+="[C${ci}: ${c_col}${cp}%${RESET}] "
      done
    else
      for ((ci=0; ci<${#CORE_PCTS[@]} && ci<8; ci++)); do
        local cp="${CORE_PCTS[$ci]:-0}"
        local c_col="${CYAN}"
        [ "$cp" -ge 75 ] && c_col="${YELLOW}"
        [ "$cp" -ge 90 ] && c_col="${RED}"
        core_str+="[${ci}:${c_col}${cp}%${RESET}] "
      done
    fi
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}CPU Cores  :${RESET} ${core_str}${CLEAR_LINE}\n"
  fi

  if [ "$term_cols" -ge 140 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}RAM Util   :${RESET} [${ram_bar}]  ${WHITE}${mem_used_gb}G/${mem_total_gb}G Used (${mem_pct}%)${RESET}  ${DIM}│ Avail:${RESET} ${WHITE}${mem_avail_gb}G${RESET}  ${DIM}│ Buffers+Cache:${RESET} ${WHITE}$(( (mem_total_kb - mem_avail_kb) / 1024 ))M${RESET}  ${DIM}│ Swap:${RESET} [${swap_bar}] ${WHITE}${swap_used_gb}G/${swap_total_gb}G (${swap_pct}%)${RESET}${CLEAR_LINE}\n"
  elif [ "$term_cols" -ge 105 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}RAM Util :${RESET} [${ram_bar}]  ${WHITE}${mem_used_gb}G/${mem_total_gb}G${RESET} ${DIM}(Avail: ${mem_avail_gb}G)${RESET}  ${DIM}│ Swap:${RESET} [${swap_bar}] ${WHITE}${swap_used_gb}G/${swap_total_gb}G${RESET}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}RAM :${RESET} [${ram_bar}] ${WHITE}${mem_used_gb}G/${mem_total_gb}G${RESET}  ${DIM}│ Swap:${RESET} [${swap_bar}] ${WHITE}${swap_used_gb}G/${swap_total_gb}G${RESET}${CLEAR_LINE}\n"
  fi

  local rx_disp="${CYAN}${RX_RATE_STR}${RESET}"
  local tx_disp="${MAGENTA}${TX_RATE_STR}${RESET}"
  [[ "$RX_RATE_STR" =~ MB/s ]] && rx_disp="${YELLOW}${BOLD}${RX_RATE_STR}${RESET}"
  [[ "$TX_RATE_STR" =~ MB/s ]] && tx_disp="${YELLOW}${BOLD}${TX_RATE_STR}${RESET}"

  local iface_tag="Host Network Total"
  [ -n "$DEFAULT_IFACE" ] && iface_tag="Host Net (${DEFAULT_IFACE})"

  if [ "$term_cols" -ge 140 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}Disk Space :${RESET} [${disk_bar}]  ${WHITE}${disk_info} Used on root filesystem (/)${RESET}  ${DIM}│ Realtime Net I/O:${RESET} ↓ ${rx_disp}   ↑ ${tx_disp} ${DIM}(${iface_tag})${RESET}${CLEAR_LINE}\n"
  elif [ "$term_cols" -ge 105 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}Disk (/):${RESET} [${disk_bar}]  ${WHITE}${disk_info}${RESET}  ${DIM}│ Realtime Net:${RESET} ↓ ${rx_disp}  ↑ ${tx_disp}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  ${BOLD}Disk:${RESET} [${disk_bar}] ${WHITE}${disk_info}${RESET}  ${DIM}│ Net:${RESET} ↓ ${rx_disp}  ↑ ${tx_disp}${CLEAR_LINE}\n"
  fi

  frame+="${BOX_MID}"

  # Section 4: Service Infrastructure Status & Live Process Resources
  frame+="${BOLD}${BLUE}║${RESET} ${BOLD}${GREEN} SERVICE INFRASTRUCTURE & PROCESS STATUS${RESET}${CLEAR_LINE}\n"

  local fe_detail="" be_detail="" py_detail="" tu_detail=""
  local gw_pool_in_use=$(( gw_pool_total - gw_pool_idle ))
  [ "$gw_pool_in_use" -lt 0 ] && gw_pool_in_use=0
  [ "$FE_STATS" != "-" ] && fe_detail=" ${DIM}[${FE_STATS}]${RESET}"
  if [ "$BE_STATS" != "-" ]; then
    be_detail=" ${DIM}[${BE_STATS} · Pool ${gw_pool_in_use}/${gw_pool_max} · EL ${gw_el_p95}ms]${RESET}"
  fi
  if [ "$PY_STATS" != "-" ]; then
    py_detail=" ${DIM}[${PY_STATS} · Pool ${py_pool_out}/${py_pool_max}]${RESET}"
  fi
  [ "$TU_STATS" != "-" ] && tu_detail=" ${DIM}[${TU_STATS} · ${DEVTUNNEL_NAME}]${RESET}"

  if [ "$term_cols" -ge 140 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  Frontend (${FRONTEND_PORT})   : ${st_fe}${fe_detail}   ${DIM}│${RESET} Backend Node (${BACKEND_PORT})  : ${st_be}${be_detail}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  Python RAG (${RAG_PORT}) : ${st_py}${py_detail}   ${DIM}│${RESET} Supabase DB (${SUPABASE_DB_PORT})  : ${st_db} ${DIM}[PostgreSQL 17 + pgvector · Port ${SUPABASE_DB_PORT}]${RESET}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  Supabase API(${SUPABASE_API_PORT}): ${st_sb} ${DIM}[Supabase Gateway · Port ${SUPABASE_API_PORT}]${RESET}    ${DIM}│${RESET} Azure Tunnel         : ${st_tu}${tu_detail}${CLEAR_LINE}\n"
  elif [ "$term_cols" -ge 110 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  Frontend (${FRONTEND_PORT})   : ${st_fe}${fe_detail}   │ Backend Node (${BACKEND_PORT})  : ${st_be}${be_detail}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  Python RAG (${RAG_PORT}) : ${st_py}${py_detail}   │ Supabase DB (${SUPABASE_DB_PORT})  : ${st_db} ${DIM}[PG17 + pgvector]${RESET}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  Supabase API(${SUPABASE_API_PORT}): ${st_sb} ${DIM}[Gateway]${RESET}    │ Azure Tunnel         : ${st_tu}${tu_detail}${CLEAR_LINE}\n"
  elif [ "$term_cols" -ge 92 ]; then
    frame+="${BOLD}${BLUE}║${RESET}  FE (${FRONTEND_PORT}): ${st_fe}${fe_detail} │ BE (${BACKEND_PORT}): ${st_be}${be_detail}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  PY (${RAG_PORT}): ${st_py}${py_detail} │ DB (${SUPABASE_DB_PORT}): ${st_db}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  API(${SUPABASE_API_PORT}): ${st_sb} │ Tunnel: ${st_tu}${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET}  FE(${FRONTEND_PORT}): ${st_fe} ${DIM}${FE_STATS}${RESET} │ BE(${BACKEND_PORT}): ${st_be} ${DIM}${BE_STATS}${RESET}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  PY(${RAG_PORT}): ${st_py} ${DIM}${PY_STATS}${RESET} │ DB(${SUPABASE_DB_PORT}): ${st_db}${CLEAR_LINE}\n"
    frame+="${BOLD}${BLUE}║${RESET}  API(${SUPABASE_API_PORT}): ${st_sb} │ Tunnel: ${st_tu}${CLEAR_LINE}\n"
  fi

  # Section: Footer Controls
  frame+="${BOX_MID}"
  if [ "$term_cols" -ge 140 ]; then
    frame+="${BOLD}${BLUE}║${RESET} ${DIM}Hotkeys:${RESET} [${BOLD}↑/↓/j/k${RESET}] Scroll Users Directory  ${DIM}│${RESET} [${BOLD}PgUp/PgDn${RESET}] Fast Page Scroll  ${DIM}│${RESET} [${BOLD}Home/End/g/G${RESET}] Jump Top/Bottom  ${DIM}│${RESET} [${BOLD}r${RESET}] Instant Telemetry Refresh  ${DIM}│${RESET} [${BOLD}t${RESET}] Dedicated Tmux Window  ${DIM}│${RESET} [${BOLD}q${RESET}] Exit Monitor${CLEAR_LINE}\n"
  elif [ "$term_cols" -ge 100 ]; then
    frame+="${BOLD}${BLUE}║${RESET} ${DIM}Hotkeys:${RESET} [${BOLD}↑/↓/j/k${RESET}] Scroll Users  [${BOLD}PgUp/PgDn${RESET}] Page  [${BOLD}Home/End/g/G${RESET}] Top/Bot  [${BOLD}r${RESET}] Refresh  [${BOLD}t${RESET}] Tmux  [${BOLD}q${RESET}] Exit${CLEAR_LINE}\n"
  else
    frame+="${BOLD}${BLUE}║${RESET} ${DIM}Hotkeys:${RESET} [${BOLD}↑/↓/j/k${RESET}] Scroll  [${BOLD}PgUp/Dn${RESET}] Page  [${BOLD}r${RESET}] Refresh  [${BOLD}t${RESET}] Tmux  [${BOLD}q${RESET}] Quit${CLEAR_LINE}\n"
  fi
  frame+="${BOX_BOT}"

  printf "%b" "$frame"
}

# Key Event Reader with Escape Sequence & SGR Mouse Decoding
read_interactive_input() {
  local timeout=${1:-0.8}
  local key=""
  IFS= read -rs -n 1 -t "$timeout" key 2>/dev/null || key=""

  if [ "$key" = "$ESC" ]; then
    local rest=""
    while IFS= read -rs -n 1 -t 0.04 c; do
      rest+="$c"
    done
    case "$rest" in
      "[A"|"OA") echo "UP" ;;
      "[B"|"OB") echo "DOWN" ;;
      "[C"|"OC") echo "RIGHT" ;;
      "[D"|"OD") echo "LEFT" ;;
      "[5~") echo "PAGE_UP" ;;
      "[6~") echo "PAGE_DOWN" ;;
      "[H"|"[1~"|"[7~"|"OH") echo "HOME" ;;
      "[F"|"[4~"|"[8~"|"OF") echo "END" ;;
      *"<64;"*) echo "WHEEL_UP" ;;
      *"<65;"*) echo "WHEEL_DOWN" ;;
      *"<"*) echo "MOUSE_IGNORE" ;;
      "") echo "ESC" ;;
      *) echo "ESC_${rest}" ;;
    esac
    return
  fi

  case "$key" in
    k|K|w|W) echo "UP" ;;
    j|J|s|S) echo "DOWN" ;;
    u|U|b|B) echo "PAGE_UP" ;;
    d|D|f|F) echo "PAGE_DOWN" ;;
    g) echo "HOME" ;;
    G) echo "END" ;;
    q|Q) echo "QUIT" ;;
    r|R) echo "REFRESH" ;;
    t|T) echo "TMUX" ;;
    "") echo "TIMEOUT" ;;
    *) echo "KEY_$key" ;;
  esac
}

# Main Interactive Render Loop
render_dashboard() {
  in_alternate_screen=true
  stty -echo 2>/dev/null || true
  # Switch to alternate screen buffer, clear, home cursor, hide cursor, enable SGR mouse tracking
  printf "\033[?1049h\033[H\033[?25l\033[?1000h\033[?1006h"

  while true; do
    # Self-reload if script was updated on disk
    local cur_mtime
    cur_mtime=$(stat -c %Y "${MONITOR_SCRIPT}" 2>/dev/null || echo 0)
    if [ "$cur_mtime" -gt "$START_MTIME" ]; then
      cleanup
      exec bash "${MONITOR_SCRIPT}" "$@"
    fi

    # Handle window resize cleanly
    if [ "$RESIZE_NEEDED" -eq 1 ]; then
      RESIZE_NEEDED=0
      printf "\033[2J\033[H"
    fi

    local term_lines term_cols
    read -r term_lines term_cols < <(get_terminal_dimensions)

    # Trigger asynchronous background poll (rate-limited in memory to every 3s)
    trigger_background_poll false

    # Generate complete frame in-memory
    local frame_output
    frame_output=$(generate_frame "$term_lines" "$term_cols")

    # Atomic write to screen: cursor home (\033[H) + frame buffer + clear-to-end-of-display (\033[J)
    printf "\033[H%b\033[J" "$frame_output"

    # Non-blocking input read
    local event
    event=$(read_interactive_input 0.8)

    case "$event" in
      QUIT|ESC)
        cleanup
        echo -e "${GREEN}[OK] System Monitor closed cleanly.${RESET}"
        exit 0
        ;;
      UP)
        USER_SCROLL_OFFSET=$(( USER_SCROLL_OFFSET - 1 ))
        [ "$USER_SCROLL_OFFSET" -lt 0 ] && USER_SCROLL_OFFSET=0
        ;;
      DOWN)
        USER_SCROLL_OFFSET=$(( USER_SCROLL_OFFSET + 1 ))
        ;;
      WHEEL_UP)
        USER_SCROLL_OFFSET=$(( USER_SCROLL_OFFSET - 3 ))
        [ "$USER_SCROLL_OFFSET" -lt 0 ] && USER_SCROLL_OFFSET=0
        ;;
      WHEEL_DOWN)
        USER_SCROLL_OFFSET=$(( USER_SCROLL_OFFSET + 3 ))
        ;;
      PAGE_UP)
        USER_SCROLL_OFFSET=$(( USER_SCROLL_OFFSET - 10 ))
        [ "$USER_SCROLL_OFFSET" -lt 0 ] && USER_SCROLL_OFFSET=0
        ;;
      PAGE_DOWN)
        USER_SCROLL_OFFSET=$(( USER_SCROLL_OFFSET + 10 ))
        ;;
      HOME)
        USER_SCROLL_OFFSET=0
        ;;
      END)
        USER_SCROLL_OFFSET=9999
        ;;
      REFRESH)
        trigger_background_poll true
        ;;
      TMUX)
        launch_in_tmux
        ;;
      TIMEOUT|MOUSE_IGNORE)
        ;;
    esac
  done
}

# Check command line flags
case "${1:-}" in
  --tmux|-t|-tmux|tmux)
    launch_in_tmux
    ;;
  --once|-1|-once|once)
    poll_endpoints
    read -r t_lines t_cols < <(get_terminal_dimensions)
    generate_frame "$t_lines" "$t_cols"
    exit 0
    ;;
  --help|-h|-help|help)
    echo -e "${BOLD}VectraForge System & Resource Monitor${RESET}"
    echo -e "Usage: ./scripts/system_monitor.sh [OPTION]"
    echo -e ""
    echo -e "Options:"
    echo -e "  ${BOLD}(no args)${RESET}     Launch live interactive monitor in current terminal"
    echo -e "  ${BOLD}-t, --tmux${RESET}    Open monitor in dedicated tmux window"
    echo -e "  ${BOLD}-1, --once${RESET}    Print single status snapshot and exit"
    echo -e "  ${BOLD}-h, --help${RESET}    Show this help message"
    exit 0
    ;;
  *)
    render_dashboard
    ;;
esac
