#!/usr/bin/env bash
# One-time / idempotent GitHub settings for oval: labels, Project board, branch protection.
# Requires: gh auth with repo + project (gh auth refresh -s repo,project,admin:repo_hook).
set -euo pipefail

REPO="${REPO:-p0vidl0/oval}"
OWNER="${OWNER:-p0vidl0}"
BRANCH="${BRANCH:-master}"
PROJECT_TITLE="${PROJECT_TITLE:-oval}"

log() { printf '==> %s\n' "$*"; }

ensure_label() {
  local name color description
  name="$1"
  color="$2"
  description="$3"
  if gh label list --repo "$REPO" --json name -q ".[] | select(.name==\"$name\") | .name" | grep -q .; then
    log "label exists: $name"
  else
    gh label create "$name" --repo "$REPO" --color "$color" --description "$description" --force
    log "label created: $name"
  fi
}

log "labels"
ensure_label bug d73a4a "Something is wrong"
ensure_label enhancement a2eeef "New feature or improvement"
ensure_label chore cfd3d7 "Tooling, docs, refactors"

log "GitHub Project: $PROJECT_TITLE"
if ! gh project list --owner "$OWNER" --format json -q ".projects[] | select(.title==\"$PROJECT_TITLE\") | .number" | grep -q .; then
  gh project create --owner "$OWNER" --title "$PROJECT_TITLE" --format json >/dev/null
  log "project created"
else
  log "project already exists"
fi

PROJECT_NUM="$(gh project list --owner "$OWNER" --format json -q ".projects[] | select(.title==\"$PROJECT_TITLE\") | .number" | head -n1)"
if [ -z "$PROJECT_NUM" ]; then
  echo "could not resolve project number for $PROJECT_TITLE" >&2
  exit 1
fi

if ! gh project link "$PROJECT_NUM" --owner "$OWNER" --repo "$REPO" 2>/dev/null; then
  log "project already linked to $REPO (or link skipped)"
fi

if ! gh project field-list "$PROJECT_NUM" --owner "$OWNER" --format json -q '.fields[] | select(.name=="Status") | .name' | grep -qx Status; then
  gh project field-create "$PROJECT_NUM" --owner "$OWNER" \
    --name Status --data-type SINGLE_SELECT \
    --single-select-options "Todo,In Progress,Done"
  log "Status field created (use Board view grouped by Status)"
else
  log "Status field already present"
fi

log "branch protection on $BRANCH"
# Job names from .github/workflows/ci.yml; app_id 15368 = GitHub Actions (not any publisher).
GITHUB_ACTIONS_APP_ID=15368
CHECKS_JSON="$(jq -n --argjson app "$GITHUB_ACTIONS_APP_ID" --args \
  '[$ARGS.positional[] | {context: ., app_id: $app}]' unit integration)"

gh api \
  --method PUT \
  "repos/${REPO}/branches/${BRANCH}/protection" \
  --input - <<EOF
{
  "required_status_checks": {
    "strict": true,
    "checks": ${CHECKS_JSON}
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "required_approving_review_count": 0,
    "dismiss_stale_reviews": false
  },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "block_creations": false,
  "required_conversation_resolution": false
}
EOF

log "done. Open board: gh project view $PROJECT_NUM --owner $OWNER --web"
log "Tip: in Project settings add workflows — PR opened → In Progress; merged → Done."