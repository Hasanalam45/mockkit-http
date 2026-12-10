#!/usr/bin/env bash
# Standalone curl (bash) client baseline
set -u

BASE_URL="${1:-http://localhost:4000}"
BASE_URL="${BASE_URL%/}"
ALL_PASS=0

pass_step() {
  echo "$1: PASS"
}

fail_step() {
  echo "$1: FAIL ($2)" >&2
  ALL_PASS=1
}

TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t 'compat')"
trap 'rm -rf "$TMP_DIR"' EXIT

# 1. GET list
STATUS=$(curl -s -o "$TMP_DIR/list.json" -w "%{http_code}" "$BASE_URL/users")
HEADERS=$(curl -s -I "$BASE_URL/users")

if [ "$STATUS" = "200" ] && \
   echo "$HEADERS" | grep -iq "content-type: application/json" && \
   echo "$HEADERS" | grep -iq "access-control-allow-origin"; then
  pass_step "GET list"
else
  fail_step "GET list" "Status: $STATUS"
fi

# 2. GET one
STATUS=$(curl -s -o "$TMP_DIR/one.json" -w "%{http_code}" "$BASE_URL/users/1")
BODY=$(cat "$TMP_DIR/one.json")
if [ "$STATUS" = "200" ] && echo "$BODY" | grep -q '"id"[[:space:]]*:[[:space:]]*1'; then
  pass_step "GET one"
else
  fail_step "GET one" "Status $STATUS, body: $BODY"
fi

# 3. POST new
POST_DATA='{"name":"Brendan Eich","email":"brendan@example.com","active":true,"joinedAt":"2026-01-01T00:00:00.000Z","profile":{"bio":"Creator of JavaScript","website":"https://example.com/brendan"},"skills":["JavaScript","Rust"]}'
STATUS=$(curl -s -o "$TMP_DIR/post.json" -w "%{http_code}" -X POST "$BASE_URL/users" -H "Content-Type: application/json" -d "$POST_DATA")
BODY=$(cat "$TMP_DIR/post.json")

CREATED_ID=$(echo "$BODY" | grep -o '"id"[[:space:]]*:[[:space:]]*[0-9]*' | grep -o '[0-9]*$')

if [ "$STATUS" = "201" ] && [ -n "$CREATED_ID" ]; then
  pass_step "POST"
else
  fail_step "POST" "Status $STATUS != 201 or no id in body: $BODY"
  CREATED_ID=""
fi

# 4. PATCH
if [ -n "$CREATED_ID" ]; then
  PATCH_DATA='{"name":"Brendan Eich (Brave)","active":false}'
  STATUS=$(curl -s -o "$TMP_DIR/patch.json" -w "%{http_code}" -X PATCH "$BASE_URL/users/$CREATED_ID" -H "Content-Type: application/json" -d "$PATCH_DATA")
  BODY=$(cat "$TMP_DIR/patch.json")
  if [ "$STATUS" = "200" ] && echo "$BODY" | grep -q "Brendan Eich (Brave)"; then
    pass_step "PATCH"
  else
    fail_step "PATCH" "Status $STATUS or fields not updated: $BODY"
  fi
else
  fail_step "PATCH" "Skipped due to failed POST"
fi

# 5. DELETE
if [ -n "$CREATED_ID" ]; then
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "$BASE_URL/users/$CREATED_ID")
  if [ "$STATUS" = "204" ]; then
    CHECK_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/users/$CREATED_ID")
    if [ "$CHECK_STATUS" = "404" ]; then
      pass_step "DELETE"
    else
      fail_step "DELETE" "Expected 404 after delete, got $CHECK_STATUS"
    fi
  else
    fail_step "DELETE" "Status $STATUS != 204"
  fi
else
  fail_step "DELETE" "Skipped due to failed POST"
fi

if [ $ALL_PASS -eq 0 ]; then
  echo "all pass: PASS"
  exit 0
else
  echo "all pass: FAIL"
  exit 1
fi
