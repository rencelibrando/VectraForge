#!/usr/bin/env bash

# VectraForge - Azure Tunneling Launcher for Local Services
# Exposes Node.js Backend Gateway (port 4010) and Local Supabase (port 54421) to the public internet
# so your Azure-hosted frontend and backend can reach them securely.

set -e

BOLD="\033[1m"
GREEN="\033[32m"
BLUE="\033[34m"
CYAN="\033[36m"
YELLOW="\033[33m"
RED="\033[31m"
RESET="\033[0m"

DEVTUNNEL_NAME="${DEVTUNNEL_NAME:-vectraforge-tunnel}"
echo -e "${BOLD}${CYAN}====================================================${RESET}"
echo -e "${BOLD}${CYAN}  VectraForge Local Services Tunnel Helper (Azure)  ${RESET}"
echo -e "${BOLD}${CYAN}====================================================${RESET}"

# Check if devtunnel is available
if ! command -v devtunnel >/dev/null 2>&1; then
  echo -e "${YELLOW}[!] 'devtunnel' (Microsoft Dev Tunnels CLI) was not found in PATH.${RESET}"
  echo -e "\n${BOLD}Install Microsoft Dev Tunnels CLI:${RESET}"
  echo -e "  ${BLUE}curl -sL https://aka.ms/TunnelsCliDownload/linux-x64 -o /tmp/devtunnel && chmod +x /tmp/devtunnel && sudo mv /tmp/devtunnel /usr/local/bin/${RESET}\n"
  exit 1
fi

echo -e "${GREEN}[✔] Using Microsoft Dev Tunnels ('devtunnel')${RESET}"
echo -e "${CYAN}[i] Creating or connecting persistent tunnel '${DEVTUNNEL_NAME}'...${RESET}"

# Ensure user is logged in
if ! devtunnel user show >/dev/null 2>&1; then
  echo -e "${YELLOW}[!] Please log in to Microsoft / GitHub for Dev Tunnels:${RESET}"
  devtunnel user login
fi

# Create tunnel if not existing
devtunnel show "${DEVTUNNEL_NAME}" >/dev/null 2>&1 || devtunnel create "${DEVTUNNEL_NAME}" -a --allow-anonymous

# Add ports if not added (configured with http protocol to prevent raw TCP window stalls)
devtunnel port create "${DEVTUNNEL_NAME}" -p 4010 --protocol http >/dev/null 2>&1 || true
devtunnel port create "${DEVTUNNEL_NAME}" -p 54421 --protocol http >/dev/null 2>&1 || true

echo -e "${GREEN}[✔] Ports configured:${RESET}"
echo -e "  - Port 4010  (Node.js Backend Gateway)"
echo -e "  - Port 54421 (Local Supabase API Gateway)"
echo -e "\n${BOLD}${YELLOW}Run 'devtunnel show ${DEVTUNNEL_NAME}' to inspect your public tunnel URLs.${RESET}"

while true; do
  echo -e "${CYAN}[i] Hosting tunnel '${DEVTUNNEL_NAME}'...${RESET}"
  devtunnel host "${DEVTUNNEL_NAME}" || true
  echo -e "${YELLOW}[!] Dev Tunnel disconnected or encountered an error. Reconnecting in 3 seconds...${RESET}"
  sleep 3
done
