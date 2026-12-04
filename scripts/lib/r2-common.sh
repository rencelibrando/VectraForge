#!/usr/bin/env bash

# Shared Cloudflare R2 configuration and AWS CLI helpers for backup/restore scripts.

# Resolve a setting from the environment first, then from the project .env file.
load_setting() {
  local name="$1" default_value="$2" current line
  current="${!name:-}"
  if [ -z "$current" ] && [ -f "$PROJECT_ROOT/.env" ]; then
    line=$(grep -E "^${name}=" "$PROJECT_ROOT/.env" | tail -n 1 || true)
    current="${line#*=}"
    current="${current%$'\r'}"
    current="${current#"${current%%[![:space:]]*}"}"
    current="${current%"${current##*[![:space:]]}"}"
    current="${current%\"}"
    current="${current#\"}"
    current="${current%\'}"
    current="${current#\'}"
  fi
  printf -v "$name" '%s' "${current:-$default_value}"
}

# Load Cloudflare R2 and local Supabase settings into the current shell.
load_r2_config() {
  # Disable AWS CLI v2 flexible/CRC64 checksums for Cloudflare R2 multipart compatibility.
  export AWS_REQUEST_CHECKSUM_CALCULATION="WHEN_REQUIRED"
  export AWS_RESPONSE_CHECKSUM_VALIDATION="WHEN_REQUIRED"

  SNAPSHOT_PATTERN='^[0-9]{8}_[0-9]{6}$'

  load_setting R2_BACKUP_BUCKET "vectraforge"
  load_setting R2_ENDPOINT_URL ""
  load_setting R2_AWS_PROFILE "r2"
  load_setting R2_ACCESS_KEY_ID ""
  load_setting R2_SECRET_ACCESS_KEY ""
  load_setting SUPABASE_PROJECT_ID "vectraforge"
  BUCKET_NAME="$R2_BACKUP_BUCKET"
}

# Invoke aws CLI against Cloudflare R2 using explicit keys or the configured profile.
# R2_ENDPOINT_URL must be the account-level S3 endpoint without a bucket suffix.
r2_aws() {
  local endpoint_args=()
  if [ -n "$R2_ENDPOINT_URL" ]; then
    endpoint_args=(--endpoint-url "$R2_ENDPOINT_URL")
  fi
  if [ -n "$R2_ACCESS_KEY_ID" ] && [ -n "$R2_SECRET_ACCESS_KEY" ]; then
    env -u AWS_PROFILE \
      AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
      AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
      AWS_DEFAULT_REGION="auto" \
      aws "$@" "${endpoint_args[@]}"
  else
    aws "$@" --profile "$R2_AWS_PROFILE" "${endpoint_args[@]}"
  fi
}

# Verify R2 bucket reachability and credentials before running backup or restore steps.
verify_r2_bucket() {
  if ! r2_aws s3api head-bucket --bucket "$BUCKET_NAME" >/dev/null 2>&1; then
    echo "Error: Cannot access R2 bucket '$BUCKET_NAME'."
    echo "Check R2_BACKUP_BUCKET, R2_ENDPOINT_URL, and credentials (AWS profile '$R2_AWS_PROFILE'"
    echo "or R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY)."
    exit 1
  fi
}

# List snapshot timestamps at the bucket root, oldest first.
list_snapshots() {
  r2_aws s3 ls "s3://$BUCKET_NAME/" \
    | awk '$1 == "PRE" {print $2}' \
    | tr -d '/' \
    | grep -E "$SNAPSHOT_PATTERN" \
    | sort || true
}
